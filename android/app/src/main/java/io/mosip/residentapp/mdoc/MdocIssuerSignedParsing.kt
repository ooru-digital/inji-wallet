@file:OptIn(kotlin.time.ExperimentalTime::class)
package io.mosip.residentapp.mdoc

import android.content.Context
import android.os.PowerManager
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.io.bytestring.ByteString
import org.multipaz.asn1.OID
import org.multipaz.cbor.Bstr
import org.multipaz.cbor.Cbor
import org.multipaz.cbor.DataItem
import org.multipaz.cbor.MajorType
import org.multipaz.cbor.Simple
import org.multipaz.cbor.Tagged
import org.multipaz.cbor.addCborMap
import org.multipaz.cbor.buildCborArray
import org.multipaz.cbor.buildCborMap
import org.multipaz.cbor.putCborArray
import org.multipaz.cbor.putCborMap
import org.multipaz.cbor.toDataItemDateTimeString
import org.multipaz.crypto.Algorithm
import org.multipaz.crypto.EcCurve
import org.multipaz.crypto.EcPrivateKeyDoubleCoordinate
import org.multipaz.crypto.EcPublicKeyDoubleCoordinate
import org.multipaz.document.Document
import org.multipaz.document.buildDocumentStore
import org.multipaz.documenttype.DocumentType
import org.multipaz.documenttype.DocumentTypeRepository
import org.multipaz.mdoc.connectionmethod.MdocConnectionMethodBle
import org.multipaz.mdoc.connectionmethod.MdocConnectionMethodNfc
import org.multipaz.mdoc.credential.MdocCredential
import org.multipaz.mdoc.engagement.DeviceEngagement
import org.multipaz.mdoc.issuersigned.IssuerNamespaces
import org.multipaz.mdoc.mso.MobileSecurityObject
import org.multipaz.mdoc.request.DeviceRequest
import org.multipaz.mdoc.role.MdocRole
import org.multipaz.mdoc.sessionencryption.EReaderKey
import org.multipaz.mdoc.sessionencryption.SessionEncryption
import org.multipaz.mdoc.transport.MdocTransport
import org.multipaz.mdoc.transport.MdocTransportFactory
import org.multipaz.mdoc.transport.MdocTransportOptions
import org.multipaz.mdoc.transport.advertise
import org.multipaz.mdoc.transport.waitForConnection
import org.multipaz.presentment.CredentialPresentmentData
import org.multipaz.presentment.CredentialPresentmentSelection
import org.multipaz.presentment.Iso18013PresentmentTimeoutException
import org.multipaz.presentment.PresentmentCanceledException
import org.multipaz.presentment.PresentmentCannotSatisfyRequestException
import org.multipaz.presentment.SimplePresentmentSource
import org.multipaz.presentment.mdocPresentment
import org.multipaz.request.MdocRequestedClaim
import org.multipaz.request.Requester
import org.multipaz.securearea.SecureArea
import org.multipaz.securearea.SecureAreaRepository
import org.multipaz.securearea.software.SoftwareCreateKeySettings
import org.multipaz.securearea.software.SoftwareSecureArea
import org.multipaz.storage.ephemeral.EphemeralStorage
import org.multipaz.trustmanagement.TrustMetadata
import org.multipaz.util.Constants
import org.multipaz.util.fromBase64
import org.multipaz.util.fromBase64Url
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.CoroutineContext
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds

/*
 * Parsing of the issuer-signed mdoc the wallet stores (OpenID4VCI / PixelPass shapes) into what
 * Multipaz expects. Shared by ISO 18013-5 proximity presentment ([InjiIso18013ProximityPresenter])
 * and Credential Manager presentment ([io.mosip.residentapp.credman.CredmanWalletStore]).
 */

private const val TAG = "InjiIso18013Proximity"

/**
 * Inji may store the issuer-signed mdoc as **base64url** (OpenID / Multipaz) or **standard base64**
 * (`+`, `/`) from some issuers. [fromBase64Url] rejects the latter and would abort presentment.
 */
