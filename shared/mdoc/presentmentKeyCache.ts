import {AppState} from 'react-native';
import {fetchKeyPair} from '../cryptoutil/cryptoUtil';
import {KeyTypes} from '../cryptoutil/KeyTypes';

/**
 * The wallet's ES256 key pair for mdoc presentment on iOS, kept for a short while after it is read.
 *
 * The iOS keystore library asks for Face ID (or the passcode) on every read of a signing key (its
 * timeout for ES256 is 0), and the key is read each time an mdoc card's QR is opened, so opening
 * the card again a moment later asked again (credflow-api#5496). After one successful read the key
 * pair is reused for KEY_REUSE_MS, the same five minutes Android allows its storage key after an
 * unlock (AUTH_TIMEOUT), as long as the holder stays in the app: a quick trip out (another app, a
 * message) of up to AWAY_ALLOWED_MS keeps it, a longer one drops it. After that, or after
 * `forgetPresentmentKey()`, it is read (and asked for) again. A failed or cancelled read is never
 * kept.
 */
export const KEY_REUSE_MS = 5 * 60_000;
export const AWAY_ALLOWED_MS = 60_000;

type KeyPair = {privateKey: unknown; publicKey: unknown};

let cached: {keyPair: KeyPair; readAt: number} | undefined;
// The read under way, shared: two presentments asking before the first Face ID finished both read
// the key, so iOS asked twice.
let reading: Promise<KeyPair> | undefined;
// Bumped by forgetPresentmentKey, so a read that was under way when the wallet locked isn't kept.
let generation = 0;
// When the app went to the background, while it is there.
let leftAt: number | undefined;

/** Away too long, or the clock went back meanwhile (then how long can't be told). */
function awayTooLong(awayMs: number): boolean {
  return awayMs < 0 || awayMs > AWAY_ALLOWED_MS;
}

export async function getPresentmentKeyPair(
  now: () => number = Date.now,
): Promise<KeyPair> {
  if (leftAt !== undefined && awayTooLong(now() - leftAt)) {
    forgetPresentmentKey();
  }
  if (
    cached &&
    now() - cached.readAt >= 0 &&
    now() - cached.readAt < KEY_REUSE_MS
  ) {
    return cached.keyPair;
  }
  cached = undefined;
  watchAppState();
  if (reading) {
    return reading;
  }
  const readGeneration = generation;
  const read = (async () => {
    try {
      const keyPair = (await fetchKeyPair(KeyTypes.ES256)) as KeyPair;
      if (readGeneration === generation) {
        cached = {keyPair, readAt: now()};
      }
      return keyPair;
    } finally {
      if (reading === read) {
        reading = undefined;
      }
    }
  })();
  reading = read;
  return read;
}

let appStateWatched = false;
/**
 * Being away from the app for long drops the key: auto-lock is off by default, so without this the
 * key would skip Face ID for the rest of the five minutes even after the phone was put down or
 * handed over.
 */
function watchAppState() {
  if (appStateWatched) {
    return;
  }
  appStateWatched = true;
  AppState.addEventListener('change', state => noteAppState(state));
}

/**
 * Times the holder's trips out of the app; one longer than AWAY_ALLOWED_MS drops the key. Only
 * 'background' counts as leaving: iOS also reports 'inactive' while its own Face ID or passcode
 * sheet is up, i.e. during the very read that fetches the key.
 */
export function noteAppState(state: string, now: number = Date.now()) {
  if (state === 'background') {
    leftAt ??= now;
  } else if (state === 'active' && leftAt !== undefined) {
    if (awayTooLong(now - leftAt)) {
      forgetPresentmentKey();
    }
    leftAt = undefined;
  }
}

/** Drops the kept key pair, so the next presentment reads (and asks for) it again. */
export function forgetPresentmentKey() {
  cached = undefined;
  reading = undefined;
  generation += 1;
}
