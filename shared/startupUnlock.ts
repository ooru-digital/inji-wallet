import {NativeModules} from 'react-native';
import {ENCRYPTION_ID} from './cryptoutil/cryptoUtil';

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

export function noteStorageLockStateAtStart() {
  try {
    const isKeyUnlocked =
      NativeModules.RNSecureKeystoreModule?.isKeyUnlocked?.(ENCRYPTION_ID);
    storageNeededFingerprint = isKeyUnlocked === false;
  } catch {
    storageNeededFingerprint = false;
  }
}

/**
 * True once, if the storage needed a fingerprint at start-up. It is only asked once the storage
 * is open, so the fingerprint was given.
 */
export function takeStorageUnlockedByFingerprint(): boolean {
  const unlocked = storageNeededFingerprint;
  storageNeededFingerprint = false;
  return unlocked;
}