internal fun decodeIssuerSignedCompact(compact: String): ByteArray {
    val t = compact.trim()
    return try {
        t.fromBase64Url()
    } catch (e: Throwable) {
        try {
            t.fromBase64()
        } catch (e2: Throwable) {
            throw IllegalArgumentException(
                "issuerSignedCompact is not valid base64url or RFC4648 base64 (len=${t.length})",
                e2,
            )
        }
    }
}

/**
 * OpenID4VCI / PixelPass may persist any of:
 * - bare **IssuerSigned** `{ nameSpaces, issuerAuth }` (what Multipaz [MdocCredential.certify] wants)
 * - ISO **Document** `{ docType, issuerSigned, … }` (Inji UI already reads `processedCredential.issuerSigned`)
 * - **DeviceResponse** `{ version, documents: [ Document, … ] }`
 *
 * Looking up top-level `issuerAuth` on a Document throws
 * `Key Tstr("issuerAuth") doesn't exist in map` — unwrap before certify.
 */
internal fun extractIssuerSignedBytes(credentialBytes: ByteArray): ByteArray {
    val root = Cbor.decode(credentialBytes)
    if (root.getOrNull("issuerAuth") != null) {
        Log.i(TAG, "credential CBOR is bare IssuerSigned (top-level issuerAuth)")
        return credentialBytes
    }
    val issuerSignedItem = when {
        root.getOrNull("issuerSigned") != null -> {
            Log.i(TAG, "credential CBOR is Document — using nested issuerSigned")
            root["issuerSigned"]
        }
        root.getOrNull("documents") != null -> {
            val docList = root["documents"].asArray
            require(docList.isNotEmpty()) {
                "DeviceResponse has empty documents[] — cannot extract IssuerSigned"
            }
            Log.i(
                TAG,
                "credential CBOR is DeviceResponse — using documents[0].issuerSigned " +
                    "(${docList.size} document(s))",
            )
            docList[0]["issuerSigned"]
        }
        else -> {
            val keys = try {
                root.asMap.keys.joinToString(", ") { it.toString() }
            } catch (_: Throwable) {
                "(not a map)"
            }
            throw IllegalArgumentException(
                "mso_mdoc credential CBOR is not IssuerSigned, Document, or DeviceResponse. " +
                    "Top-level keys: [$keys]. Expected issuerAuth, or issuerSigned, or documents[].",
            )
        }
    }
    require(issuerSignedItem.getOrNull("issuerAuth") != null) {
        "Extracted IssuerSigned map has no issuerAuth (keys=" +
            try {
                issuerSignedItem.asMap.keys.joinToString(", ") { it.toString() }
            } catch (_: Throwable) {
                "?"
            } + ")"
    }
    // Re-encode so certify() receives exactly IssuerSigned bytes (not outer Document wrapper).
    return Cbor.encode(issuerSignedItem)
}

/**
 * Multipaz [CoseSign1.fromDataItem] requires an **untagged** CBOR array of length 4.
 * ISO/COSE often encode IssuerAuth as `#6.18([protected, unprotected, payload, signature])`.
 * PixelPass `toJson` may flatten the tag for UI, so JS still shows `issuerAuth[0]/[2]`,
 * while native `asCoseSign1` throws opaque `Failed requirement.`
 */
internal fun parseIssuerAuthAsCoseSign1(issuerAuthItem: DataItem): org.multipaz.cose.CoseSign1 {
    val unwrapped = unwrapToCoseSign1Array(issuerAuthItem, depth = 0)
    return try {
        unwrapped.asCoseSign1
    } catch (e: IllegalArgumentException) {
        val detail = describeCborItem("issuerAuth", unwrapped)
        throw IllegalArgumentException(
            "issuerAuth is not a COSE_Sign1 array Multipaz can parse ($detail). " +
                "Expected untagged array of 4 items, or #6.18(that array).",
            e,
        )
    }
}

