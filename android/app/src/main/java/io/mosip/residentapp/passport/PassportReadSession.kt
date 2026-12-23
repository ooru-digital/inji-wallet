package io.mosip.residentapp.passport

import android.nfc.Tag
import android.nfc.TagLostException
import android.nfc.tech.IsoDep
import net.sf.scuba.smartcards.CardService
import net.sf.scuba.smartcards.CardServiceException
import org.bouncycastle.crypto.digests.SHA1Digest
import org.bouncycastle.crypto.digests.SHA224Digest
import org.bouncycastle.crypto.digests.SHA256Digest
import org.bouncycastle.crypto.digests.SHA384Digest
import org.bouncycastle.crypto.digests.SHA512Digest
import org.bouncycastle.crypto.engines.RSAEngine
import org.bouncycastle.crypto.params.RSAKeyParameters
import org.bouncycastle.crypto.signers.ISO9796d2Signer
import org.jmrtd.AccessDeniedException
import org.jmrtd.BACKey
import org.jmrtd.PassportService
import org.jmrtd.lds.ActiveAuthenticationInfo
import org.jmrtd.lds.CardAccessFile
import org.jmrtd.lds.ChipAuthenticationInfo
import org.jmrtd.lds.ChipAuthenticationPublicKeyInfo
import org.jmrtd.lds.PACEInfo
import org.jmrtd.lds.SODFile
import org.jmrtd.lds.SecurityInfo
import org.jmrtd.lds.icao.DG14File
import org.jmrtd.lds.icao.DG15File
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.math.BigInteger
import java.security.PublicKey
import java.security.SecureRandom
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.interfaces.RSAPublicKey
import org.bouncycastle.asn1.ASN1EncodableVector
import org.bouncycastle.asn1.ASN1Integer
import org.bouncycastle.asn1.DERSequence

/** What the chip read produced. Raw bytes of each file as stored on the chip. */
class PassportReadResult(
  val accessProtocol: String,
  val files: Map<String, ByteArray>,
  val chipAuthMethod: String,
  val chipAuthSuccess: Boolean,
)

/** A read failure with one of the codes the JS side maps to user-facing copy. */
class PassportReadException(val code: String, message: String, cause: Throwable? = null) :
  Exception(message, cause)

/**
 * What a read has collected so far. It outlives one connection: when the phone loses the chip,
 * the next connection unlocks the chip again and carries on from here (even mid-file) instead of
 * starting over. Holds chip data, so it lives only as long as the pending read.
 */
class PassportReadState {
  val files = LinkedHashMap<String, ByteArray>()
  /** The file being read when the connection dropped, and the bytes already read of it. */
  var partialName: String? = null
  val partial = ByteArrayOutputStream()
  var listed: Set<Int>? = null
  var paceFailed = false
  var usedPace = false
  /** Set once the chip accepted the MRZ: a later access failure is then the connection, not the details. */
  var accessOk = false
  var chipAuth: Pair<String, Boolean>? = null
  /** The chip or phone refused extended-length reads once: use short reads from then on. */
  var extendedFailed = false
  /** The chip refused BAC on a reconnect (PACE-only chip): always use PACE. */
  var bacRefused = false
  var reconnects = 0
  var restarts = 0
  /** Reconnects in a row that read nothing new; a high count means the radio link is too weak. */
  var stalled = 0
  /** The most chip data any connection got to, to tell a stuck read from a slow one. */
  var bestProgress = 0L
  /** The step or file the last connection was on, for diagnostics (a name, never data). */
  var lastStep = ""
  /** The root error type of the last drop, for diagnostics. */
  var lastError = ""
  /**
   * The last chip commands of the current connection, for diagnostics: command type, lengths,
   * status word and timing only. Never command or response data.
   */
  val trace = ArrayDeque<String>()
  /** The phone's NFC limits and the chip's type, once, for diagnostics. */
  var linkInfo = ""

  /**
   * Bytes asked for per READ BINARY. Some chips lose the link while sending a long answer at the
   * edge of the field, every time at the same spot; [onDrop] then asks for smaller pieces.
   */
  var blockSize = BLOCK_SIZES.first()
    private set
  private var lastDrop: Pair<String, Int>? = null

