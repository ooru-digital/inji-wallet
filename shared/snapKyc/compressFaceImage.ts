import {Buffer} from 'buffer';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex, utf8ToBytes} from '@noble/hashes/utils';
import {
  CachesDirectoryPath,
  exists,
  mkdir,
  moveFile,
  readFile,
  unlink,
  writeFile,
} from 'react-native-fs';

const DATA_URI_REGEX = /data:(?<mime>[\w/\-.]+);(?<encoding>\w+),(?<data>.*)/;

export function extractBase64FromDataUri(dataUri: string): string | undefined {
  const matches = DATA_URI_REGEX.exec(dataUri);
  return matches?.groups?.data;
}

/** Leading bytes of the formats BitmapFactory can decode on Android. */
const IMAGE_SIGNATURES: Array<{format: string; magic: number[]}> = [
  {format: 'jpeg', magic: [0xff, 0xd8, 0xff]},
  {format: 'png', magic: [0x89, 0x50, 0x4e, 0x47]},
  {format: 'gif', magic: [0x47, 0x49, 0x46, 0x38]},
  {format: 'bmp', magic: [0x42, 0x4d]},
  // WEBP is "RIFF"…"WEBP"; the RIFF prefix is enough to tell it apart from junk.
  {format: 'webp', magic: [0x52, 0x49, 0x46, 0x46]},
];

/**
 * Standard-alphabet base64 with no whitespace. A single character-class loop rather than groups
 * of four, so a photo-sized string doesn't run into Hermes' regex backtracking limit; the
 * padding is checked by length where it is used.
 */
const STANDARD_BASE64_CHARS = /^[A-Za-z0-9+/]+={0,2}$/;
const isPaddedStandardBase64 = (text: string): boolean =>
  text.length % 4 === 0 && STANDARD_BASE64_CHARS.test(text);
/** Enough base64 characters (12 bytes) to cover the longest image signature above. */
const SIGNATURE_BASE64_CHARS = 16;

/** Returns the detected image format, or undefined when the bytes are not an image. */
export function detectImageFormat(bytes: Buffer): string | undefined {
  return IMAGE_SIGNATURES.find(
    ({magic}) =>
      bytes.length >= magic.length &&
      magic.every((byte, index) => bytes[index] === byte),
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
      const head = Buffer.from(normalized.slice(0, SIGNATURE_BASE64_CHARS), 'base64');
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

/** How long the face check waits for a portrait before reporting it unavailable. */
const PORTRAIT_WAIT_TIMEOUT_MS = 15000;
/**
 * Cap on one download. It is longer than the wait above: on a slow connection the download keeps
 * going after the face check gives up, and is saved, so the retry finds it.
 */
const PORTRAIT_DOWNLOAD_TIMEOUT_MS = 60000;
const MAX_PORTRAIT_BYTES = 5 * 1024 * 1024;
const PORTRAIT_CACHE_DIR = `${CachesDirectoryPath}/credential-portraits`;

/**
 * Downloads in progress, by link. Several screens can start the face check for one share at the
 * same time, and each would otherwise download the same photo, splitting a slow connection.
 */
const portraitRequests = new Map<string, Promise<string>>();

const isPortraitLink = (image: unknown): image is string =>
  typeof image === 'string' && /^https:\/\//i.test(image.trim());

/**
 * A photo given as a plain http link. It is never downloaded: over http the photo can be swapped on
 * the way, and the swapped face would then be the one the selfie is checked against. Passed on as
 * it is, it isn't image data, so the face check had nothing to compare and accepted liveness alone.
 */
const isInsecurePortraitLink = (image: unknown): boolean =>
  typeof image === 'string' && /^http:\/\//i.test(image.trim());

/**
 * Whether any of the credential portraits is a plain http link. The face check stops the share
 * then, rather than just leaving that photo out: with several cards selected, the selfie could
 * match another card's photo and the card with the http photo would be shared along with it.
 */
export function hasInsecurePortraitLink(vcImages: unknown[]): boolean {
  return vcImages.some(isInsecurePortraitLink);
}

/**
 * Credential portraits ready for the face check. Some issuers (CredIssuer) put the photo's address
 * in the credential rather than the image itself; those are downloaded once, saved on the device
 * and read from there afterwards. A portrait that is already image data passes through unchanged,
 * and a link that cannot be loaded in time is left out.
 */
export async function resolvePortraitImages(
  vcImages: string[],
): Promise<string[]> {
  const resolved = await Promise.all(
    Array.from(new Set(vcImages)).map(async image => {
      if (isInsecurePortraitLink(image)) {
        console.warn(
          '[SnapKYC] Credential portrait is a plain http link; not downloading it',
        );
        return undefined;
      }
      if (!isPortraitLink(image)) {
        return image;
      }
      try {
        return await waitFor(
          getPortrait(image.trim()),
          PORTRAIT_WAIT_TIMEOUT_MS,
        );
      } catch (error) {
        console.warn('[SnapKYC] Could not download the credential portrait', {
          message: (error as Error)?.message,
        });
        return undefined;
      }
    }),
  );
  return resolved.filter((image): image is string => !!image);
}

/**
 * Starts downloading credential portraits given as links, so they are on the device before a face
 * check needs them. Failures are left for the face check to report.
 *
 * A portrait already saved is left alone: reading and checking it here ran on the JavaScript
 * thread for every card in the wallet as the share screen opened, and froze its taps for seconds.
 * The face check reads it when it needs it.
 */
export function prefetchPortraits(images: unknown[]): void {
  Array.from(new Set(images.filter(isPortraitLink).map(image => image.trim())))
    .filter(url => !portraitRequests.has(url))
    .forEach(url => {
      exists(portraitPath(url))
        .then(saved => (saved ? undefined : getPortrait(url)))
        .catch(() => undefined);
    });
}

const portraitPath = (url: string): string =>
  `${PORTRAIT_CACHE_DIR}/${bytesToHex(sha256(utf8ToBytes(url)))}`;

function getPortrait(url: string): Promise<string> {
  const pending = portraitRequests.get(url);
  if (pending) {
    return pending;
  }
  const request = loadPortrait(url);
  portraitRequests.set(url, request);
  // Forgotten once settled: a saved portrait is read from disk next time, a failed one retried.
  request.then(
    () => portraitRequests.delete(url),
    () => portraitRequests.delete(url),
  );
  return request;
}

async function loadPortrait(url: string): Promise<string> {
  const path = portraitPath(url);
  const saved = await readSavedPortrait(path);
  if (saved) {
    return saved;
  }
  const image = await downloadImageAsBase64(url);
  await savePortrait(path, image);
  return image;
}

/**
 * The saved portrait, when it is an image. Anything else (e.g. an error page saved before
 * downloads were checked) is deleted, so the portrait is downloaded again: passed on, it would
 * read as "no reference face" and the share would go ahead on liveness alone.
 *
 * Portraits are saved as the image's bytes and read back as base64, which react-native-fs
 * produces natively. Reading them as text made the JavaScript decode the whole photo character
 * by character. Files saved as base64 text by earlier versions fail the image check here, so
 * they are deleted and downloaded again once.
 */
async function readSavedPortrait(path: string): Promise<string | undefined> {
  try {
    if (!(await exists(path))) {
      return undefined;
    }
    const image = toDecodableImageBase64(await readFile(path, 'base64'));
    if (image) {
      return image;
    }
    await unlink(path);
  } catch (error) {
    console.warn('[SnapKYC] Could not read the saved credential portrait', {
      message: (error as Error)?.message,
    });
  }
  return undefined;
}

/**
 * Writes beside the cache file and moves it into place once complete, so an interrupted write
 * never leaves a partial portrait where later reads trust it. Saving is optional: on failure the
 * portrait is downloaded again next time.
 */
async function savePortrait(path: string, image: string): Promise<void> {
  const tempPath = `${path}.${Date.now()}.tmp`;
  try {
    if (!(await exists(PORTRAIT_CACHE_DIR))) {
      await mkdir(PORTRAIT_CACHE_DIR);
    }
    await writeFile(tempPath, image, 'base64');
    // iOS does not replace an existing file on move.
    if (await exists(path)) {
      await unlink(path);
    }
    await moveFile(tempPath, path);
  } catch (error) {
    console.warn('[SnapKYC] Could not save the credential portrait', {
      message: (error as Error)?.message,
    });
    await unlink(tempPath).catch(() => undefined);
  }
}

function waitFor<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(
      () => reject(new Error(`Portrait not ready after ${timeoutMs} ms`)),
      timeoutMs,
    );
    promise.then(
      value => {
        clearTimeout(timeoutId);
        resolve(value);
      },
      error => {
        clearTimeout(timeoutId);
        reject(error);
      },
    );
  });
}

