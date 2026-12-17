import {AppState} from 'react-native';
import RNRestart from 'react-native-restart';
import {isHardwareKeystoreExists} from './cryptoutil/cryptoUtil';
import {
  savedPasscode,
  storageKeyMatches,
  wantedBinding,
} from './storageKeyMove';
import {
  discardLanguageRestartPass,
  grantLanguageRestartPass,
} from './languageRestartPass';
import {isAppLockedNow} from '../screens/Settings/autoLock';

const SAVED_WAIT_MS = 5000;
const SAVED_POLL_MS = 100;

/** Whether turning biometric unlock on or off needs the storage key moved. */
export function storageKeyMoveNeeded(biometricUnlock: boolean): boolean {
  return isHardwareKeystoreExists && !storageKeyMatches(biometricUnlock);
}

/**
 * After the holder turns biometric unlock on or off in Settings: reloads the app so the storage key
 * moves to one that follows the new choice straight away (the move runs at start, with nothing
 * else using the storage; shared/storageKeyMove.ts). The reload comes back to Settings without the
 * lock screen, with the pass a language switch uses.
 *
 * Waits until the new choice is saved, as the move reads it from storage, and, when the switch
 * came with a new passcode (`passcode`, as the auth service holds it), until that is saved too:
 * the reload would otherwise drop a passcode still on its way to storage. Returns false without
 * reloading if they aren't saved in time or the wallet isn't open and unlocked; the next start
 * then moves the key.
 */
export async function restartToMoveStorageKey(
  biometricUnlock: boolean,
  {
    passcode,
    waitMs = SAVED_WAIT_MS,
    sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms)),
  }: {
    passcode?: string;
    waitMs?: number;
    sleep?: (ms: number) => Promise<unknown>;
  } = {},
): Promise<boolean> {
  const wanted = biometricUnlock ? 'biometric' : 'none';
  let saved = false;
  for (let waited = 0; waited <= waitMs; waited += SAVED_POLL_MS) {
    try {
      saved =
        (await wantedBinding()) === wanted &&
        (!passcode || (await savedPasscode()) === passcode);
    } catch (e) {
      console.warn('Could not read the saved unlock choice', e);
      return false;
    }
    if (saved) {
      break;
    }
    await sleep(SAVED_POLL_MS);
  }
  if (!saved || AppState.currentState !== 'active' || isAppLockedNow()) {
    return false;
  }
  grantLanguageRestartPass({reopenLanguageList: false});
  try {
    RNRestart.Restart();
  } catch (e) {
    discardLanguageRestartPass();
    console.warn('Could not reload to move the storage key', e);
    return false;
  }
  return true;
}