  /** Called when a connection drops: two drops at the same spot of a file mean smaller reads. */
  fun onDrop() {
    val here = partialName?.let { it to partial.size() }
    if (here != null && here == lastDrop) {
      blockSize = BLOCK_SIZES.firstOrNull { it < blockSize } ?: blockSize
      lastDrop = null
    } else {
      lastDrop = here
    }
  }

  /** How far the read has got: bytes of finished and half-read files, plus one once unlocked. */
  fun progress(): Long = files.values.sumOf { it.size.toLong() } + partial.size() + if (accessOk) 1 else 0

  fun clear() {
    files.clear()
    partial.reset()
    partialName = null
    stalled = 0
    bestProgress = 0
    blockSize = BLOCK_SIZES.first()
    lastDrop = null
  }

  companion object {
    /** 223 is the largest short-length read with secure messaging; the rest halve it. */
    val BLOCK_SIZES = listOf(223, 112, 64, 32)
  }
}

/**
 * One connection to an eMRTD chip (ICAO Doc 9303 parts 10 and 11): PACE, else BAC; then EF.COM,
 * EF.SOD, DG1, DG14 and DG15 when the SOD lists them; chip authentication (DG14) or active
 * authentication (DG15); and DG2 last, since the photo is the longest read.
 *
 * DG3 and DG4 (fingerprints, iris) are never requested and EAC terminal authentication is not
 * implemented. Nothing here logs file contents, the MRZ or keys: only step names reach [onProgress].
 */