internal fun unwrapToCoseSign1Array(item: DataItem, depth: Int): DataItem {
    require(depth < 4) { "issuerAuth nesting too deep while unwrapping COSE_Sign1" }
    if (item is Tagged) {
        Log.i(
            TAG,
            "issuerAuth is CBOR tag ${item.tagNumber} — unwrapping " +
                "(tag 18 = COSE_Sign1; Multipaz wants the inner 4-element array)",
        )
        return unwrapToCoseSign1Array(item.taggedItem, depth + 1)
    }
    if (item.majorType == MajorType.BYTE_STRING) {
        Log.i(TAG, "issuerAuth is bstr — decoding inner CBOR as COSE_Sign1")
        return unwrapToCoseSign1Array(Cbor.decode(item.asBstr), depth + 1)
    }
    return item
}

internal fun describeCborItem(label: String, item: DataItem): String {
    return try {
        when (item.majorType) {
            MajorType.ARRAY -> "$label majorType=ARRAY size=${item.asArray.size}"
            MajorType.MAP -> {
                val keys = item.asMap.keys.joinToString(", ") { it.toString() }
                "$label majorType=MAP keys=[$keys]"
            }
            MajorType.TAG -> "$label majorType=TAG tagNumber=${(item as Tagged).tagNumber}"
            MajorType.BYTE_STRING -> "$label majorType=BSTR len=${item.asBstr.size}"
            else -> "$label majorType=${item.majorType}"
        }
    } catch (e: Throwable) {
        "$label (describe failed: ${e.message})"
    }
}

internal fun logP256Jwk(tag: String, prefix: String, publicKey: EcPublicKeyDoubleCoordinate) {
    val x = android.util.Base64.encodeToString(
        publicKey.x,
        android.util.Base64.URL_SAFE or android.util.Base64.NO_WRAP or android.util.Base64.NO_PADDING,
    )
    val y = android.util.Base64.encodeToString(
        publicKey.y,
        android.util.Base64.URL_SAFE or android.util.Base64.NO_WRAP or android.util.Base64.NO_PADDING,
    )
    Log.i(tag, "$prefix: kty=EC, crv=P-256, x=$x, y=$y")
}

/**
 * ISO/IEC 18013-5: COSE_Sign1 payload of `issuerAuth` is **MobileSecurityObjectBytes** =
 * `#6.24(bstr .cbor MobileSecurityObject)`.
 *
 * Some OpenID4VCI issuers (including lab ngrok profiles) put a **bare MSO map**, a plain
 * `bstr`, or `#6.24(MSO map)` (missing the inner bstr) in the payload. Multipaz then throws
 * the opaque `Failed requirement.` from [DataItem.asTagged] / [DataItem.asTaggedEncodedCbor]
 * when [MdocCredential] lazily reads `mso`. Rewrite the payload to the ISO shape so
 * presentment can proceed; keep the original COSE signature bytes (verifiers that check
 * issuerAuth over the *original* payload may still reject — the issuer should emit ISO bytes).
 */
