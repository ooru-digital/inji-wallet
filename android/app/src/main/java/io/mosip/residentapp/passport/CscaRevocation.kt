package io.mosip.residentapp.passport

import android.content.Context
import android.util.Log
import org.bouncycastle.asn1.ASN1OctetString
import org.bouncycastle.asn1.ASN1Primitive
import org.bouncycastle.asn1.x509.CRLDistPoint
import org.bouncycastle.asn1.x509.DistributionPointName
import org.bouncycastle.asn1.x509.GeneralName
import org.bouncycastle.jce.provider.BouncyCastleProvider
import java.io.ByteArrayInputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.security.cert.CertificateFactory
import java.security.cert.X509CRL
import java.security.cert.X509Certificate
import java.util.Date

/**
 * Whether a passport's Document Signer certificate has been revoked by its country (ICAO Doc
 * 9303-12 §7.1.3, 9303-11 §5.1): the CRL from the CSCA's CRL Distribution Points (for India,
 * ICAO's PKD download servers and MEA), signed by that CSCA.
 *
 * The CRL is fetched only for the issuing country's CSCA and cached until its nextUpdate, so
 * the request says which country's list is wanted and nothing about the passport or its holder.
 */
object CscaRevocation {
  enum class Status(val js: String) {
    /** A current CRL signed by the CSCA does not list the certificate. */
    GOOD("good"),
    /** The CSCA's CRL lists the certificate. */
    REVOKED("revoked"),
    /** No current, correctly signed CRL could be had (offline, no distribution point, expired). */
    UNKNOWN("unknown"),
  }

  private const val TAG = "PassportReader"
  private const val CRL_DP_OID = "2.5.29.31"
  private const val TIMEOUT_MS = 10_000
  private const val MAX_CRL_BYTES = 5 * 1024 * 1024
  private val provider = BouncyCastleProvider()

  fun check(context: Context, csca: X509Certificate, ds: X509Certificate, now: Date = Date()): Status {
    val crl = currentCrl(context, csca, now) ?: return Status.UNKNOWN
    return if (crl.isRevoked(ds)) Status.REVOKED else Status.GOOD
  }

  private fun currentCrl(context: Context, csca: X509Certificate, now: Date): X509CRL? {
    val cache = File(File(context.cacheDir, "csca-crl").apply { mkdirs() }, "${fingerprint(csca)}.crl")
    if (cache.exists()) {
      parse(cache.readBytes(), csca, now)?.let { return it }
    }
    for (url in distributionPoints(csca)) {
      val bytes = try {
        download(url)
      } catch (e: Throwable) {
        Log.w(TAG, "CRL fetch failed: ${URL(url).host} (${e.javaClass.simpleName})")
        continue
      }
      val crl = parse(bytes, csca, now)
      if (crl != null) {
        cache.writeBytes(bytes)
        Log.i(TAG, "CRL: ${URL(url).host}, next update ${crl.nextUpdate}")
        return crl
      }
      Log.w(TAG, "CRL from ${URL(url).host} is not current or not signed by the CSCA")
    }
    return null
  }

  /** The CRL, if it is the CSCA's, correctly signed by it, and not past its nextUpdate. */
  private fun parse(bytes: ByteArray, csca: X509Certificate, now: Date): X509CRL? = try {
    val crl = CertificateFactory.getInstance("X.509", provider)
      .generateCRL(ByteArrayInputStream(bytes)) as X509CRL
    crl.verify(csca.publicKey, provider)
    val current = crl.nextUpdate?.after(now) ?: false
    if (crl.issuerX500Principal == csca.subjectX500Principal && current) crl else null
  } catch (_: Throwable) {
    null
  }

  /** The http(s) URIs of the certificate's CRL Distribution Points, HTTPS first. */
  fun distributionPoints(cert: X509Certificate): List<String> {
    val ext = cert.getExtensionValue(CRL_DP_OID) ?: return emptyList()
    return try {
      val dist = CRLDistPoint.getInstance(ASN1Primitive.fromByteArray(ASN1OctetString.getInstance(ext).octets))
      dist.distributionPoints
        .mapNotNull { it.distributionPoint }
        .filter { it.type == DistributionPointName.FULL_NAME }
        .flatMap { org.bouncycastle.asn1.x509.GeneralNames.getInstance(it.name).names.toList() }
        .filter { it.tagNo == GeneralName.uniformResourceIdentifier }
        .map { it.name.toString() }
        .filter { it.startsWith("https://") || it.startsWith("http://") }
        .sortedBy { if (it.startsWith("https://")) 0 else 1 }
    } catch (_: Throwable) {
      emptyList()
    }
  }

  private fun download(url: String): ByteArray {
    val connection = URL(url).openConnection() as HttpURLConnection
    connection.connectTimeout = TIMEOUT_MS
    connection.readTimeout = TIMEOUT_MS
    connection.instanceFollowRedirects = true
    try {
      if (connection.responseCode != 200) throw IllegalStateException("HTTP ${connection.responseCode}")
      connection.inputStream.use { input ->
        val out = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(16 * 1024)
        while (true) {
          val n = input.read(buffer)
          if (n < 0) break
          out.write(buffer, 0, n)
          if (out.size() > MAX_CRL_BYTES) throw IllegalStateException("CRL too large")
        }
        return out.toByteArray()
      }
    } finally {
      connection.disconnect()
    }
  }

  private fun fingerprint(cert: X509Certificate): String =
    MessageDigest.getInstance("SHA-256").digest(cert.encoded).joinToString("") { "%02x".format(it) }
}
