@file:OptIn(kotlin.time.ExperimentalTime::class)
package io.mosip.residentapp.credman

import android.app.Activity
import android.content.Context
import android.util.Log
import io.mosip.residentapp.mdoc.InjiSecureKeystoreSecureArea
import io.mosip.residentapp.mdoc.MdocMultipazBootstrap
import io.mosip.residentapp.mdoc.decodeIssuerSignedCompact
import io.mosip.residentapp.mdoc.extractIssuerSignedBytes
import io.mosip.residentapp.mdoc.mobileSecurityObjectFromIssuerAuthPayload
import io.mosip.residentapp.mdoc.parseIssuerAuthAsCoseSign1
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.io.bytestring.ByteString
import kotlinx.serialization.json.jsonPrimitive
import org.multipaz.cbor.Cbor
import org.multipaz.crypto.EcPublicKey
import org.multipaz.crypto.EcPublicKeyDoubleCoordinate
import org.multipaz.digitalcredentials.DigitalCredentials
import org.multipaz.digitalcredentials.getDefault
import org.multipaz.document.DocumentStore
import org.multipaz.document.buildDocumentStore
import org.multipaz.documenttype.DocumentType
import org.multipaz.documenttype.DocumentTypeRepository
import org.multipaz.mdoc.credential.MdocCredential
import org.multipaz.sdjwt.SdJwt
import org.multipaz.sdjwt.credential.KeyBoundSdJwtVcCredential
import org.multipaz.sdjwt.credential.SdJwtVcCredential
import org.multipaz.securearea.SecureAreaRepository
import org.multipaz.storage.android.AndroidStorage
import org.multipaz.util.toHex
import java.io.File
import java.lang.ref.WeakReference

/**
 * The wallet's mdoc and SD-JWT VC cards, mirrored into a Multipaz [DocumentStore] so Android
 * Credential Manager can offer them to any verifier (websites through the W3C Digital Credentials
 * API, or apps through `CredentialManager.getCredential`).
 *
 * Nothing here is tied to a particular credential: each card is exported with all of its claims,
 * and Multipaz's matcher evaluates whatever DCQL / ISO request the verifier sends against them.
 * Picking a card in the system sheet opens [GetCredentialActivity].
 *
 * The JS store stays the source of truth; [sync] replaces the mirror whenever the card list
 * changes. Only cards bound to the wallet's hardware keystore key (alias `ES256`) can be presented,
 * since that key signs DeviceAuth / the key-binding JWT.
 */
object CredmanWalletStore {
    private const val TAG = "CredmanPresentation"
    private const val DB_FILE = "credman_presentment.db"
    private const val PREFS = "credman_presentment"
    private const val PREF_FINGERPRINT = "sync_fingerprint"
    const val DOMAIN_MDOC = "mdoc"
    const val DOMAIN_SDJWT = "sdjwt"

    /** Protocols this wallet answers; Multipaz builds the response for each of them. */
    private val PROTOCOLS = setOf("openid4vp-v1-unsigned", "openid4vp-v1-signed", "org-iso-mdoc")

    /** A card as the JS side sends it. */
    data class WalletCard(
        val id: String,
        val format: String,
        val credential: String,
        val title: String?,
        val subtitle: String?,
    )

    private val lock = Mutex()
    private var store: DocumentStore? = null
    private var promptActivity: WeakReference<Activity>? = null

    /** The activity that hosts the keystore's biometric prompt while presenting. */
    fun setPromptActivity(activity: Activity?) {
        promptActivity = activity?.let { WeakReference(it) }
    }

    /**
     * Opens the persistent store, or returns null when the wallet has no `ES256` keystore key yet
     * (wallet not set up), in which case there is nothing that could be presented.
     */
    suspend fun documentStore(context: Context): DocumentStore? = lock.withLock {
        openLocked(context.applicationContext)
    }

