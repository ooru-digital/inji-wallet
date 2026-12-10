package io.mosip.residentapp.credman

import android.content.Intent
import android.os.Bundle
import android.util.Log
import androidx.credentials.DigitalCredential
import androidx.credentials.ExperimentalDigitalCredentialApi
import androidx.credentials.GetCredentialResponse
import androidx.credentials.GetDigitalCredentialOption
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialUnknownException
import androidx.credentials.provider.CallingAppInfo
import androidx.credentials.provider.PendingIntentHandler
import androidx.credentials.provider.ProviderGetCredentialRequest
import androidx.credentials.registry.provider.selectedEntryId
import androidx.fragment.app.FragmentActivity
import io.mosip.residentapp.mdoc.MdocMultipazBootstrap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.multipaz.digitalcredentials.getAppOrigin
import org.multipaz.digitalcredentials.lookupForCredmanId
import org.multipaz.document.Document
import org.multipaz.presentment.CredentialPresentmentData
import org.multipaz.presentment.CredentialPresentmentSelection
import org.multipaz.presentment.PresentmentCanceledException
import org.multipaz.presentment.SimplePresentmentSource
import org.multipaz.presentment.digitalCredentialsPresentment
import org.multipaz.request.Requester
import org.multipaz.trustmanagement.TrustMetadata

/**
 * Opened by Credential Manager when the user picks a CredIssuer Wallet card in the system sheet
 * for a verifier's request (W3C Digital Credentials API from a browser, or
 * `CredentialManager.getCredential` from an app). Works for any verifier and any card mirrored by
 * [CredmanWalletStore]: the request's DCQL / ISO DeviceRequest decides what is disclosed.
 *
 * The system sheet already showed the verifier and the requested claims and the user picked the
 * card, so that selection is the consent. Signing with the keystore key then asks for the user's
 * biometric / device credential, which is the user-authentication step.
 */
