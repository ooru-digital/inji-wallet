import {Buffer} from 'buffer';

/** Pure helpers for telling image data apart from anything else. No file or network access. */

const DATA_URI_REGEX = /data:(?<mime>[\w/\-.]+);(?<encoding>\w+),(?<data>.*)/;

export function extractBase64FromDataUri(dataUri: string): string | undefined {
  const matches = DATA_URI_REGEX.exec(dataUri);
  return matches?.groups?.data;
}

/** Leading bytes of the formats BitmapFactory can decode on Android. */
const IMAGE_SIGNATURES: Array<{
  format: string;
  magic: number[];
  /** More bytes the format needs further in. */
  then?: {offset: number; bytes: number[]};
}> = [
  {format: 'jpeg', magic: [0xff, 0xd8, 0xff]},
  {format: 'png', magic: [0x89, 0x50, 0x4e, 0x47]},
  {format: 'gif', magic: [0x47, 0x49, 0x46, 0x38]},
  {format: 'bmp', magic: [0x42, 0x4d]},
  // WEBP is "RIFF", the size, then "WEBP". RIFF alone also starts WAV, AVI and other non-images.
  {
    format: 'webp',
    magic: [0x52, 0x49, 0x46, 0x46],
    then: {offset: 8, bytes: [0x57, 0x45, 0x42, 0x50]},
  },
];

/**
 * Standard-alphabet base64 with no whitespace. A single character-class loop rather than groups
 * of four, so a photo-sized string doesn't run into Hermes' regex backtracking limit; the
 * padding is checked by length where it is used.
 */
const STANDARD_BASE64_CHARS = /^[A-Za-z0-9+/]+={0,2}$/;
const isPaddedStandardBase64 = (text: string): boolean =>
  text.length % 4 === 0 && STANDARD_BASE64_CHARS.test(text);
/** Enough base64 characters (12 bytes) to cover the signatures above, WEBP's included. */
const SIGNATURE_BASE64_CHARS = 16;

/** Returns the detected image format, or undefined when the bytes are not an image. */
export function detectImageFormat(bytes: Buffer): string | undefined {
  return IMAGE_SIGNATURES.find(
    ({magic, then}) =>
      bytes.length >= magic.length &&
      magic.every((byte, index) => bytes[index] === byte) &&
      (!then ||
        (bytes.length >= then.offset + then.bytes.length &&
          then.bytes.every(
            (byte, index) => bytes[then.offset + index] === byte,
          ))),
  )?.format;
}

/**
 * Coerces a credential portrait / captured probe into standard base64 that Android's
 * `BitmapFactory.decodeByteArray` can actually decode.
 *
 * Undecodable data makes `decodeByteArray` return null in the native face match, so the
 * validation happens before the call rather than as an error from inside it.
 *
 * mdoc portraits arrive as a CBOR byte string that pixelpass' `toJson` may render as base64,
 * base64url, a plain number array, or a Buffer-shaped object — hence the several shapes here.
 */
export function toDecodableImageBase64(value: unknown): string | undefined {
  let bytes: Buffer | undefined;

  if (typeof value === 'string') {
    const payload = extractBase64FromDataUri(value) ?? value;
    // base64url -> base64; Buffer tolerates missing padding.
    const normalized = payload.trim().replace(/-/g, '+').replace(/_/g, '/');
    if (!normalized) {
      return undefined;
    }
    // Already padded standard base64: only the leading bytes say whether it is an image, so
    // check those and keep the string. Decoding and re-encoding a whole photo in JavaScript
    // took over half a second per photo and froze the screen while it ran.
    if (isPaddedStandardBase64(normalized)) {
      const head = Buffer.from(
        normalized.slice(0, SIGNATURE_BASE64_CHARS),
        'base64',
      );
      return detectImageFormat(head) ? normalized : undefined;
    }
    bytes = Buffer.from(normalized, 'base64');
  } else if (Array.isArray(value)) {
    bytes = Buffer.from(value as number[]);
  } else if (
    value &&
    typeof value === 'object' &&
    Array.isArray((value as {data?: unknown}).data)
  ) {
    // {type: 'Buffer', data: [...]} — how a Buffer survives a JSON round trip.
    bytes = Buffer.from((value as {data: number[]}).data);
  }

  if (!bytes || bytes.length === 0 || !detectImageFormat(bytes)) {
    return undefined;
  }

  return bytes.toString('base64');
}

/**
 * A photo stored as image bytes (a number array, a Buffer-shaped object or a Uint8Array, as mdoc
 * portraits arrive) as a `data:image/...;base64,` URI, the form the rest of the wallet reads.
 * Anything that isn't image bytes, including text, gives undefined.
 */
export function imageBytesToDataUri(value: unknown): string | undefined {
  if (value == null || typeof value === 'string') {
    return undefined;
  }
  // The bytes are read once, the format is told from them directly, and they are encoded once
  // (this runs from selectors and renders, once per card).
  let bytes: Buffer | undefined;
  if (value instanceof Uint8Array) {
    bytes = Buffer.from(value);
  } else if (Array.isArray(value)) {
    bytes = Buffer.from(value as number[]);
  } else if (
    typeof value === 'object' &&
    Array.isArray((value as {data?: unknown}).data)
  ) {
    bytes = Buffer.from((value as {data: number[]}).data);
  }
  const format =
    bytes && bytes.length > 0
      ? detectImageFormat(bytes) ?? detectJpeg2000(bytes)
      : undefined;
  return bytes && format
    ? `data:image/${format};base64,${bytes.toString('base64')}`
    : undefined;
}

/**
 * JPEG 2000, which ISO 18013-5 allows for an mdoc portrait: the JP2 file box or a raw codestream.
 * Kept out of IMAGE_SIGNATURES, as the face match can't decode it: it marks a photo as present (so
 * the selfie is asked) and the face check then can't use it, rather than the card reading as
 * having no photo.
 */
export function detectJpeg2000(bytes: Buffer): string | undefined {
  const starts = (magic: number[]) =>
    bytes.length >= magic.length && magic.every((b, i) => bytes[i] === b);
  return starts([0x00, 0x00, 0x00, 0x0c, 0x6a, 0x50, 0x20, 0x20]) ||
    starts([0xff, 0x4f, 0xff, 0x51])
    ? 'jp2'
    : undefined;
}

/**
 * An mdoc portrait the decoder rendered as base64 or base64url text, as a `data:image/...` URI, so
 * the card shows it instead of a blank image. Links, data URIs and text that isn't an image are
 * returned unchanged.
 */
export function imageTextToDataUri(text: string): string {
  const trimmed = text.trim();
  if (!trimmed || /^(data:|https?:)/i.test(trimmed)) {
    return text;
  }
  const bytes = Buffer.from(
    trimmed.replace(/-/g, '+').replace(/_/g, '/'),
    'base64',
  );
  const format =
    bytes.length > 0
      ? detectImageFormat(bytes) ?? detectJpeg2000(bytes)
      : undefined;
  return format
    ? `data:image/${format};base64,${bytes.toString('base64')}`
    : text;
}

/**
 * Whether any portrait is JPEG 2000, which the face match can't decode. The card does carry a
 * photo, so the face check must stop rather than accept liveness alone.
 */
export function hasJpeg2000Portrait(images: unknown[]): boolean {
  return images.some(
    image => typeof image === 'string' && /^data:image\/jp2[;,]/i.test(image),
  );
}
