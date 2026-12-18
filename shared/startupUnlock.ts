import {NativeModules} from 'react-native';
import {ENCRYPTION_ID} from './cryptoutil/cryptoUtil';
import {MMKV} from './storage';

/**
 * The storage key in use. Once the key can move to follow the holder's unlock choice (#120), its
 * alias is on record here; until then, and for a wallet that never moved, it is ENCRYPTION_ID.
 * Read directly, so this check is right whichever of the two changes is in.
 */
const STORAGE_KEY_ALIAS_RECORD = 'storage.keyAlias';

function storageKeyInUse(): string {
  try {
    return MMKV.getString(STORAGE_KEY_ALIAS_RECORD) || ENCRYPTION_ID;
  } catch {
    return ENCRYPTION_ID;
  }
}

/**
 * At a cold start, opening the wallet's storage can take the holder's fingerprint (the storage
 * key is only usable for a few minutes after one). When it did, that fingerprint is the unlock:
 * the wallet's own lock screen isn't asked for again a second later.
 *
 * Whether it took a fingerprint is checked before the storage is opened, without any prompt
 * (RNSecureKeystoreModule.isKeyUnlocked). If the key was still unlocked, no fingerprint was given
 * just now, and the wallet's lock screen stays. Android only; elsewhere nothing changes.
 */
let storageNeededFingerprint = false;
// Set when the storage then really opened (the fingerprint went through), not just asked for.
let storageOpened = false;

export function noteStorageLockStateAtStart() {
  try {
    const isKeyUnlocked = NativeModules.RNSecureKeystoreModule?.isKeyUnlocked?.(
      storageKeyInUse(),
    );
    storageNeededFingerprint = isKeyUnlocked === false;
  } catch {
    storageNeededFingerprint = false;
  }
  storageOpened = false;
}

/** The storage key worked at start-up: a fingerprint it asked for was given. */
export function noteStorageOpened() {
  storageOpened = true;
}

/**
 * True once, if the storage needed a fingerprint at start-up and then opened with it. A cancelled
 * prompt or a failed open never counts.
 */
export function takeStorageUnlockedByFingerprint(): boolean {
  const unlocked = storageNeededFingerprint && storageOpened;
  storageNeededFingerprint = false;
  storageOpened = false;
  return unlocked;
}
