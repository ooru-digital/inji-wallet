import {fetchKeyPair} from '../cryptoutil/cryptoUtil';
import {KeyTypes} from '../cryptoutil/KeyTypes';

/**
 * The wallet's ES256 key pair for mdoc presentment on iOS, kept for a short while after it is read.
 *
 * The iOS keystore library asks for Face ID (or the passcode) on every read of a signing key (its
 * timeout for ES256 is 0), and the key is read each time an mdoc card's QR is opened, so opening
 * the card again a moment later asked again (credflow-api#5496). After one successful read the key
 * pair is reused for KEY_REUSE_MS, the same five minutes Android allows its storage key after an
 * unlock (AUTH_TIMEOUT); after that, or after `forgetPresentmentKey()`, it is read (and asked for)
 * again. A failed or cancelled read is never kept.
 */
export const KEY_REUSE_MS = 5 * 60_000;

type KeyPair = {privateKey: unknown; publicKey: unknown};

let cached: {keyPair: KeyPair; readAt: number} | undefined;
// Bumped by forgetPresentmentKey, so a read that was under way when the wallet locked isn't kept.
let generation = 0;

export async function getPresentmentKeyPair(
  now: () => number = Date.now,
): Promise<KeyPair> {
  if (
    cached &&
    now() - cached.readAt >= 0 &&
    now() - cached.readAt < KEY_REUSE_MS
  ) {
    return cached.keyPair;
  }
  cached = undefined;
  const readGeneration = generation;
  const keyPair = (await fetchKeyPair(KeyTypes.ES256)) as KeyPair;
  if (readGeneration === generation) {
    cached = {keyPair, readAt: now()};
  }
  return keyPair;
}

/** Drops the kept key pair, so the next presentment reads (and asks for) it again. */
export function forgetPresentmentKey() {
  cached = undefined;
  generation += 1;
}
