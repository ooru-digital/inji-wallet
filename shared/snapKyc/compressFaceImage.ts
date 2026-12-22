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

export {
  detectImageFormat,
  extractBase64FromDataUri,
  toDecodableImageBase64,
} from './imageData';
import {extractBase64FromDataUri, toDecodableImageBase64} from './imageData';

/** How long the face check waits for a portrait before reporting it unavailable. */
const PORTRAIT_WAIT_TIMEOUT_MS = 15000;
/**
 * Cap on one download. It is longer than the wait above: on a slow connection the download keeps
 * going after the face check gives up, and is saved, so the retry finds it.
 */
const PORTRAIT_DOWNLOAD_TIMEOUT_MS = 60000;
const MAX_PORTRAIT_BYTES = 5 * 1024 * 1024;
/**
 * Portraits saved as the image's bytes. Earlier versions saved them as base64 text in
 * `credential-portraits`; a new folder means the prefetch never takes one of those for a saved
 * portrait, so it downloads them again in the background instead of the face check doing it.
 */
const PORTRAIT_CACHE_DIR = `${CachesDirectoryPath}/credential-portraits-v2`;
const OLD_PORTRAIT_CACHE_DIR = `${CachesDirectoryPath}/credential-portraits`;
let oldPortraitCacheRemoved = false;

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
  if (!oldPortraitCacheRemoved) {
    oldPortraitCacheRemoved = true;
    // Fails when the folder isn't there, which is the usual case.
    unlink(OLD_PORTRAIT_CACHE_DIR).catch(() => undefined);
  }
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
 * by character.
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
