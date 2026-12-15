package io.mosip.residentapp.passport

import android.content.Context
import android.util.Base64
import android.util.Log
import org.bouncycastle.jce.provider.BouncyCastleProvider
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.security.MessageDigest
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate

/**
 * The CSCA certificates shipped with the app (assets/dtc/cscas.json), taken from master lists
 * whose CMS signature was checked when the file was built; each entry records its source and
 * SHA-256, which is checked again here. Loaded once.
 */
object BundledCscas {
  private const val TAG = "PassportReader"
  private const val ASSET = "dtc/cscas.json"

  @Volatile private var cached: List<X509Certificate>? = null

  fun get(context: Context): List<X509Certificate> = cached ?: synchronized(this) {
    cached ?: load(context).also { cached = it }
  }

  private fun load(context: Context): List<X509Certificate> = try {
    val json = JSONObject(context.assets.open(ASSET).bufferedReader().use { it.readText() })
    val factory = CertificateFactory.getInstance("X.509", BouncyCastleProvider())
    val entries = json.getJSONArray("cscas")
    val certs = ArrayList<X509Certificate>(entries.length())
    var rejected = 0
    for (i in 0 until entries.length()) {
      val entry = entries.getJSONObject(i)
      val der = Base64.decode(entry.getString("der"), Base64.DEFAULT)
      val sha = MessageDigest.getInstance("SHA-256").digest(der).joinToString("") { "%02x".format(it) }
      if (sha != entry.getString("sha256")) {
        rejected++
        continue
      }
      try {
        certs += factory.generateCertificate(ByteArrayInputStream(der)) as X509Certificate
      } catch (_: Throwable) {
        rejected++
      }
    }
    Log.i(TAG, "Trusted CSCAs: ${certs.size} loaded, $rejected rejected")
    certs
  } catch (e: Throwable) {
    Log.w(TAG, "Trusted CSCA bundle unreadable: ${e.javaClass.simpleName}")
    emptyList()
  }
}
