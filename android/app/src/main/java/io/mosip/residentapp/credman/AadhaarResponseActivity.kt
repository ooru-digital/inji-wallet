package io.mosip.residentapp.credman

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.util.Log
import android.widget.Toast
import io.mosip.residentapp.BuildConfig
import io.mosip.residentapp.IntentData
import io.mosip.residentapp.MainActivity
import io.mosip.residentapp.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * The Aadhaar app's answer to [CreateCredentialActivity]'s request:
 * `wallet://launch?credential_response=<JWS>` (the link UIDAI's sample wallet handles).
 *
 * The response is checked and decrypted by [AadhaarProvisioning.readResponse], then handed to the
 * wallet's JS side through [IntentData] (flow `credmanAadhaarFlow`) and the wallet is brought to the
 * front. Anyone can open this link, so nothing is trusted before UIDAI's signature is checked, and
 * only the key of the wallet's own pending request can decrypt the payload.
 */
class AadhaarResponseActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null) {
            finish()
            return
        }
        val response = intent?.data?.getQueryParameter(RESPONSE_PARAM)
        if (response.isNullOrEmpty()) {
            Log.e(TAG, "Opened without a $RESPONSE_PARAM")
            fail()
            return
        }
        Log.i(TAG, "Aadhaar response received (${response.length} chars) from ${referrer ?: "unknown"}")
        // The work outlives this activity: once decrypted, the request's key is gone, so the result
        // must not be dropped if the activity is closed meanwhile.
        val appContext = applicationContext
        workScope.launch {
            val credential = try {
                withContext(Dispatchers.IO) { AadhaarProvisioning.readResponse(appContext, response) }
            } catch (e: Exception) {
                Log.e(TAG, "Couldn't read the Aadhaar response", e)
                Toast.makeText(appContext, R.string.credman_aadhaar_response_failed, Toast.LENGTH_LONG).show()
                finish()
                return@launch
            }
            logCredential(credential)
            IntentData.getInstance().setAadhaarCredential(credential)
            openWallet(appContext)
            finish()
        }
    }

    private fun fail() {
        Toast.makeText(this, R.string.credman_aadhaar_response_failed, Toast.LENGTH_LONG).show()
        finish()
    }

    private fun openWallet(context: Context) {
        context.startActivity(
            Intent(context, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
        )
    }

    /**
     * The decrypted payload's layout isn't documented (UIDAI's sample only logs it), so release builds
     * log its field names and debug builds log it whole. It holds the user's Aadhaar data.
     */
    private fun logCredential(credential: String) {
        val fields = runCatching { JSONObject(credential).keys().asSequence().toList() }.getOrNull()
        Log.i(TAG, "Aadhaar credential decrypted: ${credential.length} chars, fields=${fields ?: "not a JSON object"}")
        if (!BuildConfig.DEBUG) return
        val chunks = credential.chunked(LOG_CHUNK)
        chunks.forEachIndexed { i, chunk ->
            Log.d(TAG, "Aadhaar credential [${i + 1}/${chunks.size}] $chunk")
        }
    }

    private companion object {
        const val TAG = "AadhaarProvisioning"
        const val RESPONSE_PARAM = "credential_response"
        const val LOG_CHUNK = 3000
        val workScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    }
}