    private fun openLocked(context: Context): DocumentStore? {
        store?.let { return it }
        MdocMultipazBootstrap.initFrom(context)
        val walletKey = walletPublicKey(context) ?: return null
        val secureArea = InjiSecureKeystoreSecureArea(context, walletKey) { promptActivity?.get() }
        val storage = AndroidStorage(File(context.noBackupFilesDir, DB_FILE).absolutePath)
        return buildDocumentStore(
            storage = storage,
            secureAreaRepository = SecureAreaRepository.Builder().add(secureArea).build(),
        ) {}.also { store = it }
    }

    private fun walletPublicKey(context: Context): EcPublicKey? = try {
        InjiSecureKeystoreSecureArea.retrieveEs256PublicKey(context)
    } catch (e: Exception) {
        Log.i(TAG, "No ES256 wallet key yet; nothing to offer to Credential Manager")
        null
    }

    /**
     * Built from the cards themselves (no hard-coded types): every docType / vct present gets a
     * bare type, so claims are shown by their element names unless the type is known.
     */
    suspend fun documentTypeRepository(store: DocumentStore): DocumentTypeRepository {
        val repository = DocumentTypeRepository()
        val seen = mutableSetOf<String>()
        for (document in store.listDocuments()) {
            for (credential in document.getCertifiedCredentials()) {
                val type = when (credential) {
                    is MdocCredential -> credential.docType
                    is SdJwtVcCredential -> credential.vct
                    else -> continue
                }
                if (!seen.add(type)) continue
                repository.addDocumentType(
                    when (credential) {
                        is MdocCredential -> DocumentType.Builder(type).addMdocDocumentType(type)
                        else -> DocumentType.Builder(type).addJsonDocumentType(type, keyBound = true)
                    }.build(),
                )
            }
        }
        return repository
    }

    /** Replaces the mirrored cards (when they changed) and refreshes the Credential Manager registration. */
    suspend fun sync(context: Context, cards: List<WalletCard>) {
        syncLocked(context, cards)
        // What the wallet holds decides which "Add <card>" entries are still offered.
        CredmanInlineIssuance.register(context)
    }

    private suspend fun syncLocked(context: Context, cards: List<WalletCard>) = lock.withLock {
        val appContext = context.applicationContext
        val store = openLocked(appContext) ?: return@withLock
        val prefs = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val fingerprint = fingerprintOf(cards)
        if (prefs.getString(PREF_FINGERPRINT, null) != fingerprint) {
            for (document in store.listDocuments()) {
                store.deleteDocument(document.identifier)
            }
            var added = 0
            for (card in cards) {
                try {
                    if (addCard(appContext, store, card)) added++
                } catch (e: Exception) {
                    Log.w(TAG, "Skipping card ${card.id} (${card.format}): ${e.message}")
                }
            }
            prefs.edit().putString(PREF_FINGERPRINT, fingerprint).apply()
            Log.i(TAG, "Mirrored $added of ${cards.size} card(s) for Credential Manager")
        }
        register(store)
    }

    suspend fun clear(context: Context) {
        clearLocked(context)
        CredmanInlineIssuance.register(context)
    }

    private suspend fun clearLocked(context: Context) = lock.withLock {
        val appContext = context.applicationContext
        val store = openLocked(appContext) ?: return@withLock
        for (document in store.listDocuments()) {
            store.deleteDocument(document.identifier)
        }
        appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()
        register(store)
    }

    /** The card types in the store, as [CredmanInlineIssuance.typeKey]s. */
    suspend fun heldTypes(context: Context): Set<String> = lock.withLock {
        val store = openLocked(context.applicationContext) ?: return@withLock emptySet()
        val held = mutableSetOf<String>()
        for (document in store.listDocuments()) {
            for (credential in document.getCertifiedCredentials()) {
                when (credential) {
                    is MdocCredential -> held += CredmanInlineIssuance.typeKey("mso_mdoc", credential.docType)
                    is SdJwtVcCredential -> held += CredmanInlineIssuance.typeKey("dc+sd-jwt", credential.vct)
                }
            }
        }
        held
    }