@OptIn(ExperimentalDigitalCredentialApi::class)
class GetCredentialActivity : FragmentActivity() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null) {
            return
        }
        MdocMultipazBootstrap.initFrom(applicationContext)
        CredmanWalletStore.setPromptActivity(this)
        val request = PendingIntentHandler.retrieveProviderGetCredentialRequest(intent)
        if (request == null) {
            Log.e(TAG, "Opened without a get-credential request")
            finishWith(GetCredentialUnknownException("No request"))
            return
        }
        val entryId = request.selectedEntryId
        if (CredmanInlineIssuance.isEntry(entryId)) {
            startDownload(entryId!!)
            return
        }
        scope.launch {
            try {
                val response = withContext(Dispatchers.IO) { present(request) }
                val result = Intent()
                PendingIntentHandler.setGetCredentialResponse(
                    result,
                    GetCredentialResponse(DigitalCredential(response)),
                )
                setResult(RESULT_OK, result)
                finish()
            } catch (e: CancellationException) {
                throw e
            } catch (e: PresentmentCanceledException) {
                finishWith(GetCredentialCancellationException(e.message))
            } catch (e: Exception) {
                Log.w(TAG, "Presentment failed: ${e.javaClass.simpleName}: ${e.message}")
                finishWith(
                    if (e.message?.contains("cancel", ignoreCase = true) == true) {
                        GetCredentialCancellationException(e.message)
                    } else {
                        GetCredentialUnknownException(e.message)
                    },
                )
            }
        }
    }

    override fun onDestroy() {
        CredmanWalletStore.setPromptActivity(null)
        scope.cancel()
        super.onDestroy()
    }

    private suspend fun present(request: ProviderGetCredentialRequest): String {
        val callingApp = request.callingAppInfo
        val origin = originOf(callingApp)
        val option = request.credentialOptions.filterIsInstance<GetDigitalCredentialOption>().firstOrNull()
            ?: error("Request has no digital credential option")
        val requestJson = Json.parseToJsonElement(option.requestJson).jsonObject
        val selection = setSelectionOf(request) ?: entrySelectionOf(request)
        Log.i(
            TAG,
            "Request from package=${callingApp.packageName} origin=$origin " +
                "protocol=${selection.protocol} documents=${selection.documentIds.size}",
        )

        val store = CredmanWalletStore.documentStore(this) ?: error("Wallet isn't set up")
        val documents = selection.documentIds.map {
            store.lookupForCredmanId(it) ?: error("No registered card for entry $it")
        }
        val protocolRequest = requestJson["requests"]!!.jsonArray
            .map { it.jsonObject }
            .first { it["protocol"]?.jsonPrimitive?.content == selection.protocol }
        val source = SimplePresentmentSource(
            documentStore = store,
            documentTypeRepository = CredmanWalletStore.documentTypeRepository(store),
            showConsentPromptFn = ::consentFromSystemSheet,
            preferSignatureToKeyAgreement = true,
            domainsMdocSignature = listOf(CredmanWalletStore.DOMAIN_MDOC),
            domainsKeyBoundSdJwt = listOf(CredmanWalletStore.DOMAIN_SDJWT),
        )
        val response = digitalCredentialsPresentment(
            protocol = selection.protocol,
            data = protocolRequest["data"]!!.jsonObject,
            appId = callingApp.packageName,
            origin = origin,
            preselectedDocuments = documents,
            source = source,
        )
        Log.i(TAG, "Response ready for $origin")
        return Json.encodeToString(JsonObject.serializer(), response)
    }

    /**
     * Browsers on Google's privileged list vouch for the web origin; any other caller is an app,
     * identified by its signing certificate.
     */
    private suspend fun originOf(callingApp: CallingAppInfo): String {
        val privilegedBrowsers = assets.open(PRIVILEGED_BROWSERS_ASSET).use {
            it.readBytes().decodeToString()
        }
        return callingApp.getOrigin(privilegedBrowsers)
            ?: getAppOrigin(callingApp.signingInfoCompat.signingCertificateHistory[0].toByteArray())
    }

    private class Selection(val protocol: String, val documentIds: List<String>)

    /** A multi-credential selection (credential sets); entry ids are "<…> <protocol> <documentId>". */
    private fun setSelectionOf(request: ProviderGetCredentialRequest): Selection? {
        val extras = request.sourceBundle ?: return null
        val setId = extras.getString("$REGISTRY_EXTRA.CREDENTIAL_SET_ID") ?: return null
        val count = extras.getInt("$REGISTRY_EXTRA.CREDENTIAL_SET_ELEMENT_LENGTH", 0)
        val ids = (0 until count).map { n ->
            val credentialId = extras.getString("$REGISTRY_EXTRA.CREDENTIAL_SET_ELEMENT_ID_$n")
                ?: return null
            credentialId.split(" ").also { require(it.size == 3) { "Unexpected entry id" } }[2]
        }
        val setParts = setId.split(" ")
        require(setParts.size == 2) { "Unexpected set id" }
        return Selection(protocol = setParts[1], documentIds = ids)
    }

    private fun entrySelectionOf(request: ProviderGetCredentialRequest): Selection {
        val entryId = request.selectedEntryId ?: error("No selected entry")
        val parts = entryId.split(" ")
        require(parts.size == 3) { "Unexpected entry id" }
        return Selection(protocol = parts[1], documentIds = listOf(parts[2]))
    }

    /**
     * "Add <card>" was picked: open the wallet's download for that issuer and card. The verifier's
     * request ends here (as cancelled); once the card is in the wallet, asking again lists it.
     */
    private fun startDownload(entryId: String) {
        val intent = CredmanInlineIssuance.downloadIntent(this, entryId)
        if (intent == null) {
            Log.w(TAG, "Unreadable add-card entry")
            finishWith(GetCredentialUnknownException("Unknown entry"))
            return
        }
        Log.i(TAG, "Add-card entry picked; opening the wallet's download")
        startActivity(intent)
        finishWith(GetCredentialCancellationException("Opened the wallet to add the card"))
    }

    private fun finishWith(exception: GetCredentialException) {
        val result = Intent()
        PendingIntentHandler.setGetCredentialException(result, exception)
        setResult(RESULT_OK, result)
        finish()
    }

    private companion object {
        const val TAG = "CredmanPresentation"
        const val PRIVILEGED_BROWSERS_ASSET = "credman/privileged_browsers.json"
        const val REGISTRY_EXTRA = "androidx.credentials.registry.provider.extra"

        @Suppress("UNUSED_PARAMETER")
        suspend fun consentFromSystemSheet(
            requester: Requester,
            trustMetadata: TrustMetadata?,
            credentialPresentmentData: CredentialPresentmentData,
            preselectedDocuments: List<Document>,
            onDocumentsInFocus: (documents: List<Document>) -> Unit,
        ): CredentialPresentmentSelection {
            val selection = credentialPresentmentData.select(preselectedDocuments)
            onDocumentsInFocus(selection.matches.map { it.credential.document })
            return selection
        }
    }
}