internal fun ensureIssuerSignedCompatibleWithMultipaz(issuerSignedBytes: ByteArray): ByteArray {
    val issuerSigned = Cbor.decode(issuerSignedBytes)
    val issuerAuthItem = issuerSigned["issuerAuth"]
    Log.i(TAG, describeCborItem("raw issuerAuth", issuerAuthItem))
    val issuerAuth = parseIssuerAuthAsCoseSign1(issuerAuthItem)
    val payload = issuerAuth.payload
        ?: throw IllegalArgumentException("issuerAuth COSE_Sign1 has null payload (no MSO)")

    val prefix = payload.take(12).joinToString("") { b -> "%02x".format(b) }
    Log.i(TAG, "issuerAuth COSE payload prefix hex=$prefix len=${payload.size}")

    val msoRaw = unwrapMobileSecurityObjectDataItem(Cbor.decode(payload), depth = 0)
    val (msoItem, msoNormalized) = normalizeMsoValidityInfoForMultipaz(msoRaw)
    val payloadShapeOk = isMultipazCompatibleMsoPayload(payload)

    if (payloadShapeOk && !msoNormalized) {
        Log.i(TAG, "issuerAuth payload already Multipaz-compatible (#6.24 + bstr, validityInfo OK)")
        // Still re-encode with untagged COSE_Sign1 so certify()/mso lazy never see tag 18.
        return Cbor.encode(
            buildCborMap {
                val nameSpaces = issuerSigned.getOrNull("nameSpaces")
                if (nameSpaces != null) {
                    put("nameSpaces", nameSpaces)
                }
                put("issuerAuth", issuerAuth.toDataItem())
            },
        )
    }

    val isoPayload = Cbor.encode(
        Tagged(Tagged.ENCODED_CBOR, Bstr(Cbor.encode(msoItem))),
    )
    Log.w(
        TAG,
        "Rewrote issuerAuth COSE payload for Multipaz " +
            "(payloadShapeOk=$payloadShapeOk msoNormalized=$msoNormalized; " +
            "docType=${msoItem.getOrNull("docType")}). " +
            "Strict issuerAuth signature verify may fail until the issuer emits compliant bytes.",
    )
    val fixedAuth = issuerAuth.copy(payload = isoPayload)
    return Cbor.encode(
        buildCborMap {
            val nameSpaces = issuerSigned.getOrNull("nameSpaces")
            if (nameSpaces != null) {
                put("nameSpaces", nameSpaces)
            }
            put("issuerAuth", fixedAuth.toDataItem())
        },
    )
}

/**
 * Multipaz [MobileSecurityObject.fromDataItem] requires ISO ValidityInfo keys
 * `signed`, `validFrom`, `validUntil` as CBOR **tag 0** date-times (`tdate`).
 * This issuer omits `signed` and often stores dates as plain tstr / epoch ints —
 * reusing those values makes [DataItem.asDateTimeString] throw opaque `Failed requirement.`.
 */
internal fun normalizeMsoValidityInfoForMultipaz(msoItem: DataItem): Pair<DataItem, Boolean> {
    if (msoItem.majorType != MajorType.MAP) {
        return Pair(msoItem, false)
    }
    val validityRaw = msoItem.getOrNull("validityInfo")
        ?: throw IllegalArgumentException(
            "MSO missing validityInfo (" + describeCborItem("mso", msoItem) + ")",
        )
    val validity = unwrapPossiblyTaggedMap(validityRaw, "validityInfo")

    val signedExisting = validityFirst(validity, "signed", "signedAt", "Signed")
    val validFromExisting = validityFirst(validity, "validFrom", "valid_from", "ValidFrom")
    val validUntilExisting = validityFirst(validity, "validUntil", "valid_until", "ValidUntil")

    val nowDt: DataItem = System.currentTimeMillis().toDataItemDateTimeString()
    val farFuture: DataItem = 4_102_444_800_000L.toDataItemDateTimeString()
    val signedItem = coerceToMultipazDateTime(signedExisting, validFromExisting?.let {
        coerceToMultipazDateTime(it, nowDt)
    } ?: nowDt)
    val validFromItem = coerceToMultipazDateTime(validFromExisting, signedItem)
    val validUntilItem = coerceToMultipazDateTime(validUntilExisting, farFuture)

    val datesAlreadyOk =
        signedExisting != null &&
            validFromExisting != null &&
            validUntilExisting != null &&
            isMultipazDateTime(signedExisting) &&
            isMultipazDateTime(validFromExisting) &&
            isMultipazDateTime(validUntilExisting) &&
            validityRaw.majorType == MajorType.MAP &&
            validityRaw === validity
    if (datesAlreadyOk) {
        return Pair(msoItem, false)
    }

    val validityKeys = try {
        validity.asMap.keys.joinToString(", ") { it.toString() }
    } catch (_: Throwable) {
        "?"
    }
    Log.w(
        TAG,
        "MSO validityInfo needs Multipaz tdate coercion (keys=[$validityKeys]; " +
            "signed=${signedExisting != null} validFrom=${validFromExisting != null} " +
            "validUntil=${validUntilExisting != null}) — rewriting validityInfo",
    )

    val newValidity = buildCborMap {
        for ((k, v) in validity.asMap) {
            val keyText = tstrKeyOrNull(k)
            if (keyText == "signed" || keyText == "validFrom" || keyText == "validUntil" ||
                keyText == "signedAt" || keyText == "valid_from" || keyText == "valid_until"
            ) {
                // replaced below with coerced ISO tdates
                continue
            }
            put(k, v)
        }
        put("signed", signedItem)
        put("validFrom", validFromItem)
        put("validUntil", validUntilItem)
    }
    val newMso = buildCborMap {
        var replacedValidity = false
        for ((k, v) in msoItem.asMap) {
            val keyText = tstrKeyOrNull(k)
            if (keyText == "validityInfo") {
                put("validityInfo", newValidity)
                replacedValidity = true
            } else {
                put(k, v)
            }
        }
        if (!replacedValidity) {
            put("validityInfo", newValidity)
        }
    }
    return Pair(newMso, true)
}

