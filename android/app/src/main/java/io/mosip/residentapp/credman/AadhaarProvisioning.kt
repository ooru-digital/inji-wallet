package io.mosip.residentapp.credman

import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import android.util.Log
import com.nimbusds.jose.EncryptionMethod
import com.nimbusds.jose.JWEAlgorithm
import com.nimbusds.jose.JWEHeader
import com.nimbusds.jose.JWEObject
import com.nimbusds.jose.JWSAlgorithm
import com.nimbusds.jose.JWSObject
import com.nimbusds.jose.Payload
import com.nimbusds.jose.crypto.RSADecrypter
import com.nimbusds.jose.crypto.RSAEncrypter
import com.nimbusds.jose.crypto.RSASSAVerifier
import com.nimbusds.jose.jwk.JWKSet
import com.nimbusds.jose.jwk.KeyUse
import com.nimbusds.jose.jwk.RSAKey
import io.mosip.residentapp.BuildConfig
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.interfaces.RSAPublicKey
import java.util.UUID

/**
 * Aadhaar "Add to wallet", the way UIDAI's sample wallet does it. This is UIDAI's own exchange, not
 * an OpenID4VCI download:
 *
 * 1. The Aadhaar app calls `CredentialManager.createCredential` and the user picks CredIssuer Wallet
 *    ([CreateCredentialActivity]). The request carries a nonce in
 *    `data.grants.authorization_code.issuer_state`.
 * 2. [startRequest] makes a one-time RSA keystore key attested with that nonce, and encrypts a
 *    credential request (the key's attestation chain and its public key, for the response) to UIDAI.
 *    The returned link opens the Aadhaar app, where the user authenticates.
 * 3. The Aadhaar app answers on `wallet://launch?credential_response=<JWS>` ([AadhaarResponseActivity]):
 *    [readResponse] checks UIDAI's signature, then decrypts `encrypted_credential_payload` with the
 *    one-time key.
 *
 * Only one request is pending at a time; its key is deleted once the response is read, or when a new
 * request replaces it.
 */
object AadhaarProvisioning {
    private const val TAG = "AadhaarProvisioning"

    /**
     * The Aadhaar apps, each with the UIDAI key set it uses (assets/credman/uidai_jwks_<set>.json).
     * Requests from any other app are not UIDAI's exchange.
     */
    private val AADHAAR_APPS = mapOf(
        "in.gov.uidai.pehchaan" to "prod",
        "in.gov.uidai.pehchaan.nonprod" to "staging",
    )
    private val PROTOCOLS = setOf("openid4vci-v1", "openid4vci1.0", "openid4vci")

    private const val REQUEST_LINK = "https://uidai.gov.in/app/credentialRequest"
    private const val KEYSTORE = "AndroidKeyStore"
    private const val KEY_ALIAS_PREFIX = "credman_aadhaar_"
    private const val KEY_SIZE = 2048
    private const val PREFS = "credman_aadhaar"
    private const val PREF_KEY_ALIAS = "pendingKeyAlias"
    private const val PREF_STARTED_AT = "pendingStartedAt"
    private const val PREF_KEY_SET = "pendingKeySet"
    /** A response this long after the request is refused; the user starts again from the Aadhaar app. */
    private const val PENDING_TTL_MS = 30 * 60 * 1000L

    class ProvisioningException(message: String, cause: Throwable? = null) :
        Exception(message, cause)

    /** The part of the Aadhaar app's request the exchange uses, and the UIDAI key set for its app. */
    data class Request(val issuerState: String, val keySet: String)

    fun isAadhaarApp(packageName: String): Boolean = packageName in AADHAAR_APPS

    /**
     * The first OpenID4VCI-labelled request in Credential Manager's request JSON, or null (also when
     * the caller isn't an Aadhaar app).
     */
    fun parseRequest(requestJson: String, callerPackage: String): Request? {
        val keySet = AADHAAR_APPS[callerPackage] ?: return null
        val requests = JSONObject(requestJson).optJSONArray("requests") ?: return null
        for (i in 0 until requests.length()) {
            val request = requests.optJSONObject(i) ?: continue
            if (request.optString("protocol") !in PROTOCOLS) continue
            val data = request.optJSONObject("data") ?: continue
            val issuerState = data.optJSONObject("grants")
                ?.optJSONObject("authorization_code")
                ?.optString("issuer_state")
                .orEmpty()
            if (issuerState.isEmpty()) {
                Log.w(TAG, "Aadhaar request has no issuer_state; the key attestation has no challenge")
            }
            return Request(issuerState, keySet)
        }
        return null
    }

