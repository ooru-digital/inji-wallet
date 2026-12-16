package io.mosip.residentapp.credman

import android.app.Activity
import android.content.ActivityNotFoundException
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
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/**
 * Opened by Credential Manager when the user picks CredIssuer Wallet to save a credential offered
 * through `CredentialManager.createCredential` (registered by [CredmanIssuanceRegistrar]).
 *
 * The Aadhaar app's request starts UIDAI's exchange ([AadhaarProvisioning]): the wallet hands an
 * encrypted credential request back to the Aadhaar app, and the card arrives later on
 * [AadhaarResponseActivity]. Other apps' offers aren't supported yet and are declined. Every
 * request is logged (`adb logcat -s CredmanIssuance`), secrets only in debug builds.
 */
@OptIn(ExperimentalDigitalCredentialApi::class)
class CreateCredentialActivity : Activity() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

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

        val caller = request.callingAppInfo.packageName
        val aadhaarRequest = if (AadhaarProvisioning.isAadhaarApp(caller)) {
            requestJsonOf(request.callingRequest)?.let {
                runCatching { AadhaarProvisioning.parseRequest(it, caller) }.getOrNull()
            }
        } else {
            null
        }
        if (aadhaarRequest == null) {
            Toast.makeText(this, R.string.credman_issuance_not_supported, Toast.LENGTH_LONG).show()
            finishWithError(getString(R.string.credman_issuance_not_supported))
            return
        }
        startAadhaarRequest(aadhaarRequest, caller)
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    /**
     * Opens the Aadhaar app with the encrypted request. Like UIDAI's sample wallet, Credential
     * Manager gets no result: the card comes back through the Aadhaar app's `wallet://launch` link.
     */
    private fun startAadhaarRequest(request: AadhaarProvisioning.Request, caller: String) {
        scope.launch {
            val link = try {
                withContext(Dispatchers.IO) { AadhaarProvisioning.startRequest(this@CreateCredentialActivity, request) }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                Log.e(TAG, "Couldn't start the Aadhaar request", e)
                Toast.makeText(this@CreateCredentialActivity, R.string.credman_aadhaar_request_failed, Toast.LENGTH_LONG).show()
                finishWithError(getString(R.string.credman_aadhaar_request_failed))
                return@launch
            }
            // Pinned to the app that asked, so it doesn't depend on UIDAI's app-link verification;
            // if that app doesn't take the link, it's opened unpinned, as UIDAI's sample does.
            val toCaller = Intent(Intent.ACTION_VIEW, link).setPackage(caller)
            try {
                startActivity(toCaller)
            } catch (e: ActivityNotFoundException) {
                Log.w(TAG, "$caller doesn't open UIDAI's request link; opening it unpinned")
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, link))
                } catch (e2: ActivityNotFoundException) {
                    Log.e(TAG, "Nothing opens UIDAI's request link")
                    AadhaarProvisioning.discardPending(applicationContext)
                    Toast.makeText(this@CreateCredentialActivity, R.string.credman_aadhaar_request_failed, Toast.LENGTH_LONG).show()
                    finishWithError(getString(R.string.credman_aadhaar_request_failed))
                    return@launch
                }
            }
            finish()
        }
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
        val SECRET_KEYS = setOf("pre-authorized_code", "tx_code", "txn_code", "nonce", "issuer_state")
    }
}