async function downloadImageAsBase64(url: string): Promise<string> {
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    PORTRAIT_DOWNLOAD_TIMEOUT_MS,
  );
  try {
    const response = await fetch(url, {signal: controller.signal});
    if (!response.ok) {
      throw new Error(`Portrait download returned HTTP ${response.status}`);
    }
    const blob = await response.blob();
    if (blob.size > MAX_PORTRAIT_BYTES) {
      throw new Error(`Portrait is too large (${blob.size} bytes)`);
    }
    const dataUri = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () =>
        typeof reader.result === 'string'
          ? resolve(reader.result)
          : reject(new Error('Could not read the portrait'));
      reader.onerror = () =>
        reject(reader.error ?? new Error('Could not read the portrait'));
      reader.readAsDataURL(blob);
    });
    const base64 = extractBase64FromDataUri(dataUri);
    if (!base64) {
      throw new Error('Portrait download returned no data');
    }
    // A 200 can still be an error or captive-portal page: only an image is a reference face.
    const image = toDecodableImageBase64(base64);
    if (!image) {
      throw new Error('Portrait download did not return an image');
    }
    return image;
  } finally {
    clearTimeout(timeoutId);
  }
}

export function extractReferenceFaceBase64(
  vcImages: string[],
): string | undefined {
  for (const vcImage of vcImages) {
    const base64 = toDecodableImageBase64(vcImage);
    if (base64) {
      return base64;
    }
  }
  return undefined;
}

/**
 * Whether every photo the cards supplied ended up usable for the face match. `resolved` is what
 * `resolvePortraitImages` returned for `supplied` (failed downloads left out, other values passed
 * through); a value that isn't image data, or a photo that couldn't be fetched, makes it false.
 */
export function allPortraitsUsable(
  supplied: unknown[],
  resolved: string[],
): boolean {
  // An empty photo field still counts: the card claims a photo that can't be used.
  const distinct = new Set(supplied.filter(value => value != null));
  const usable = resolved.filter(image => toDecodableImageBase64(image));
  return usable.length >= distinct.size;
}
