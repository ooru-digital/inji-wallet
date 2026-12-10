package io.mosip.residentapp.credman

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.widget.Toast
import androidx.credentials.CreateCredentialRequest
import androidx.credentials.CreateDigitalCredentialRequest
import androidx.credentials.ExperimentalDigitalCredentialApi
import androidx.credentials.exceptions.CreateCredentialException
import androidx.credentials.exceptions.CreateCredentialUnknownException
import androidx.credentials.provider.CallingAppInfo
import androidx.credentials.provider.PendingIntentHandler
import io.mosip.residentapp.BuildConfig
import io.mosip.residentapp.R
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/**
 * Opened by Credential Manager when the user picks CredIssuer Wallet to save a credential offered
 * through `CredentialManager.createCredential` (registered by [CredmanIssuanceRegistrar]).
 *
 * For now this only records who called and what was offered, so the real Aadhaar app's request
 * can be captured (`adb logcat -s CredmanIssuance`), then tells the caller the wallet can't save
 * it yet. Downloading the credential is the next step.
 */
@OptIn(ExperimentalDigitalCredentialApi::class)
class CreateCredentialActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null) {
            return
        }
        val request = PendingIntentHandler.retrieveProviderCreateCredentialRequest(intent)
        if (request == null) {
            Log.e(TAG, "Opened without a create-credential request")
            finishWithError(getString(R.string.credman_issuance_invalid_request))
            return
        }
        logRequest(request.callingAppInfo, request.callingRequest)
        Toast.makeText(this, R.string.credman_issuance_not_supported, Toast.LENGTH_LONG).show()
        finishWithError(getString(R.string.credman_issuance_not_supported))
    }

    private fun finishWithError(
        message: String,
        exception: CreateCredentialException = CreateCredentialUnknownException(message),
    ) {
        val result = Intent()
        PendingIntentHandler.setCreateCredentialException(result, exception)
        setResult(RESULT_OK, result)
        finish()
    }

    private fun logRequest(caller: CallingAppInfo, callingRequest: CreateCredentialRequest) {
        Log.i(TAG, "Caller package=${caller.packageName}")
        Log.i(TAG, "Caller signing cert SHA-256=${signingCertDigests(caller)}")
        Log.i(TAG, "Request type=${callingRequest.type} origin=${callingRequest.origin}")
        val requestJson = requestJsonOf(callingRequest)
        if (requestJson == null) {
            Log.w(TAG, "Request carries no request JSON; data keys=${callingRequest.credentialData.keySet()}")
            return
        }
        // The offer holds a one-time pre-authorized code; only debug builds log it in full.
        val loggable = if (BuildConfig.DEBUG) requestJson else redact(requestJson)
        // Logcat truncates long lines, so the JSON is split into chunks.
        loggable.chunked(LOG_CHUNK).forEachIndexed { i, chunk ->
            Log.i(TAG, "Request JSON [${i + 1}/${(loggable.length + LOG_CHUNK - 1) / LOG_CHUNK}] $chunk")
        }
    }

    private fun requestJsonOf(request: CreateCredentialRequest): String? =
        (request as? CreateDigitalCredentialRequest)?.requestJson
            ?: request.credentialData.getString(BUNDLE_KEY_REQUEST_JSON)

    private fun signingCertDigests(caller: CallingAppInfo): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
            return "unavailable below Android 9"
        }
        val info = caller.signingInfo
        val certs = if (info.hasMultipleSigners()) {
            info.apkContentsSigners
        } else {
            info.signingCertificateHistory
        }
        return certs.joinToString { cert ->
            MessageDigest.getInstance("SHA-256").digest(cert.toByteArray())
                .joinToString(":") { "%02X".format(it) }
        }
    }

    /** Masks secret values (pre-authorized codes, tx codes) while keeping the JSON shape. */
    private fun redact(json: String): String = try {
        redactValue(JSONObject(json)).toString()
    } catch (e: Exception) {
        "<unparseable request JSON, ${json.length} chars>"
    }

    private fun redactValue(value: Any?): Any? = when (value) {
        is JSONObject -> JSONObject().also { out ->
            value.keys().forEach { key ->
                out.put(key, if (key in SECRET_KEYS) "<redacted>" else redactValue(value.get(key)))
            }
        }
        is JSONArray -> JSONArray().also { out ->
            for (i in 0 until value.length()) out.put(redactValue(value.get(i)))
        }
        else -> value
    }

    private companion object {
        const val TAG = "CredmanIssuance"
        const val LOG_CHUNK = 3000
        const val BUNDLE_KEY_REQUEST_JSON = "androidx.credentials.BUNDLE_KEY_REQUEST_JSON"
        val SECRET_KEYS = setOf("pre-authorized_code", "tx_code", "txn_code", "nonce")
    }
}
