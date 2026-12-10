package io.mosip.residentapp.credman

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.util.Log
import androidx.credentials.DigitalCredential
import androidx.credentials.ExperimentalDigitalCredentialApi
import androidx.credentials.registry.provider.RegisterCreationOptionsRequest
import androidx.credentials.registry.provider.RegistryManager
import io.mosip.residentapp.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Registers CredIssuer Wallet with Android Credential Manager as a place to save digital
 * credentials, so it is listed when another app (e.g. the Aadhaar app) offers one through
 * `CredentialManager.createCredential(CreateDigitalCredentialRequest)`.
 *
 * Credential Manager keeps the registration across restarts; registering again on every launch
 * replaces it, which keeps the icon, title and matcher current after an app update. Picking the
 * wallet opens [CreateCredentialActivity].
 */
@OptIn(ExperimentalDigitalCredentialApi::class)
object CredmanIssuanceRegistrar {
    private const val TAG = "CredmanIssuance"
    private const val REGISTRATION_ID = "openid4vci"
    private const val MATCHER_ASSET = "credman/issuance_matcher.wasm"
    private const val ICON_SIZE_PX = 96

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @JvmStatic
    fun register(context: Context) {
        val appContext = context.applicationContext
        scope.launch {
            try {
                RegistryManager.create(appContext).registerCreationOptions(
                    object : RegisterCreationOptionsRequest(
                        creationOptions = buildCreationOptions(appContext),
                        matcher = appContext.assets.open(MATCHER_ASSET).use { it.readBytes() },
                        type = DigitalCredential.TYPE_DIGITAL_CREDENTIAL,
                        id = REGISTRATION_ID,
                    ) {}
                )
                Log.i(TAG, "Registered for digital credential issuance")
            } catch (e: Exception) {
                // No Credential Manager / Google Play services support on this device: the wallet
                // just isn't offered as an issuance target; nothing else depends on this.
                Log.w(TAG, "Digital credential issuance registration failed", e)
            }
        }
    }

    /**
     * Layout read by the matcher (android/credman-matcher/issuance_matcher.c):
     * `[int32 LE offset of the JSON][icon PNG][JSON]`.
     */
    private fun buildCreationOptions(context: Context): ByteArray {
        val icon = appIconPng(context)
        val json = JSONObject().put(
            "display",
            JSONObject()
                .put("title", context.getString(R.string.app_name))
                .put("subtitle", context.getString(R.string.credman_issuance_subtitle))
                .put("icon", JSONObject().put("start", Int.SIZE_BYTES).put("length", icon.size)),
        )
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

    /** The launcher icon is an adaptive icon (XML), so it is drawn into a bitmap first. */
    internal fun appIconPng(context: Context): ByteArray {
        val drawable = context.packageManager.getApplicationIcon(context.applicationInfo)
        val bitmap = Bitmap.createBitmap(ICON_SIZE_PX, ICON_SIZE_PX, Bitmap.Config.ARGB_8888)
        drawable.setBounds(0, 0, ICON_SIZE_PX, ICON_SIZE_PX)
        drawable.draw(Canvas(bitmap))
        return ByteArrayOutputStream().also {
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
        }.toByteArray()
    }
}
