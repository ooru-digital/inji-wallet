import {toDecodableImageBase64} from '../../snapKyc/compressFaceImage';
import {
  closeSdkFaceMatch,
  hasSdkFaceMatch,
  matchFaceWithSdk,
  startSnapKycLiveness,
} from '../../snapKyc/SnapKycLiveness';

/**
 * The holder check when a passport becomes a DTC: a live capture with passive liveness, matched
 * against the chip portrait (DG2), both on the phone with the BioChq SDK the wallet already uses.
 * It shows that the person adding the passport is its holder, not just someone holding it.
 *
 * Only the outcome is kept. The live capture is dropped as soon as it has been matched; it is
 * never stored, logged or sent anywhere.
 */
export type HolderCheckOutcome =
  /** Live, and the same person as the chip portrait. */
  | 'match'
  /** Live, but not the person in the chip portrait. */
  | 'mismatch'
  /** The liveness check failed: a photo, screen or mask, or a poor capture. */
  | 'notLive'
  /** The person closed the capture or it timed out. */
  | 'cancelled'
  /** No usable face in the chip portrait or the capture. */
  | 'unusable'
  /** This build has no face SDK (a local test build). */
  | 'unavailable';

export type HolderCheck = {
  outcome: HolderCheckOutcome;
  liveness: boolean;
  /** The SDK's cosine similarity, when a match ran. */
  cosine?: number;
  method: 'biochq';
  checkedAt: string;
};

/** What the check calls, so it can be tested without the native SDK. */
export type HolderCheckDeps = {
  hasMatcher: () => boolean;
  startLiveness: typeof startSnapKycLiveness;
  match: typeof matchFaceWithSdk;
  close: () => void;
};

const SDK: HolderCheckDeps = {
  hasMatcher: hasSdkFaceMatch,
  startLiveness: startSnapKycLiveness,
  match: matchFaceWithSdk,
  close: closeSdkFaceMatch,
};

/** Who asks for the capture, as the SDK shows it. */
const RELYING_PARTY = 'CredIssuer Wallet';

export async function verifyPassportHolder(
  portraitJpegBase64: string | undefined,
  deps: HolderCheckDeps = SDK,
  now: () => Date = () => new Date(),
): Promise<HolderCheck> {
  const result = (
    outcome: HolderCheckOutcome,
    liveness = false,
    cosine?: number,
  ): HolderCheck => ({
    outcome,
    liveness,
    ...(cosine === undefined ? {} : {cosine}),
    method: 'biochq',
    checkedAt: now().toISOString(),
  });

  if (!deps.hasMatcher()) {
    return result('unavailable');
  }
  const portrait = toDecodableImageBase64(portraitJpegBase64);
  if (!portrait) {
    return result('unusable');
  }

  let capture: Awaited<ReturnType<typeof startSnapKycLiveness>>;
  try {
    capture = await deps.startLiveness(RELYING_PARTY, {skipFaceImage: true});
  } catch (error: any) {
    // A build without the SDK (its stub rejects with UNAVAILABLE) is not a cancelled capture.
    return result(error?.code === 'UNAVAILABLE' ? 'unavailable' : 'cancelled');
  }
  if (capture.timedOut || !capture.hasProbeImage) {
    return result(capture.isGenuine ? 'unusable' : 'cancelled');
  }
  if (!capture.isGenuine) {
    return result('notLive');
  }
  const probe = toDecodableImageBase64(capture.probeImageBase64);
  if (!probe) {
    return result('unusable', true);
  }
  try {
    const match = await deps.match(probe, portrait);
    return result(match.isMatch ? 'match' : 'mismatch', true, match.cosine);
  } catch {
    // The SDK found no face to compare: not a pass.
    return result('unusable', true);
  } finally {
    deps.close();
  }
}

/** Whether a passport may be added with this holder check. */
export function holderCheckAllowsSave(check: HolderCheck): boolean {
  return check.outcome === 'match' || check.outcome === 'unavailable';
}
