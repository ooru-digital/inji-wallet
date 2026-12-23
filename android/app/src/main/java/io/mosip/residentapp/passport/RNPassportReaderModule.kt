package io.mosip.residentapp.passport

import android.content.Intent
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Base64
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import org.jmrtd.lds.icao.DG1File
import java.io.ByteArrayInputStream
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

/**
 * `CredIssuerPassportReader`: reads an ICAO 9303 passport chip over NFC (IsoDep, reader mode).
 *
 * Privacy: the MRZ access key lives only in the pending [PendingRead] and is dropped when the read
 * ends. Logs carry step names and error codes only, never MRZ, data groups or keys.
 */
class RNPassportReaderModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext), LifecycleEventListener {

  private class PendingRead(
    val documentNumber: String,
    val dateOfBirth: String,
    val dateOfExpiry: String,
    val promise: Promise,
  ) {
    /** Survives lost connections, so the next tap carries on where the last one stopped. */
    val state = PassportReadState()
    /** A connection is being read; a second tag event meanwhile is ignored. */
    val busy = java.util.concurrent.atomic.AtomicBoolean(false)
  }

  private val pending = AtomicReference<PendingRead?>(null)
  private val executor = Executors.newSingleThreadExecutor()
  private val mainHandler = Handler(Looper.getMainLooper())
  private val timeout = Runnable { finishWithError("TIMEOUT", "No passport chip was found in time") }

  init {
    reactContext.addLifecycleEventListener(this)
  }

  override fun getName() = NAME

  private fun adapter(): NfcAdapter? = NfcAdapter.getDefaultAdapter(reactContext)

  @ReactMethod
  fun isSupported(promise: Promise) = promise.resolve(adapter() != null)

  @ReactMethod
  fun isEnabled(promise: Promise) = promise.resolve(adapter()?.isEnabled == true)

