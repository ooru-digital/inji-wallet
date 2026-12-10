package io.mosip.residentapp.credman

import android.util.Log
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * JS → native bridge that keeps [CredmanWalletStore] in step with the wallet's cards, so Android
 * Credential Manager can offer them to verifiers.
 */
class CredmanPresentationModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun getName() = "CredmanPresentation"

    /** Each item: `{id, format, credential, title?, subtitle?}`. */
    @ReactMethod
    fun syncCredentials(cards: ReadableArray, promise: Promise) {
        val parsed = (0 until cards.size()).mapNotNull { i ->
            val card = cards.getMap(i) ?: return@mapNotNull null
            fun str(key: String) = if (card.hasKey(key) && !card.isNull(key)) card.getString(key) else null
            val id = str("id")
            val format = str("format")
            val credential = str("credential")
            if (id == null || format == null || credential.isNullOrEmpty()) {
                return@mapNotNull null
            }
            CredmanWalletStore.WalletCard(
                id = id,
                format = format,
                credential = credential,
                title = str("title"),
                subtitle = str("subtitle"),
            )
        }
        scope.launch {
            try {
                CredmanWalletStore.sync(reactContext, parsed)
                promise.resolve(null)
            } catch (e: Exception) {
                Log.w(TAG, "Sync failed", e)
                promise.reject("CREDMAN_SYNC_FAILED", e.message, e)
            }
        }
    }

    /**
     * The credential configurations the wallet's issuers offer, for "Add <card>" entries. Each
     * item: `{issuerId, configurationId, format, type, name, issuerName?}`.
     */
    @ReactMethod
    fun setObtainableCredentials(items: ReadableArray, promise: Promise) {
        val parsed = (0 until items.size()).mapNotNull { i ->
            val item = items.getMap(i) ?: return@mapNotNull null
            fun str(key: String) = if (item.hasKey(key) && !item.isNull(key)) item.getString(key) else null
            CredmanInlineIssuance.Obtainable(
                issuerId = str("issuerId") ?: return@mapNotNull null,
                configurationId = str("configurationId") ?: return@mapNotNull null,
                format = str("format") ?: return@mapNotNull null,
                type = str("type") ?: return@mapNotNull null,
                name = str("name") ?: "",
                issuerName = str("issuerName"),
            )
        }
        scope.launch {
            try {
                CredmanInlineIssuance.setObtainable(reactContext, parsed)
                promise.resolve(null)
            } catch (e: Exception) {
                Log.w(TAG, "Setting obtainable credentials failed", e)
                promise.reject("CREDMAN_OBTAINABLE_FAILED", e.message, e)
            }
        }
    }

    @ReactMethod
    fun clear(promise: Promise) {
        scope.launch {
            try {
                CredmanWalletStore.clear(reactContext)
                promise.resolve(null)
            } catch (e: Exception) {
                promise.reject("CREDMAN_CLEAR_FAILED", e.message, e)
            }
        }
    }

    private companion object {
        const val TAG = "CredmanPresentation"
    }
}