    /**
     * Makes the one-time key and returns the link that opens the Aadhaar app with the encrypted
     * credential request. Slow (keystore key generation, StrongBox where present): call off the
     * main thread.
     */
    fun startRequest(context: Context, request: Request): Uri {
        val appContext = context.applicationContext
        discardPending(appContext)

        val alias = KEY_ALIAS_PREFIX + UUID.randomUUID()
        generateKey(appContext, alias, request.issuerState.toByteArray(Charsets.UTF_8))
        val keyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        val chain = keyStore.getCertificateChain(alias)
            ?: throw ProvisioningException("The new keystore key has no attestation chain")
        val publicKey = chain[0].publicKey as RSAPublicKey

        val credentialRequest = buildCredentialRequest(
            attestationChain = chain.map { Base64.encodeToString(it.encoded, Base64.NO_WRAP) },
            publicKey = publicKey,
        )
        val encrypted = encryptToUidai(appContext, request.keySet, credentialRequest.toString())

        appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(PREF_KEY_ALIAS, alias)
            .putLong(PREF_STARTED_AT, System.currentTimeMillis())
            .putString(PREF_KEY_SET, request.keySet)
            .commit()
        Log.i(TAG, "Aadhaar request ready (${request.keySet} keys, attestation chain of ${chain.size})")

        return Uri.parse(REQUEST_LINK).buildUpon()
            .appendQueryParameter("clientPackage", appContext.packageName)
            .appendQueryParameter("data", encrypted)
            .build()
    }

    /**
     * Checks UIDAI's signature on the Aadhaar app's response and decrypts the credential payload
     * with the pending request's key. Returns the decrypted JSON. Call off the main thread.
     */
    fun readResponse(context: Context, responseJws: String): String {
        val appContext = context.applicationContext
        val prefs = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val alias = prefs.getString(PREF_KEY_ALIAS, null)
            ?: throw ProvisioningException("No Aadhaar request is waiting for a response")
        if (System.currentTimeMillis() - prefs.getLong(PREF_STARTED_AT, 0) > PENDING_TTL_MS) {
            discardPending(appContext)
            throw ProvisioningException("The Aadhaar request expired")
        }

        // A forged or garbled response is refused before the pending request is touched, so it
        // can't cancel the user's real one.
        // Checked against the key set of the Aadhaar app the request went to.
        val keySet = prefs.getString(PREF_KEY_SET, null) ?: "prod"
        val verified = verifyUidaiSignature(appContext, keySet, responseJws)
        val encryptedPayload = verified.optString("encrypted_credential_payload")
            .ifEmpty { throw ProvisioningException("The response has no encrypted_credential_payload") }
        if (BuildConfig.DEBUG) {
            Log.d(TAG, "Signed response fields: ${verified.keys().asSequence().toList()}")
        }

        val privateKey = KeyStore.getInstance(KEYSTORE).apply { load(null) }
            .getKey(alias, null) as? PrivateKey
            ?: throw ProvisioningException("The Aadhaar request's key is gone")
        val plaintext = try {
            JWEObject.parse(encryptedPayload).run {
                decrypt(RSADecrypter(privateKey))
                payload.toString()
            }
        } catch (e: Exception) {
            throw ProvisioningException("Couldn't decrypt the Aadhaar credential", e)
        }
        discardPending(appContext)
        return plaintext
    }