  @ReactMethod
  fun openSettings() {
    val intent = Intent(Settings.ACTION_NFC_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    reactContext.startActivity(intent)
  }

  @ReactMethod
  fun read(options: ReadableMap, promise: Promise) {
    val nfc = adapter()
    if (nfc == null) {
      promise.reject("NFC_UNSUPPORTED", "This phone has no NFC")
      return
    }
    if (!nfc.isEnabled) {
      promise.reject("NFC_DISABLED", "NFC is turned off")
      return
    }
    val next = PendingRead(
      options.getString("documentNumber") ?: "",
      options.getString("dateOfBirth") ?: "",
      options.getString("dateOfExpiry") ?: "",
      promise,
    )
    pending.getAndSet(next)?.promise?.reject("CANCELLED", "Replaced by a new read")
    mainHandler.removeCallbacks(timeout)
    mainHandler.postDelayed(timeout, WAIT_FOR_TAG_MS)
    enableReaderMode()
  }

  /** Stops a read in progress, and the reader mode kept on after a finished one (see below). */
  @ReactMethod
  fun cancel() {
    finishWithError("CANCELLED", "Cancelled")
    disableReaderMode()
  }

  /** Passive authentication of data the JS side already holds (base64 per file). */
  @ReactMethod
  fun verifyPassive(files: ReadableMap, cscasBase64: com.facebook.react.bridge.ReadableArray, promise: Promise) {
    executor.execute {
      try {
        val sod = Base64.decode(files.getString("SOD"), Base64.DEFAULT)
        val groups = LinkedHashMap<Int, ByteArray>()
        for (n in listOf(1, 2, 14, 15)) {
          if (files.hasKey("DG$n") && !files.isNull("DG$n")) {
            groups[n] = Base64.decode(files.getString("DG$n"), Base64.DEFAULT)
          }
        }
        // Bouncy Castle's parser: many CSCAs (India's among them) use EC keys with explicit
        // curve parameters, which Android's default parser rejects.
        val factory = java.security.cert.CertificateFactory.getInstance(
          "X.509",
          org.bouncycastle.jce.provider.BouncyCastleProvider(),
        )
        val cscas = (0 until cscasBase64.size()).mapNotNull { i ->
          try {
            factory.generateCertificate(
              ByteArrayInputStream(Base64.decode(cscasBase64.getString(i), Base64.DEFAULT)),
            ) as java.security.cert.X509Certificate
          } catch (_: Throwable) {
            null
          }
        }
        if (cscas.size < cscasBase64.size()) Log.w(TAG, "Trusted CSCA unreadable: ${cscasBase64.size() - cscas.size}")
        val outcome = PassiveAuthentication.verify(sod, groups, cscas + BundledCscas.get(reactContext))
        // Only for a chain to a trusted CSCA: that CSCA's CRL says whether the DS was revoked.
        val revocation = if (outcome.chainCsca != null && outcome.ds != null) {
          CscaRevocation.check(reactContext, outcome.chainCsca, outcome.ds)
        } else {
          null
        }
        // Certificate metadata only (no personal data): which issuer, whether it chained and
        // whether its signer is revoked.
        Log.i(TAG, "Passive auth: country ${outcome.dsCountry}, chain ${outcome.dsChainValid}, revocation ${revocation?.js}")
        val map = Arguments.createMap()
        val perDg = Arguments.createMap()
        outcome.dgHashes.forEach { (k, v) -> perDg.putBoolean(k, v) }
        map.putMap("dgHashes", perDg)
        map.putBoolean("dgHashesValid", outcome.dgHashesValid)
        map.putBoolean("sodSignatureValid", outcome.sodSignatureValid)
        if (outcome.dsChainValid == null) map.putNull("dsChainValid") else map.putBoolean("dsChainValid", outcome.dsChainValid)
        map.putString("dsCountry", outcome.dsCountry)
        map.putString("dsNotAfter", outcome.dsNotAfter?.let { iso(it) })
        map.putBoolean("dsValidNow", outcome.dsValidNow)
        map.putString("digestAlgorithm", outcome.digestAlgorithm)
        if (revocation == null) map.putNull("dsRevocation") else map.putString("dsRevocation", revocation.js)
        map.putNull("error")
        promise.resolve(map)
      } catch (e: Throwable) {
        Log.w(TAG, "Passive authentication failed: ${e.javaClass.simpleName}")
        val map = Arguments.createMap()
        map.putMap("dgHashes", Arguments.createMap())
        map.putBoolean("dgHashesValid", false)
        map.putBoolean("sodSignatureValid", false)
        map.putNull("dsChainValid")
        map.putNull("dsCountry")
        map.putNull("dsNotAfter")
        map.putBoolean("dsValidNow", false)
        map.putString("digestAlgorithm", "")
        map.putString("error", e.javaClass.simpleName)
        promise.resolve(map)
      }
    }
  }

  /** The holder details from DG1 and the portrait from DG2, for showing on the device. */
  @ReactMethod
  fun describe(files: ReadableMap, promise: Promise) {
    executor.execute {
      try {
        val dg1 = Base64.decode(files.getString("DG1"), Base64.DEFAULT)
        val mrz = DG1File(ByteArrayInputStream(dg1)).mrzInfo
        val map = Arguments.createMap()
        map.putString("documentCode", mrz.documentCode)
        map.putString("issuingState", mrz.issuingState)
        map.putString("surname", mrz.primaryIdentifier.replace('<', ' ').trim())
        map.putString("givenNames", mrz.secondaryIdentifier.replace('<', ' ').trim().replace(Regex(" +"), " "))
        map.putString("nationality", mrz.nationality)
        map.putString("documentNumber", mrz.documentNumber)
        map.putString("dateOfBirth", mrz.dateOfBirth)
        map.putString("dateOfExpiry", mrz.dateOfExpiry)
        map.putString("sex", mrz.gender?.toString())

        val dg2 = files.getString("DG2")?.let { Base64.decode(it, Base64.DEFAULT) }
        // ICAO allows JPEG or JPEG 2000 in DG2; React Native shows only the first, so convert.
        val photo = dg2?.let { PortraitExtractor.extract(it) }?.let { (mime, bytes) ->
          if (mime == "image/jpeg") {
            mime to bytes
          } else {
            Jp2Decoder.toJpeg(bytes)?.let { "image/jpeg" to it } ?: (mime to bytes)
          }
        }
        if (photo == null) {
          map.putNull("photo")
        } else {
          val p = Arguments.createMap()
          p.putString("mimeType", photo.first)
          p.putString("base64", Base64.encodeToString(photo.second, Base64.NO_WRAP))
          map.putMap("photo", p)
        }
        promise.resolve(map)
      } catch (e: Throwable) {
        Log.w(TAG, "Describe failed: ${e.javaClass.simpleName}")
        promise.reject("UNSUPPORTED_DOCUMENT", "Could not read the passport details (${e.javaClass.simpleName})")
      }
    }
  }

  // Required by NativeEventEmitter.
  @ReactMethod
  fun addListener(eventName: String) {}

  @ReactMethod
  fun removeListeners(count: Int) {}

  private fun enableReaderMode() {
    UiThreadUtil.runOnUiThread {
      val activity = reactContext.currentActivity ?: return@runOnUiThread
      val flags = NfcAdapter.FLAG_READER_NFC_A or NfcAdapter.FLAG_READER_NFC_B or
        NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK
      // Android pings the tag every 125 ms by default; during a long secure-messaging read the
      // pings get between our APDUs and many phones drop the chip. Ping rarely instead.
      val extras = Bundle().apply { putInt(NfcAdapter.EXTRA_READER_PRESENCE_CHECK_DELAY, 5_000) }
      try {
        adapter()?.enableReaderMode(activity, { tag -> onTag(tag) }, flags, extras)
      } catch (e: Throwable) {
        Log.w(TAG, "Reader mode failed: ${e.javaClass.simpleName}")
      }
    }
  }

  private fun disableReaderMode() {
    UiThreadUtil.runOnUiThread {
      val activity = reactContext.currentActivity ?: return@runOnUiThread
      try {
        adapter()?.disableReaderMode(activity)
      } catch (_: Throwable) {
      }
    }
  }

  private fun onTag(tag: Tag) {
    val read = pending.get() ?: return
    if (!read.busy.compareAndSet(false, true)) return
    mainHandler.removeCallbacks(timeout)
    executor.execute { readConnection(read, tag) }
  }

  private fun readConnection(read: PendingRead, tag: Tag) {
    try {
      val session = PassportReadSession(read.documentNumber, read.dateOfBirth, read.dateOfExpiry) { step, dg, percent ->
        // A short buzz the first time the chip answers, so the user knows to stop moving. Not on
        // reconnects: the motor sits near the NFC antenna and shakes a link that is already weak.
        if (step == "CONNECTING" && read.state.reconnects == 0) buzz()
        emitProgress(step, dg, percent)
      }
      val result = session.read(tag, read.state)
      if (!pending.compareAndSet(read, null)) return
      // Reader mode stays on, ignoring tags, until the screen closes (cancel). Turned off now,
      // with the passport still under the phone, Android finds the chip, has no app for it and
      // shows "No supported application for this NFC tag".
      val map = Arguments.createMap()
      map.putString("accessProtocol", result.accessProtocol)
      val groups = Arguments.createMap()
      result.files.forEach { (k, v) -> groups.putString(k, Base64.encodeToString(v, Base64.NO_WRAP)) }
      map.putMap("dataGroups", groups)
      val chip = Arguments.createMap()
      chip.putString("method", result.chipAuthMethod)
      chip.putBoolean("success", result.chipAuthSuccess)
      map.putMap("chipAuthentication", chip)
      map.putString("readAt", iso(java.util.Date()))
      read.state.clear()
      read.promise.resolve(map)
    } catch (e: PassportReadException) {
      Log.w(
        TAG,
        "Read interrupted: ${e.code} at ${read.state.lastStep} (${read.state.lastError}), " +
          "files ${read.state.files.keys}, reconnect ${read.state.reconnects}, block ${read.state.blockSize}",
      )
      if (read.state.reconnects == 0) Log.w(TAG, "Link: ${read.state.linkInfo}")
      read.state.trace.forEach { Log.w(TAG, "  apdu $it") }
      when {
        // Extended-length reads were refused: go again on the same connection with short reads.
        e.code == "RESTART" && read.state.restarts < MAX_RESTARTS -> {
          read.state.restarts++
          readConnection(read, tag)
          return
        }
        // The link dropped. Keep listening and resume on the next connection, but only while
        // connections still get somewhere: many in a row that read nothing new mean the phone
        // and chip can't hold a radio link where they are, and retrying won't change that.
        (e.code == "TAG_LOST" || e.code == "RESTART") &&
          read.state.reconnects < MAX_RECONNECTS && pending.get() === read -> {
          read.state.reconnects++
          read.state.onDrop()
          val progress = read.state.progress()
          if (progress > read.state.bestProgress) {
            read.state.bestProgress = progress
            read.state.stalled = 0
          } else {
            read.state.stalled++
          }
          if (read.state.stalled >= STALL_LIMIT) {
            Log.w(TAG, "Read stopped: ${read.state.stalled} connections in a row read nothing new")
            finishWithError("WEAK_SIGNAL", "The chip keeps dropping (${read.state.lastError})")
          } else {
            emitProgress("RECONNECT", read.state.partialName, null, read.state.stalled)
            mainHandler.removeCallbacks(timeout)
            mainHandler.postDelayed(timeout, WAIT_FOR_TAG_MS)
            // When the chip goes quiet without the radio link failing, Android keeps treating it
            // as present and stops looking for tags, sometimes for 20 s or more. Turning reader
            // mode off and on switches the field off, which resets the chip, and starts a fresh
            // search, so the chip is found again within a fraction of a second.
            disableReaderMode()
            mainHandler.postDelayed({ if (pending.get() === read) enableReaderMode() }, FIELD_RESET_MS)
          }
        }
        else -> if (pending.compareAndSet(read, null)) {
          read.state.clear()
          disableReaderMode()
          read.promise.reject(if (e.code == "RESTART") "TAG_LOST" else e.code, e.message)
        }
      }
    } catch (e: Throwable) {
      Log.w(TAG, "Read failed: ${e.javaClass.simpleName}")
      if (pending.compareAndSet(read, null)) {
        read.state.clear()
        disableReaderMode()
        read.promise.reject("TAG_LOST", "Reading the chip failed (${e.javaClass.simpleName})")
      }
    } finally {
      read.busy.set(false)
    }
  }

  private fun buzz() {
    try {
      val vibrator = if (android.os.Build.VERSION.SDK_INT >= 31) {
        (reactContext.getSystemService(android.content.Context.VIBRATOR_MANAGER_SERVICE)
          as android.os.VibratorManager).defaultVibrator
      } else {
        @Suppress("DEPRECATION")
        reactContext.getSystemService(android.content.Context.VIBRATOR_SERVICE) as android.os.Vibrator
      }
      vibrator.vibrate(
        android.os.VibrationEffect.createOneShot(60, android.os.VibrationEffect.DEFAULT_AMPLITUDE),
      )
    } catch (_: Throwable) {
      // No vibrator, or not allowed: the on-screen "Chip found" still says it.
    }
  }

  private fun finishWithError(code: String, message: String) {
    mainHandler.removeCallbacks(timeout)
    val read = pending.getAndSet(null) ?: return
    read.state.clear()
    disableReaderMode()
    read.promise.reject(code, message)
  }

  private fun emitProgress(step: String, dataGroup: String?, percent: Int?, attempt: Int? = null) {
    val map: WritableMap = Arguments.createMap()
    map.putString("step", step)
    if (attempt != null) map.putInt("attempt", attempt)
    if (dataGroup != null) map.putString("dataGroup", dataGroup)
    if (percent != null) map.putInt("percent", percent)
    try {
      reactContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit(PROGRESS_EVENT, map)
    } catch (_: Throwable) {
      // The JS side is gone (screen closed); the read result is dropped with it.
    }
  }

  override fun onHostResume() {
    if (pending.get() != null) enableReaderMode()
  }

  override fun onHostPause() {}

  override fun onHostDestroy() = finishWithError("CANCELLED", "Screen closed")

  override fun invalidate() {
    finishWithError("CANCELLED", "Closed")
    executor.shutdown()
    super.invalidate()
  }

  private fun iso(date: java.util.Date): String {
    val format = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US)
    format.timeZone = TimeZone.getTimeZone("UTC")
    return format.format(date)
  }

