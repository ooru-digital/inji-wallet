import {Buffer} from 'buffer';

import {detectImageFormat, toDecodableImageBase64} from './compressFaceImage';
import {hasSdkFaceMatch, matchFaceWithSdk} from './SnapKycLiveness';

/** Dev-only: says what a value actually is, so a bad portrait is diagnosable from one log line. */
function describeImageValue(label: string, value: unknown) {
  if (!__DEV__) {
    return;
  }
  const normalized = toDecodableImageBase64(value);
  const raw =
    typeof value === 'string'
      ? Buffer.from(
          value.trim().replace(/-/g, '+').replace(/_/g, '/'),
          'base64',
        )
      : undefined;
  console.log(`[SnapKYC] ${label}`, {
    jsType: Array.isArray(value) ? 'array' : typeof value,
    rawLength: typeof value === 'string' ? value.length : undefined,
    isDataUri: typeof value === 'string' && value.startsWith('data:'),
    decodedFormat: raw ? detectImageFormat(raw) ?? 'unrecognised' : undefined,
    firstBytes: raw ? raw.subarray(0, 4).toString('hex') : undefined,
    usable: !!normalized,
  });
}

/**
 * `mismatch` is a real negative — the live face is not the credential holder's, so the caller
 * must reject. `unusable` means no comparison could be attempted at all (no decodable portrait
 * in the credential), which is a different situation and must not be reported as a failed match.
 */
export type FaceMatchOutcome =
  | 'match'
  | 'mismatch'
  | 'unusable'
  | 'noFaceInPortrait'
  | 'timedOut';

/** The SDK's error when the credential photo holds no face (e.g. a blank placeholder image). */
const NO_FACE_IN_PORTRAIT_CODE = 'NO_FACE_IN_GALLERY';

/**
 * How long one comparison may take. A match runs on the phone in about a second, plus a few
 * seconds the first time the model loads on a slow phone. Past this the SDK is not coming back,
 * and the holder must not be left on "Verifying your face" for good.
 */
export const FACE_MATCH_TIMEOUT_MS = 30_000;

class FaceMatchTimeout extends Error {}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new FaceMatchTimeout()), ms);
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Compare the SnapKYC probe (live capture) against the credential portrait(s).
 *
 * Both sides are validated as real image bytes first: undecodable data makes `decodeByteArray`
 * return null inside the native face match (`SnapKycLivenessModule.matchFace`), so it's caught
 * here rather than as an error from inside the call.
 */
export async function compareProbeWithVcFace(
  probeImageBase64: string,
  vcImages: string[],
): Promise<FaceMatchOutcome> {
  if (!probeImageBase64 || vcImages.length === 0) {
    return 'unusable';
  }

  describeImageValue('probe image', probeImageBase64);

  const probe = toDecodableImageBase64(probeImageBase64);
  if (!probe) {
    console.warn(
      '[SnapKYC] Live probe is not a decodable image — cannot run face match',
    );
    return 'unusable';
  }

  // Fail closed: without the SDK's matcher (a native wiring mistake) the check is rejected, never
  // run on some other engine with different thresholds.
  if (!hasSdkFaceMatch()) {
    throw new Error('The liveness SDK face match is not available');
  }

  let comparedAny = false;
  let portraitsWithoutFace = 0;
  let timedOut = false;

  for (const vcImage of vcImages) {
    describeImageValue('credential portrait', vcImage);

    const vcFaceBase64 = toDecodableImageBase64(vcImage);
    if (!vcFaceBase64) {
      console.warn(
        '[SnapKYC] Credential portrait is not a decodable image — skipping it',
      );
      continue;
    }

    // A comparison that errors (no face found, model failed) counts as tried, not as no photo:
    // it fails the check unless another portrait matches, so liveness alone never lets it pass.
    comparedAny = true;
    try {
      const result = await withTimeout(
        matchFaceWithSdk(probe, vcFaceBase64),
        FACE_MATCH_TIMEOUT_MS,
      );
      if (__DEV__) {
        console.log('[SnapKYC] SDK face match', result);
      }
      if (result.isMatch) {
        return 'match';
      }
    } catch (error: any) {
      if (error instanceof FaceMatchTimeout) {
        timedOut = true;
      } else if (error?.code === NO_FACE_IN_PORTRAIT_CODE) {
        portraitsWithoutFace++;
      }
      console.warn('[SnapKYC] Face match failed for credential portrait', {
        code: error instanceof FaceMatchTimeout ? 'TIMEOUT' : error?.code,
        message: error?.message,
      });
    }
  }

  if (!comparedAny) {
    return 'unusable';
  }
  // Still a failed check, but the holder is told the card's photo is the problem, not their
  // face: no selfie could ever match a photo without a face in it.
  if (portraitsWithoutFace > 0 && !timedOut) {
    return 'noFaceInPortrait';
  }
  return timedOut ? 'timedOut' : 'mismatch';
}
