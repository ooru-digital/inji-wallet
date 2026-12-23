package io.mosip.residentapp.passport

import org.bouncycastle.jce.provider.BouncyCastleProvider
import org.jmrtd.lds.SODFile
import java.io.ByteArrayInputStream
import java.security.MessageDigest
import java.security.Signature
import java.security.cert.X509Certificate
import java.util.Date
import org.bouncycastle.asn1.x500.X500Name
import org.bouncycastle.asn1.x500.style.BCStyle
import org.bouncycastle.asn1.x500.style.IETFUtils

/** Outcome of ICAO 9303-12 passive authentication, minus the CSCA chain when no trust list is given. */
class PassiveAuthOutcome(
  val dgHashes: Map<String, Boolean>,
  val dgHashesValid: Boolean,
  val sodSignatureValid: Boolean,
  /** null when there is no CSCA to check against. */
  val dsChainValid: Boolean?,
  val dsCountry: String?,
  val dsNotBefore: Date?,
  val dsNotAfter: Date?,
  val dsValidNow: Boolean,
  val digestAlgorithm: String,
  val signatureAlgorithm: String,
  /** The Document Signer certificate from the SOD, and the trusted CSCA it chained to. */
  val ds: X509Certificate? = null,
  val chainCsca: X509Certificate? = null,
)

object PassiveAuthentication {
  private val provider = BouncyCastleProvider()

  /**
   * Checks each data group's hash against the SOD and the SOD's signature against its embedded
   * Document Signer certificate. When [cscas] holds the DS certificate's issuer, also checks the
   * DS certificate was signed by it; otherwise dsChainValid is null (no trust anchor yet).
   */
  fun verify(
    sodBytes: ByteArray,
    dataGroups: Map<Int, ByteArray>,
    cscas: List<X509Certificate>,
  ): PassiveAuthOutcome {
    val sod = SODFile(ByteArrayInputStream(sodBytes))
    val digestAlgorithm = sod.digestAlgorithm
    val expected = sod.dataGroupHashes

    val dgHashes = LinkedHashMap<String, Boolean>()
    for ((number, bytes) in dataGroups) {
      val want = expected[number]
      val got = MessageDigest.getInstance(digestAlgorithm, provider).digest(bytes)
      dgHashes["DG$number"] = want != null && MessageDigest.isEqual(want, got)
    }

    val ds = sod.docSigningCertificate
    val signatureValid = try {
      ds != null && verifySodSignature(sod, ds)
    } catch (e: Throwable) {
      false
    }

    val now = Date()
    val dsValidNow = ds != null && !now.before(ds.notBefore) && !now.after(ds.notAfter)
    // Only CSCAs named as the DS certificate's issuer can vouch for it. None of those in the list
    // means the wallet has no trust anchor for this country yet: unknown (null), not untrusted.
    val issuers = if (ds == null) emptyList() else cscas.filter { it.subjectX500Principal == ds.issuerX500Principal }
    var chainCsca: X509Certificate? = null
    val chainValid = if (ds == null || issuers.isEmpty()) {
      null
    } else {
      issuers.any { csca ->
        try {
          ds.verify(csca.publicKey, provider)
          // The DS certificate must have been issued while the CSCA was valid.
          (!ds.notBefore.before(csca.notBefore) && !ds.notBefore.after(csca.notAfter))
            .also { if (it) chainCsca = csca }
        } catch (_: Throwable) {
          false
        }
      }
    }

    return PassiveAuthOutcome(
      dgHashes = dgHashes,
      dgHashesValid = dgHashes.isNotEmpty() && dgHashes.values.all { it },
      sodSignatureValid = signatureValid,
      dsChainValid = chainValid,
      dsCountry = ds?.let { countryOf(it) },
      dsNotBefore = ds?.notBefore,
      dsNotAfter = ds?.notAfter,
      dsValidNow = dsValidNow,
      digestAlgorithm = digestAlgorithm,
      signatureAlgorithm = sod.digestEncryptionAlgorithm ?: "",
      ds = ds,
      chainCsca = chainCsca,
    )
  }

  /**
   * The SOD's CMS signature (RFC 5652 5.4/5.6): JMRTD's eContent is the DER signed attributes after
   * it has checked their messageDigest against the LDS security object, so this only needs the
   * signature itself. Done with JCA + the bundled Bouncy Castle provider rather than bcpkix's CMS
   * classes: the app ships an old bcpkix (1.68) next to a newer bcprov, and mixing them can fail
   * at run time.
   */
  private fun verifySodSignature(sod: SODFile, ds: X509Certificate): Boolean {
    val signedBytes = sod.eContent
    val digest = (sod.signerInfoDigestAlgorithm ?: sod.digestAlgorithm).replace("-", "")
    val declared = sod.digestEncryptionAlgorithm ?: ""
    val upper = declared.uppercase()
    val algorithm = when {
      upper.contains("PSS") -> "${digest}withRSA/PSS"
      upper.contains("WITH") -> declared
      upper == "RSA" -> "${digest}withRSA"
      upper.contains("EC") -> "${digest}withECDSA"
      ds.publicKey.algorithm.equals("RSA", true) -> "${digest}withRSA"
      else -> "${digest}withECDSA"
    }
    val signature = Signature.getInstance(algorithm, provider)
    if (algorithm.contains("PSS")) {
      sod.digestEncryptionAlgorithmParams?.let { signature.setParameter(it) }
    }
    signature.initVerify(ds.publicKey)
    signature.update(signedBytes)
    return signature.verify(sod.encryptedDigest)
  }

  private fun countryOf(cert: X509Certificate): String? = try {
    X500Name.getInstance(cert.issuerX500Principal.encoded).getRDNs(BCStyle.C).firstOrNull()
      ?.let { IETFUtils.valueToString(it.first.value) }
  } catch (_: Throwable) {
    null
  }
}
