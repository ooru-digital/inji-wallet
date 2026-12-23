package io.mosip.residentapp.passport

import android.graphics.Bitmap
import jj2000.j2k.codestream.HeaderInfo
import jj2000.j2k.codestream.reader.BitstreamReaderAgent
import jj2000.j2k.codestream.reader.HeaderDecoder
import jj2000.j2k.decoder.DecoderSpecs
import jj2000.j2k.entropy.decoder.EntropyDecoder
import jj2000.j2k.fileformat.reader.FileFormatReader
import jj2000.j2k.image.BlkImgDataSrc
import jj2000.j2k.image.Coord
import jj2000.j2k.image.DataBlkInt
import jj2000.j2k.image.ImgDataConverter
import jj2000.j2k.image.invcomptransf.InvCompTransf
import jj2000.j2k.io.RandomAccessIO
import jj2000.j2k.quantization.dequantizer.Dequantizer
import jj2000.j2k.roi.ROIDeScaler
import jj2000.j2k.util.ISRandomAccessIO
import jj2000.j2k.util.ParameterList
import jj2000.j2k.wavelet.synthesis.InverseWT
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import kotlin.math.ceil

/**
 * Decodes a JPEG 2000 portrait (JP2 file or raw J2K codestream, as ICAO 9303 allows in DG2) and
 * re-encodes it as JPEG, which React Native's Image can show.
 *
 * Uses the JJ2000 reference decoder's pipeline directly (the same stages as its command-line
 * `Decoder`, which itself depends on AWT and so can't be used on Android).
 */
object Jp2Decoder {

  fun toJpeg(encoded: ByteArray, quality: Int = 90): ByteArray? = try {
    decode(encoded)?.let { bitmap ->
      ByteArrayOutputStream().use { out ->
        bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out)
        bitmap.recycle()
        out.toByteArray()
      }
    }
  } catch (e: Throwable) {
    null
  }

  private fun parameters(): ParameterList {
    val defaults = ParameterList()
    val infos = listOfNotNull(
      BitstreamReaderAgent.getParameterInfo(),
      EntropyDecoder.getParameterInfo(),
      ROIDeScaler.getParameterInfo(),
      Dequantizer.getParameterInfo(),
      InvCompTransf.getParameterInfo(),
      HeaderDecoder.getParameterInfo(),
    )
    for (info in infos) for (row in info) if (row[3] != null) defaults[row[0]] = row[3]
    // The command-line decoder's own options, at their defaults.
    mapOf(
      "u" to "off", "v" to "off", "verbose" to "off", "rate" to "-1", "nbytes" to "-1",
      "parsing" to "on", "ncb_quit" to "-1", "l_quit" to "-1", "m_quit" to "-1",
      "poc_quit" to "off", "one_tp" to "off", "comp_transf" to "on", "debug" to "off",
      "cdstr_info" to "off", "nocolorspace" to "off", "colorspace_debug" to "off",
    ).forEach { (k, v) -> defaults[k] = v }
    return ParameterList(defaults)
  }

  private fun decode(encoded: ByteArray): Bitmap? {
    val pl = parameters()
    val input: RandomAccessIO = ISRandomAccessIO(ByteArrayInputStream(encoded), encoded.size, 1, encoded.size)
    val fileFormat = FileFormatReader(input)
    fileFormat.readFileFormat()
    if (fileFormat.JP2FFUsed) input.seek(fileFormat.firstCodeStreamPos)

    val headerInfo = HeaderInfo()
    val header = HeaderDecoder(input, pl, headerInfo)
    val comps = header.numComps
    val specs: DecoderSpecs = header.decoderSpecs
    val depth = IntArray(comps) { header.getOriginalBitDepth(it) }

    val bitstream = BitstreamReaderAgent.createInstance(input, header, pl, specs, false, headerInfo)
    val entropy = header.createEntropyDecoder(bitstream, pl)
    val roi = header.createROIDeScaler(entropy, pl, specs)
    val dequant = header.createDequantizer(roi, depth, specs)
    val wavelet = InverseWT.createInstance(dequant, specs)
    wavelet.setImgResLevel(bitstream.imgRes)
    val converter = ImgDataConverter(wavelet, 0)
    val componentTransform = InvCompTransf(converter, specs, depth, pl)

    // JP2 colour handling (channel definitions, palette, sYCC/ICC). Fall back to the plain
    // component transform when the colour box can't be handled.
    val image: BlkImgDataSrc = if (fileFormat.JP2FFUsed) {
      try {
        val colorSpace = colorspace.ColorSpace(input, header, pl)
        val channels = header.createChannelDefinitionMapper(componentTransform, colorSpace)
        val resampled = header.createResampler(channels, colorSpace)
        val palettized = header.createPalettizedColorSpaceMapper(resampled, colorSpace)
        header.createColorSpaceMapper(palettized, colorSpace) ?: componentTransform
      } catch (e: Throwable) {
        componentTransform
      }
    } else {
      componentTransform
    }

    val width = image.imgWidth
    val height = image.imgHeight
    if (width <= 0 || height <= 0 || width > 4096 || height > 4096) return null
    val rgb = minOf(image.numComps, 3)
    val pixels = IntArray(width * height) { 0xFF000000.toInt() }
    val channels = if (rgb >= 3) intArrayOf(0, 1, 2) else intArrayOf(0, 0, 0)

    val tiles = image.getNumTiles(null as Coord?)
    for (ty in 0 until tiles.y) {
      for (tx in 0 until tiles.x) {
        image.setTile(tx, ty)
        val tileIdx = image.tileIdx
        val tw = image.getTileCompWidth(tileIdx, 0)
        val th = image.getTileCompHeight(tileIdx, 0)
        val offX = image.getCompULX(0) - ceil(image.imgULX / image.getCompSubsX(0).toDouble()).toInt()
        val offY = image.getCompULY(0) - ceil(image.imgULY / image.getCompSubsY(0).toDouble()).toInt()
        for (c in 0 until 3) {
          val comp = channels[c]
          val bits = image.getNomRangeBits(comp)
          val shift = 1 shl (bits - 1)
          val maxVal = (1 shl bits) - 1
          val fraction = image.getFixedPoint(comp)
          val down = (bits - 8).coerceAtLeast(0)
          var block = DataBlkInt(0, 0, tw, 1)
          for (row in 0 until th) {
            block.ulx = 0
            block.uly = row
            block.w = tw
            block.h = 1
            do {
              block = image.getInternCompData(block, comp) as DataBlkInt
            } while (block.progressive)
            val y = row + offY
            if (y !in 0 until height) continue
            for (col in 0 until tw) {
              val x = col + offX
              if (x !in 0 until width) continue
              val raw = block.data[block.offset + col]
              var v = (if (fraction == 0) raw else raw ushr fraction) + shift
              v = v.coerceIn(0, maxVal) shr down
              val i = y * width + x
              pixels[i] = pixels[i] or (v shl (16 - 8 * c))
            }
          }
        }
      }
    }
    return Bitmap.createBitmap(pixels, width, height, Bitmap.Config.ARGB_8888)
  }
}