class PassportReadSession(
  private val documentNumber: String,
  private val dateOfBirth: String,
  private val dateOfExpiry: String,
  private val onProgress: (step: String, dataGroup: String?, percent: Int?) -> Unit,
) {

  fun read(tag: Tag, state: PassportReadState): PassportReadResult {
    val isoDep = IsoDep.get(tag)
      ?: throw PassportReadException("UNSUPPORTED_DOCUMENT", "Not an ISO-DEP chip")
    isoDep.timeout = CRYPTO_TIMEOUT_MS
    // Extended-length APDUs are not used: with them on, JMRTD sends every secure-messaging command
    // with an extended Le, and chips that don't support it (seen on an Indian e-passport) go
    // silent, which Android reports as a lost tag. Short reads are slower but work on every chip.
    val extended = false

    onProgress("CONNECTING", null, null)
    val cardService = CardService.getInstance(isoDep)
    var service: PassportService? = null
    state.trace.clear()
    var lastAt = System.nanoTime()
    cardService.addAPDUListener { event ->
      val now = System.nanoTime()
      val c = event.commandAPDU
      val r = event.responseAPDU
      val line = "#${event.sequenceNumber} ${event.type} cla=%02X ins=%02X p=%04X nc=%d ne=%d -> %s +%dms".format(
        c.cla, c.ins, (c.p1 shl 8) or c.p2, c.nc, c.ne,
        if (r == null) "NO RESPONSE" else "%dB sw=%04X".format(r.data.size, r.sw),
        (now - lastAt) / 1_000_000,
      )
      lastAt = now
      state.trace.addLast(line)
      while (state.trace.size > TRACE_SIZE) state.trace.removeFirst()
    }
    try {
      cardService.open()
      if (state.linkInfo.isEmpty()) {
        state.linkInfo = "maxTransceive=${isoDep.maxTransceiveLength} extended=${isoDep.isExtendedLengthApduSupported} " +
          "hist=${isoDep.historicalBytes?.size ?: -1} hiLayer=${isoDep.hiLayerResponse?.size ?: -1} techs=${tag.techList.joinToString { it.substringAfterLast('.') }}"
      }
      service = PassportService(
        cardService,
        if (extended) PassportService.EXTENDED_MAX_TRANSCEIVE_LENGTH else PassportService.NORMAL_MAX_TRANSCEIVE_LENGTH,
        PassportService.DEFAULT_MAX_BLOCKSIZE,
        false,
        false,
      )
      service.open()

      state.lastStep = "ACCESS_CONTROL"
      onProgress("ACCESS_CONTROL", null, null)
      val accessKey = BACKey(documentNumber, dateOfBirth, dateOfExpiry)
      // After a lost connection, unlock with BAC when the chip has taken PACE before: BAC is a few
      // short commands with light crypto, PACE several with elliptic-curve work, which is where a
      // weakly powered chip drops out. If the chip refuses BAC, go back to PACE.
      val preferBac = state.accessOk && state.usedPace && !state.bacRefused
      val usedPace = !preferBac && !state.paceFailed && tryPace(service, accessKey)
      if (!usedPace && !preferBac && !state.accessOk) state.paceFailed = true
      service.sendSelectApplet(usedPace)
      if (!usedPace) {
        try {
          service.doBAC(accessKey)
        } catch (e: Throwable) {
          if (preferBac && !isTagLost(e)) {
            state.bacRefused = true
            throw PassportReadException("TAG_LOST", "BAC refused; using PACE next", e)
          }
          throw accessFailure(e, service, state)
        }
      }
      state.accessOk = true
      state.usedPace = state.usedPace || usedPace
      // A file read answers in about 50 ms; one that hasn't answered in a couple of seconds has
      // lost the chip, so give up on it quickly and reconnect rather than wait the full 10 s.
      isoDep.timeout = READ_TIMEOUT_MS

      readOnce(service, state, PassportService.EF_COM, "COM", extended)
      val sodBytes = readOnce(service, state, PassportService.EF_SOD, "SOD", extended)
      val listed = state.listed ?: SODFile(ByteArrayInputStream(sodBytes)).dataGroupHashes.keys.also {
        state.listed = it
      }
      if (!listed.contains(1) || !listed.contains(2)) {
        throw PassportReadException("UNSUPPORTED_DOCUMENT", "SOD lists no DG1 or DG2")
      }
      readOnce(service, state, PassportService.EF_DG1, "DG1", extended)
      if (listed.contains(14)) readOnce(service, state, PassportService.EF_DG14, "DG14", extended)
      if (listed.contains(15)) readOnce(service, state, PassportService.EF_DG15, "DG15", extended)

      if (state.chipAuth == null) {
        state.lastStep = "CHIP_AUTH"
        onProgress("CHIP_AUTH", null, null)
        // A chip-authentication failure must not lose a good read: report it as failed instead.
        // Chip authentication is public-key crypto on the chip, which can take seconds.
        isoDep.timeout = CRYPTO_TIMEOUT_MS
        state.chipAuth = try {
          authenticateChip(service, state.files["DG14"], state.files["DG15"])
        } catch (e: Throwable) {
          (if (state.files.containsKey("DG14")) "CA" else if (state.files.containsKey("DG15")) "AA" else "NONE") to false
        } finally {
          runCatching { isoDep.timeout = READ_TIMEOUT_MS }
        }
      }

      readOnce(service, state, PassportService.EF_DG2, "DG2", extended)

      onProgress("DONE", null, 100)
      val (method, success) = state.chipAuth ?: ("NONE" to false)
      return PassportReadResult(if (state.usedPace) "PACE" else "BAC", LinkedHashMap(state.files), method, success)
    } catch (e: PassportReadException) {
      state.lastError = rootType(e)
      throw e
    } catch (e: Throwable) {
      state.lastError = rootType(e)
      throw mapException(e, service, accessStep = false)
    } finally {
      try {
        cardService.close()
      } catch (_: Throwable) {
      }
    }
  }

  /** PACE with the MRZ key when EF.CardAccess offers it. False means "use BAC". */
  private fun tryPace(service: PassportService, accessKey: BACKey): Boolean {
    return try {
      val cardAccess = CardAccessFile(service.getInputStream(PassportService.EF_CARD_ACCESS))
      val paceInfo = cardAccess.securityInfos.filterIsInstance<PACEInfo>().firstOrNull()
        ?: return false
      service.doPACE(
        accessKey,
        paceInfo.objectIdentifier,
        PACEInfo.toParameterSpec(paceInfo.parameterId),
        null,
      )
      true
    } catch (e: Throwable) {
      // The chip left the field mid-PACE: that says nothing about PACE support, so reconnect.
      if (isTagLost(e)) throw PassportReadException("TAG_LOST", "Connection lost during PACE", e)
      // No EF.CardAccess, or PACE failed: ICAO 9303-11 says fall back to BAC.
      false
    }
  }

  /**
   * BAC failed. Only the chip's own refusal (wrong MRZ) is ACCESS_DENIED, and only if this MRZ has
   * never worked; anything else is the connection.
   */
  private fun accessFailure(e: Throwable, service: PassportService, state: PassportReadState): PassportReadException {
    if (isTagLost(e)) return PassportReadException("TAG_LOST", "Connection to the chip was lost", e)
    val refused = e is AccessDeniedException ||
      (e is CardServiceException && e.sw in setOf(0x6300, 0x6982, 0x6988))
    if (refused && !state.accessOk) return PassportReadException("ACCESS_DENIED", "Access denied", e)
    return PassportReadException("TAG_LOST", "Access control interrupted (${e.javaClass.simpleName})", e)
  }

  private fun rootType(e: Throwable): String {
    var cause: Throwable = e
    while (cause.cause != null && cause.cause !== cause) cause = cause.cause!!
    val sw = (e as? CardServiceException)?.sw ?: (cause as? CardServiceException)?.sw
    return cause.javaClass.simpleName + if (sw != null && sw > 0) " sw=%04X".format(sw) else ""
  }

  private fun isTagLost(e: Throwable): Boolean {
    var cause: Throwable? = e
    while (cause != null) {
      if (cause is TagLostException) return true
      if (cause.message?.contains("Tag was lost", ignoreCase = true) == true) return true
      cause = cause.cause
    }
    return false
  }

  /** Reads a file unless an earlier connection already did, resuming a half-read file. */
  private fun readOnce(
    service: PassportService,
    state: PassportReadState,
    fid: Short,
    name: String,
    extended: Boolean,
  ): ByteArray {
    state.files[name]?.let { return it }
    if (state.partialName != name) {
      state.partial.reset()
      state.partialName = name
    }
    state.lastStep = name
    onProgress("READING", name, 0)
    // Shorter answers after repeated drops at the same spot: each is over sooner, so a chip on the
    // edge of the field is less likely to brown out mid-answer. Slower, but it gets there.
    val blockSize = if (extended) EXTENDED_BLOCK_SIZE else state.blockSize
    val input = service.getInputStream(fid, blockSize)
    val length = input.length
    val already = state.partial.size()
    if (already > 0) input.skip(already.toLong())
    val buffer = ByteArray(blockSize)
    var lastPercent = -1
    while (true) {
      val n = input.read(buffer)
      if (n < 0) break
      state.partial.write(buffer, 0, n)
      if (length > 0) {
        val percent = (state.partial.size() * 100L / length).toInt()
        if (percent >= lastPercent + 10) {
          lastPercent = percent
          onProgress("READING", name, percent)
        }
      }
    }
    val bytes = state.partial.toByteArray()
    state.files[name] = bytes
    state.partial.reset()
    state.partialName = null
    onProgress("READING", name, 100)
    return bytes
  }

  companion object {
    /** Bytes per READ BINARY with extended length; small enough for any chip that claims it. */
    private const val EXTENDED_BLOCK_SIZE = 1024
    private const val TRACE_SIZE = 8
    /** For PACE, BAC and chip authentication, which run crypto on the chip. */
    private const val CRYPTO_TIMEOUT_MS = 10_000
    /** For file reads, which answer in tens of milliseconds while the link holds. */
    private const val READ_TIMEOUT_MS = 2_500
  }

  /** Chip authentication with DG14 if present, else active authentication with DG15. */
  private fun authenticateChip(
    service: PassportService,
    dg14: ByteArray?,
    dg15: ByteArray?,
  ): Pair<String, Boolean> {
    if (dg14 != null) {
      val infos = DG14File(ByteArrayInputStream(dg14)).securityInfos
      val keyInfos = infos.filterIsInstance<ChipAuthenticationPublicKeyInfo>()
      if (keyInfos.isNotEmpty()) {
        return "CA" to runChipAuthentication(service, infos, keyInfos)
      }
    }
    if (dg15 != null) {
      val aaInfo = dg14?.let {
        DG14File(ByteArrayInputStream(it)).securityInfos
          .filterIsInstance<ActiveAuthenticationInfo>().firstOrNull()
      }
      return "AA" to runActiveAuthentication(service, dg15, aaInfo)
    }
    return "NONE" to false
  }

  private fun runChipAuthentication(
    service: PassportService,
    infos: Collection<SecurityInfo>,
    keyInfos: List<ChipAuthenticationPublicKeyInfo>,
  ): Boolean {
    val caInfos = infos.filterIsInstance<ChipAuthenticationInfo>()
    for (keyInfo in keyInfos) {
      try {
        val caInfo = caInfos.firstOrNull { it.keyId == keyInfo.keyId } ?: caInfos.firstOrNull()
        val oid = caInfo?.objectIdentifier ?: if (keyInfo.subjectPublicKey is ECPublicKey) {
          SecurityInfo.ID_CA_ECDH_3DES_CBC_CBC
        } else {
          SecurityInfo.ID_CA_DH_3DES_CBC_CBC
        }
        service.doEACCA(keyInfo.keyId, oid, keyInfo.objectIdentifier, keyInfo.subjectPublicKey)
        // The chip proves it holds the DG14 private key by answering under the new session keys.
        service.getInputStream(PassportService.EF_COM).use { it.read() }
        return true
      } catch (e: Throwable) {
        // Try the next key; report failure if none works.
      }
    }
    return false
  }

  private fun runActiveAuthentication(
    service: PassportService,
    dg15: ByteArray,
    aaInfo: ActiveAuthenticationInfo?,
  ): Boolean {
    return try {
      val publicKey = DG15File(ByteArrayInputStream(dg15)).publicKey
      val challenge = ByteArray(8).also { SecureRandom().nextBytes(it) }
      val sigAlg = aaInfo?.signatureAlgorithmOID?.let {
        ActiveAuthenticationInfo.lookupMnemonicByOID(it)
      } ?: "SHA1withRSA"
      val result = service.doAA(publicKey, "SHA-1", sigAlg, challenge)
      verifyActiveAuthentication(publicKey, sigAlg, challenge, result.response)
    } catch (e: Throwable) {
      false
    }
  }

  private fun verifyActiveAuthentication(
    publicKey: PublicKey,
    sigAlg: String,
    challenge: ByteArray,
    response: ByteArray,
  ): Boolean {
    if (publicKey is RSAPublicKey) {
      // ISO/IEC 9796-2 scheme 1 with message recovery; the trailer tells the digest, so try each.
      val params = RSAKeyParameters(false, publicKey.modulus, publicKey.publicExponent)
      val digests = listOf(SHA1Digest(), SHA256Digest(), SHA224Digest(), SHA384Digest(), SHA512Digest())
      for (digest in digests) {
        try {
          val signer = ISO9796d2Signer(RSAEngine(), digest, digest is SHA1Digest)
          signer.init(false, params)
          signer.update(challenge, 0, challenge.size)
          if (signer.verifySignature(response)) return true
        } catch (_: Throwable) {
        }
      }
      return false
    }
    if (publicKey is ECPublicKey) {
      // ECDSA answers come as plain r||s (BSI TR-03111); Java wants DER.
      val half = response.size / 2
      val der = DERSequence(
        ASN1EncodableVector().apply {
          add(ASN1Integer(BigInteger(1, response.copyOfRange(0, half))))
          add(ASN1Integer(BigInteger(1, response.copyOfRange(half, response.size))))
        },
      ).encoded
      val algorithm = if (sigAlg.contains("ECDSA", ignoreCase = true)) sigAlg else "SHA256withECDSA"
      val signature = Signature.getInstance(algorithm, org.bouncycastle.jce.provider.BouncyCastleProvider())
      signature.initVerify(publicKey)
      signature.update(challenge)
      return signature.verify(der)
    }
    return false
  }

  /** A failure after access control: the chip went away or the session broke, so reconnect. */
  private fun mapException(e: Throwable, service: PassportService?, accessStep: Boolean): PassportReadException {
    if (e is PassportReadException) return e
    if (isTagLost(e) || (e is Exception && service?.isConnectionLost(e) == true)) {
      return PassportReadException("TAG_LOST", "Connection to the chip was lost", e)
    }
    if (accessStep) return PassportReadException("ACCESS_DENIED", "Access control failed", e)
    return PassportReadException("TAG_LOST", "Reading the chip failed (${e.javaClass.simpleName})", e)
  }
}