internal fun isMultipazDateTime(item: DataItem): Boolean {
    return try {
        item.asDateTimeString
        true
    } catch (_: Throwable) {
        false
    }
}

/**
 * Accepts Multipaz tag-0 tdate, plain ISO-8601 tstr, or epoch seconds/millis int.
 * Falls back to [fallback] when the issuer encoding is not convertible.
 */
internal fun coerceToMultipazDateTime(item: DataItem?, fallback: DataItem): DataItem {
    if (item == null) {
        return fallback
    }
    if (isMultipazDateTime(item)) {
        return item
    }
    try {
        when (item.majorType) {
            MajorType.UNICODE_STRING ->
                return item.asTstr.toDataItemDateTimeString()
            MajorType.TAG -> {
                val tagged = item as Tagged
                val inner = tagged.taggedItem
                if (inner.majorType == MajorType.UNICODE_STRING) {
                    return inner.asTstr.toDataItemDateTimeString()
                }
            }
            MajorType.UNSIGNED_INTEGER, MajorType.NEGATIVE_INTEGER -> {
                val n = item.asNumber
                val millis = if (n < 1_000_000_000_000L) n * 1000L else n
                return millis.toDataItemDateTimeString()
            }
            MajorType.BYTE_STRING -> {
                val decoded = Cbor.decode(item.asBstr)
                return coerceToMultipazDateTime(decoded, fallback)
            }
            else -> Unit
        }
    } catch (e: Throwable) {
        Log.w(TAG, "Could not coerce validity date (${describeCborItem("date", item)})", e)
    }
    Log.w(
        TAG,
        "Replacing non-tdate validity field with synthesized Multipaz tdate " +
            "(${describeCborItem("date", item)})",
    )
    return fallback
}

internal fun unwrapPossiblyTaggedMap(item: DataItem, label: String): DataItem {
    if (item.majorType == MajorType.MAP) {
        return item
    }
    if (item is Tagged) {
        Log.i(TAG, "$label is CBOR tag ${item.tagNumber} — unwrapping to map")
        return try {
            item.asTaggedEncodedCbor
        } catch (_: IllegalArgumentException) {
            unwrapPossiblyTaggedMap(item.taggedItem, label)
        }.also {
            require(it.majorType == MajorType.MAP) {
                "$label tagged value is not a map (${describeCborItem(label, it)})"
            }
        }
    }
    if (item.majorType == MajorType.BYTE_STRING) {
        return unwrapPossiblyTaggedMap(Cbor.decode(item.asBstr), label)
    }
    throw IllegalArgumentException(
        "$label must be a CBOR map (${describeCborItem(label, item)})",
    )
}

internal fun validityFirst(validity: DataItem, vararg keys: String): DataItem? {
    for (key in keys) {
        validity.getOrNull(key)?.let { return it }
    }
    return null
}

internal fun tstrKeyOrNull(key: DataItem): String? {
    return try {
        if (key.majorType == MajorType.UNICODE_STRING) key.asTstr else null
    } catch (_: Throwable) {
        null
    }
}

