package io.mosip.residentapp.credman

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.credentials.DigitalCredential
import androidx.credentials.ExperimentalDigitalCredentialApi
import androidx.credentials.registry.provider.RegisterCredentialsRequest
import androidx.credentials.registry.provider.RegistryManager
import io.mosip.residentapp.MainActivity
import io.mosip.residentapp.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * "Add on this device" for verifiers' requests: when a verifier asks for a card the wallet doesn't
 * hold but one of its issuers offers, Credential Manager lists "CredIssuer Wallet - Add <card>"
 * (an inline issuance entry), the way Google Wallet offers "Add a digital Aadhaar".
 *
 * The list of obtainable cards comes from the wallet's issuers' metadata (JS, see
 * shared/credman/credmanIssuance.ts), so nothing is tied to a particular credential: an issuer
 * that offers an Aadhaar mdoc makes Aadhaar requests show the entry. Types the wallet already
 * holds are left out; those cards are listed by [CredmanWalletStore] instead.
 *
 * Matching runs in android/credman-matcher/inline_issuance_matcher.c. Picking the entry opens
 * [GetCredentialActivity], which hands the issuer and credential configuration to the wallet's
 * download flow through [downloadIntent].
 */
@OptIn(ExperimentalDigitalCredentialApi::class)
object CredmanInlineIssuance {
    private const val TAG = "CredmanInlineIssuance"
    private const val REGISTRATION_ID = "credissuer-inline-issuance"
    private const val MATCHER_ASSET = "credman/inline_issuance_matcher.wasm"
    private const val PREFS = "credman_inline_issuance"
    private const val PREF_OBTAINABLE = "obtainable"
    private const val ENTRY_PREFIX = "credissuer-add"
    private const val DOWNLOAD_URI_SCHEME = "credissuer-credman"

    /** A credential configuration one of the wallet's issuers offers. */
    data class Obtainable(
        val issuerId: String,
        val configurationId: String,
        /** mso_mdoc, dc+sd-jwt or vc+sd-jwt. */
        val format: String,
        /** mdoc docType or SD-JWT VC vct. */
        val type: String,
        val name: String,
        val issuerName: String?,
    )

    private val lock = Mutex()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** At app start: keeps the registration (and its matcher) current after an app update. */
    @JvmStatic
    fun registerAsync(context: Context) {
        val appContext = context.applicationContext
        scope.launch { register(appContext) }
    }

    /** Replaces the obtainable list (from the JS side) and re-registers. */
    suspend fun setObtainable(context: Context, obtainable: List<Obtainable>) {
        val json = JSONArray()
        for (o in obtainable) {
            json.put(
                JSONObject()
                    .put("issuerId", o.issuerId)
                    .put("configurationId", o.configurationId)
                    .put("format", o.format)
                    .put("type", o.type)
                    .put("name", o.name)
                    .put("issuerName", o.issuerName),
            )
        }
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(PREF_OBTAINABLE, json.toString()).apply()
        register(context)
    }

    /**
     * Registers the obtainable cards the wallet doesn't hold. Called when the obtainable list
     * changes and after every card sync, since a card just added or removed changes what is left.
     */
    suspend fun register(context: Context) = lock.withLock {
        val appContext = context.applicationContext
        try {
            val held = CredmanWalletStore.heldTypes(appContext)
            val entries = loadObtainable(appContext).filter { typeKey(it.format, it.type) !in held }
            RegistryManager.create(appContext).registerCredentials(
                object : RegisterCredentialsRequest(
                    type = DigitalCredential.TYPE_DIGITAL_CREDENTIAL,
                    id = REGISTRATION_ID,
                    credentials = buildBlob(appContext, entries),
                    matcher = appContext.assets.open(MATCHER_ASSET).use { it.readBytes() },
                ) {},
            )
            Log.i(TAG, "Registered ${entries.size} obtainable card type(s)")
        } catch (e: Exception) {
            Log.w(TAG, "Inline issuance registration failed", e)
        }
    }