  companion object {
    const val NAME = "CredIssuerPassportReader"
    const val PROGRESS_EVENT = "CredIssuerPassportReaderProgress"
    private const val TAG = "PassportReader"
    private const val WAIT_FOR_TAG_MS = 60_000L
    /** How many times a read may lose and find the chip again before it gives up. */
    private const val MAX_RECONNECTS = 200
    private const val MAX_RESTARTS = 2
    /** Connections in a row that read nothing new before the read stops and asks to reposition. */
    private const val STALL_LIMIT = 10
    /** How long the field stays off after a drop: enough for the chip to power down and reset. */
    private const val FIELD_RESET_MS = 150L
  }
}

/** Finds the face image inside DG2 (ISO 19794-5 or ISO 39794-5 inside CBEFF) by its signature. */
object PortraitExtractor {
  private val JPEG = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte())
  private val JP2 = byteArrayOf(0, 0, 0, 0x0C, 0x6A, 0x50, 0x20, 0x20, 0x0D, 0x0A, 0x87.toByte(), 0x0A)
  private val J2K = byteArrayOf(0xFF.toByte(), 0x4F, 0xFF.toByte(), 0x51)

  fun extract(dg2: ByteArray): Pair<String, ByteArray>? {
    indexOf(dg2, JPEG)?.let { return "image/jpeg" to dg2.copyOfRange(it, dg2.size) }
    indexOf(dg2, JP2)?.let { return "image/jp2" to dg2.copyOfRange(it, dg2.size) }
    indexOf(dg2, J2K)?.let { return "image/j2k" to dg2.copyOfRange(it, dg2.size) }
    return null
  }

  private fun indexOf(data: ByteArray, pattern: ByteArray): Int? {
    outer@ for (i in 0..data.size - pattern.size) {
      for (j in pattern.indices) if (data[i + j] != pattern[j]) continue@outer
      return i
    }
    return null
  }
}