/** Same check Multipaz [MdocCredential] mso lazy uses: decode → tagged → bstr. */
internal fun isMultipazCompatibleMsoPayload(payload: ByteArray): Boolean {
    return try {
        Cbor.decode(payload).asTagged.asBstr
        true
    } catch (_: Throwable) {
        false
    }
}

internal fun mobileSecurityObjectFromIssuerAuthPayload(payload: ByteArray): MobileSecurityObject {
    val decoded = Cbor.decode(payload)
    val msoRaw = unwrapMobileSecurityObjectDataItem(decoded, depth = 0)
    Log.i(TAG, describeCborItem("MSO before normalize", msoRaw))
    val (msoItem, normalized) = normalizeMsoValidityInfoForMultipaz(msoRaw)
    if (normalized) {
        Log.i(TAG, describeCborItem("MSO after normalize", msoItem))
    }
    return try {
        MobileSecurityObject.fromDataItem(msoItem)
    } catch (e: IllegalArgumentException) {
        // Dates or missing signed — force a clean validityInfo and retry once.
        Log.w(
            TAG,
            "MSO fromDataItem failed (${e.message}) — forcing Multipaz-compatible validityInfo",
            e,
        )
        val forced = forceMsoValidityInfo(msoItem)
        MobileSecurityObject.fromDataItem(forced)
    }
}

internal fun forceMsoValidityInfo(msoItem: DataItem): DataItem {
    val nowDt: DataItem = System.currentTimeMillis().toDataItemDateTimeString()
    val farFuture: DataItem = 4_102_444_800_000L.toDataItemDateTimeString()
    val newValidity = buildCborMap {
        put("signed", nowDt)
        put("validFrom", nowDt)
        put("validUntil", farFuture)
    }
    return buildCborMap {
        for ((k, v) in msoItem.asMap) {
            if (tstrKeyOrNull(k) != "validityInfo") {
                put(k, v)
            }
        }
        put("validityInfo", newValidity)
    }
}

internal fun unwrapMobileSecurityObjectDataItem(item: DataItem, depth: Int): DataItem {
    require(depth < 4) {
        "issuerAuth COSE payload nesting too deep while looking for MobileSecurityObject"
    }
    // Standard path: tag 24 → bstr → MSO map
    if (item is Tagged && item.tagNumber == Tagged.ENCODED_CBOR) {
        return try {
            item.asTaggedEncodedCbor
        } catch (e: IllegalArgumentException) {
            // Tag 24 present but tagged item was not a bstr (e.g. bare MSO map under tag 24)
            Log.w(TAG, "tag-24 MSO unwrap failed (${e.message}); trying taggedItem directly", e)
            unwrapMobileSecurityObjectDataItem(item.taggedItem, depth + 1)
        }
    }
    // Bare MSO map (missing tag 24) — common non-compliant issuer encoding
    if (item.majorType == MajorType.MAP &&
        item.getOrNull("docType") != null &&
        item.getOrNull("valueDigests") != null
    ) {
        Log.w(
            TAG,
            "issuerAuth payload is a bare MSO map (docType=${item.getOrNull("docType")}) — " +
                "ISO requires #6.24(bstr .cbor MSO); accepting for presentment",
        )
        return item
    }
    // Plain bstr containing MSO CBOR (with or without an inner tag 24)
    if (item.majorType == MajorType.BYTE_STRING) {
        return unwrapMobileSecurityObjectDataItem(Cbor.decode(item.asBstr), depth + 1)
    }
    val detail = when (item.majorType) {
        MajorType.MAP -> {
            val keys = try {
                item.asMap.keys.joinToString(", ") { it.toString() }
            } catch (_: Throwable) {
                "?"
            }
            "map keys=[$keys]"
        }
        MajorType.TAG -> "tagNumber=${(item as Tagged).tagNumber}"
        MajorType.ARRAY -> "array size=${item.asArray.size}"
        else -> item.majorType.toString()
    }
    throw IllegalArgumentException(
        "issuerAuth COSE payload is not MobileSecurityObjectBytes (#6.24(bstr .cbor MSO)). $detail",
    )
}