    /** "mdoc|<docType>" or "sdjwt|<vct>": the two SD-JWT format names are the same card. */
    fun typeKey(format: String, type: String): String =
        (if (format == "mso_mdoc") "mdoc" else "sdjwt") + "|" + type

    /** Whether a selected Credential Manager entry is one of ours. */
    fun isEntry(entryId: String?): Boolean = entryId?.startsWith("$ENTRY_PREFIX ") == true

    /**
     * The intent that opens the wallet's download for the picked entry: MainActivity with a
     * `credissuer-credman://add?issuer=…&configuration=…` link, which the Home screen routes to the
     * issuer's download.
     */
    fun downloadIntent(context: Context, entryId: String): Intent? {
        val parts = entryId.split(" ")
        if (parts.size != 3 || parts[0] != ENTRY_PREFIX) return null
        val issuerId = URLDecoder.decode(parts[1], "UTF-8")
        val configurationId = URLDecoder.decode(parts[2], "UTF-8")
        val uri = Uri.Builder()
            .scheme(DOWNLOAD_URI_SCHEME)
            .authority("add")
            .appendQueryParameter("issuer", issuerId)
            .appendQueryParameter("configuration", configurationId)
            .build()
        return Intent(Intent.ACTION_VIEW, uri, context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }

    private fun entryId(o: Obtainable) =
        "$ENTRY_PREFIX ${URLEncoder.encode(o.issuerId, "UTF-8")} ${URLEncoder.encode(o.configurationId, "UTF-8")}"

    private fun loadObtainable(context: Context): List<Obtainable> {
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(PREF_OBTAINABLE, null) ?: return emptyList()
        val json = JSONArray(raw)
        return (0 until json.length()).mapNotNull { i ->
            val o = json.optJSONObject(i) ?: return@mapNotNull null
            Obtainable(
                issuerId = o.optString("issuerId").ifEmpty { return@mapNotNull null },
                configurationId = o.optString("configurationId").ifEmpty { return@mapNotNull null },
                format = o.optString("format").ifEmpty { return@mapNotNull null },
                type = o.optString("type").ifEmpty { return@mapNotNull null },
                name = o.optString("name"),
                issuerName = o.optString("issuerName").ifEmpty { null },
            )
        }
    }

    /**
     * Layout read by the matcher: `[int32 LE offset of the JSON][icon PNG][JSON]`, JSON =
     * `{"title", "icon": {"start", "length"}, "entries": [{"id", "format", "type", "subtitle"}]}`.
     */
    private fun buildBlob(context: Context, entries: List<Obtainable>): ByteArray {
        val icon = CredmanIssuanceRegistrar.appIconPng(context)
        val list = JSONArray()
        for (o in entries) {
            list.put(
                JSONObject()
                    .put("id", entryId(o))
                    .put("format", o.format)
                    .put("type", o.type)
                    .put("subtitle", subtitleOf(context, o)),
            )
        }
        val json = JSONObject()
            .put("title", context.getString(R.string.app_name))
            .put("icon", JSONObject().put("start", Int.SIZE_BYTES).put("length", icon.size))
            .put("entries", list)
        val offset = ByteBuffer.allocate(Int.SIZE_BYTES)
            .order(ByteOrder.LITTLE_ENDIAN)
            .putInt(Int.SIZE_BYTES + icon.size)
            .array()
        return ByteArrayOutputStream().apply {
            write(offset)
            write(icon)
            write(json.toString().toByteArray(Charsets.UTF_8))
        }.toByteArray()
    }

    private fun subtitleOf(context: Context, o: Obtainable): String {
        val name = o.name.ifBlank { o.type }
        return if (o.issuerName.isNullOrBlank()) {
            context.getString(R.string.credman_inline_issuance_subtitle, name)
        } else {
            context.getString(R.string.credman_inline_issuance_subtitle_from, name, o.issuerName)
        }
    }
}