    /** Deletes the pending request's key, if any. */
    fun discardPending(context: Context) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        prefs.getString(PREF_KEY_ALIAS, null)?.let { alias ->
            try {
                KeyStore.getInstance(KEYSTORE).apply { load(null) }.deleteEntry(alias)
            } catch (e: Exception) {
                Log.w(TAG, "Couldn't delete the old Aadhaar request key", e)
            }
        }
        prefs.edit().clear().commit()
    }

    /**
     * The request UIDAI's sample wallet sends, field for field: an attestation proof of the one-time
     * key, and that key as the encryption key for the response.
     */
    private fun buildCredentialRequest(attestationChain: List<String>, publicKey: RSAPublicKey): JSONObject {
        val attestation = JSONObject()
            .put("android_keystore_attestation", JSONArray().put(JSONArray(attestationChain)))
        val responseKey = RSAKey.Builder(publicKey)
            .keyID(UUID.randomUUID().toString().replace("-", "").uppercase())
            .keyUse(KeyUse.ENCRYPTION)
            .algorithm(JWEAlgorithm.RSA_OAEP)
            .build()
        return JSONObject()
            .put("credential_identifier", "1_${UUID.randomUUID()}")
            .put("credential_configuration_id", "")
            .put("credential_type", "mdoc")
            .put(
                "proof",
                JSONObject()
                    .put("proof_type", "attestation")
                    // UIDAI expects the attestation object as a JSON string, not an object.
                    .put("attestation", attestation.toString()),
            )
            .put(
                "credential_response_encryption",
                JSONObject()
                    .put("jwk", JSONObject(responseKey.toJSONObject()))
                    .put("enc", "A256GCM")
                    .put("zip", "none"),
            )
    }

    /** JWE (RSA-OAEP-256, A256GCM) to UIDAI's encryption key, then standard base64 of the compact form. */
    private fun encryptToUidai(context: Context, keySet: String, plaintext: String): String {
        val key = uidaiKeys(context, keySet).keys.filterIsInstance<RSAKey>()
            .firstOrNull { it.keyUse == KeyUse.ENCRYPTION }
            ?: throw ProvisioningException("UIDAI's key set has no encryption key")
        val jwe = JWEObject(
            JWEHeader.Builder(JWEAlgorithm.RSA_OAEP_256, EncryptionMethod.A256GCM).build(),
            Payload(plaintext.toByteArray(Charsets.UTF_8)),
        )
        jwe.encrypt(RSAEncrypter(key.toRSAPublicKey()))
        return Base64.encodeToString(jwe.serialize().toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
    }

    /** RS256 by UIDAI's signing key (picked by kid); returns the payload. */
    private fun verifyUidaiSignature(context: Context, keySet: String, jws: String): JSONObject {
        val jwsObject = try {
            JWSObject.parse(jws)
        } catch (e: Exception) {
            throw ProvisioningException("The Aadhaar app's response isn't a JWS", e)
        }
        if (jwsObject.header.algorithm != JWSAlgorithm.RS256) {
            throw ProvisioningException("Unexpected response signature algorithm ${jwsObject.header.algorithm}")
        }
        val kid = jwsObject.header.keyID
            ?: throw ProvisioningException("The response signature names no key")
        val key = uidaiKeys(context, keySet).getKeyByKeyId(kid) as? RSAKey
        if (key == null || key.keyUse != KeyUse.SIGNATURE) {
            throw ProvisioningException("The response is signed with a key not in UIDAI's $keySet set ($kid)")
        }
        val valid = try {
            jwsObject.verify(RSASSAVerifier(key))
        } catch (e: Exception) {
            throw ProvisioningException("Couldn't check the response signature", e)
        }
        if (!valid) {
            throw ProvisioningException("The response signature is invalid")
        }
        return JSONObject(jwsObject.payload.toString())
    }

    /** UIDAI's public keys: "prod" for the Play Store Aadhaar app, "staging" for the nonprod one. */
    private fun uidaiKeys(context: Context, keySet: String): JWKSet {
        val path = "credman/uidai_jwks_$keySet.json"
        val json = try {
            context.assets.open(path).bufferedReader().use { it.readText() }
        } catch (e: java.io.FileNotFoundException) {
            // Not committed; the build's checkUidaiKeys task should have caught this.
            throw ProvisioningException("UIDAI keys missing from the app: assets/$path", e)
        }
        return JWKSet.parse(json)
    }

    /**
     * RSA, OAEP with SHA-1 (the response is RSA-OAEP), attested with the request's nonce; in
     * StrongBox where the phone has it, as UIDAI's sample does.
     */
    private fun generateKey(context: Context, alias: String, challenge: ByteArray) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
            context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
        ) {
            try {
                generateKey(alias, challenge, strongBox = true)
                return
            } catch (e: StrongBoxUnavailableException) {
                Log.i(TAG, "StrongBox unavailable, using the regular keystore")
            }
        }
        generateKey(alias, challenge, strongBox = false)
    }

    private fun generateKey(alias: String, challenge: ByteArray, strongBox: Boolean) {
        val spec = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setKeySize(KEY_SIZE)
            .setBlockModes(KeyProperties.BLOCK_MODE_ECB)
            .setDigests(KeyProperties.DIGEST_SHA1)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_RSA_OAEP)
            .setAttestationChallenge(challenge)
            .apply {
                if (strongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    setIsStrongBoxBacked(true)
                }
            }
            .build()
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA, KEYSTORE).apply {
            initialize(spec)
            generateKeyPair()
        }
    }
}