    private suspend fun register(store: DocumentStore) {
        val digitalCredentials = DigitalCredentials.getDefault()
        if (!digitalCredentials.registerAvailable) {
            Log.i(TAG, "Credential Manager registration not available on this device")
            return
        }
        digitalCredentials.register(
            documentStore = store,
            documentTypeRepository = documentTypeRepository(store),
            selectedProtocols = PROTOCOLS,
        )
        Log.i(TAG, "Registered ${store.listDocuments().size} card(s) with Credential Manager")
    }

    /** @return true when the card was added; false when it can't be presented by this wallet. */
    private suspend fun addCard(context: Context, store: DocumentStore, card: WalletCard): Boolean {
        val walletKey = walletPublicKey(context) ?: return false
        val secureArea = store.secureAreaRepository.getImplementation(INJI_SECURE_AREA_ID)
            ?: error("Keystore secure area missing")
        return when {
            card.format == "mso_mdoc" -> {
                val issuerSignedBytes = extractIssuerSignedBytes(decodeIssuerSignedCompact(card.credential))
                val issuerAuth = parseIssuerAuthAsCoseSign1(Cbor.decode(issuerSignedBytes)["issuerAuth"])
                val mso = mobileSecurityObjectFromIssuerAuthPayload(
                    issuerAuth.payload ?: error("issuerAuth has no MSO payload"),
                )
                if (!sameKey(mso.deviceKey, walletKey)) {
                    Log.i(TAG, "Card ${card.id}: mdoc deviceKey isn't the wallet keystore key; not offered")
                    return false
                }
                val document = store.createDocument(
                    displayName = card.title ?: mso.docType,
                    typeDisplayName = card.subtitle,
                )
                MdocCredential.createForExistingAlias(
                    document = document,
                    asReplacementForIdentifier = null,
                    domain = DOMAIN_MDOC,
                    secureArea = secureArea,
                    docType = mso.docType,
                    existingKeyAlias = InjiSecureKeystoreSecureArea.INJI_ES256_ALIAS,
                ).certify(ByteString(issuerSignedBytes))
                true
            }
            card.format == "vc+sd-jwt" || card.format == "dc+sd-jwt" -> {
                val compact = card.credential.trim()
                val sdJwt = SdJwt.fromCompactSerialization(compact)
                if (!sameKey(sdJwt.kbKey, walletKey)) {
                    Log.i(TAG, "Card ${card.id}: SD-JWT cnf key isn't the wallet keystore key; not offered")
                    return false
                }
                val vct = sdJwt.jwtBody["vct"]?.jsonPrimitive?.content ?: error("SD-JWT has no vct")
                val document = store.createDocument(
                    displayName = card.title ?: vct,
                    typeDisplayName = card.subtitle,
                )
                KeyBoundSdJwtVcCredential.createForExistingAlias(
                    document = document,
                    asReplacementForIdentifier = null,
                    domain = DOMAIN_SDJWT,
                    secureArea = secureArea,
                    vct = vct,
                    existingKeyAlias = InjiSecureKeystoreSecureArea.INJI_ES256_ALIAS,
                ).certify(ByteString(compact.encodeToByteArray()))
                true
            }
            else -> false
        }
    }

    /** [EcPublicKeyDoubleCoordinate] is a data class over arrays, so `==` compares references. */
    private fun sameKey(a: EcPublicKey?, b: EcPublicKey): Boolean =
        a is EcPublicKeyDoubleCoordinate && b is EcPublicKeyDoubleCoordinate &&
            a.curve == b.curve && a.x.contentEquals(b.x) && a.y.contentEquals(b.y)

    private fun fingerprintOf(cards: List<WalletCard>): String {
        val joined = cards.sortedBy { it.id }.joinToString("\n") {
            "${it.id}|${it.format}|${it.title}|${it.subtitle}|${it.credential}"
        }
        return java.security.MessageDigest.getInstance("SHA-256")
            .digest(joined.encodeToByteArray()).toHex()
    }

    private const val INJI_SECURE_AREA_ID = "InjiSecureKeystoreSecureArea"
}
