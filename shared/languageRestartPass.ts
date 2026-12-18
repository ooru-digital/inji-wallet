import {NativeModules} from 'react-native';
import {MMKV} from './storage';

/**
 * Switching to or from Arabic reloads the app's JavaScript to flip the layout, and the reload
 * forgets that the wallet was unlocked. To bring the holder back to the language list instead of
 * the lock screen, the language list sets a one-time pass in native memory just before the reload
 * (RNDeepLinkIntentModule on Android and iOS). The reloaded app takes it once at start-up.
 *
 * The pass is only in the app process's memory and only good for a few seconds, so a real app
 * restart, a killed app or a later start never finds one.
 */
const DeepLinkIntent = NativeModules.DeepLinkIntent;

// Set when start-up takes a valid pass; the language list reads it once to open itself.
let reopenLanguageList = false;
// A pass for another reload from Settings (the storage key move) doesn't reopen the language
// list. Kept in storage: on iOS the reload starts a new JavaScript instance, which would forget it.
const NO_LANGUAGE_LIST_RECORD = 'restartPass.noLanguageList';

function setNoLanguageList(noLanguageList: boolean) {
  try {
    if (noLanguageList) {
      MMKV.setString(NO_LANGUAGE_LIST_RECORD, '1');
    } else {
      MMKV.removeItem(NO_LANGUAGE_LIST_RECORD);
    }
  } catch (e) {
    console.warn('Could not keep the restart pass kind', e);
  }
}

let passAtStart: Promise<boolean> | undefined;

export function grantLanguageRestartPass({
  reopenLanguageList: reopen = true,
}: {reopenLanguageList?: boolean} = {}) {
  // The reload re-runs the app in this same JavaScript runtime, so module state survives it: forget
  // the answer read at the first start, or the reloaded app reuses that (no pass) and shows the lock.
  passAtStart = undefined;
  reopenLanguageList = false;
  setNoLanguageList(!reopen);
  try {
    DeepLinkIntent?.setLanguageRestartPass?.();
  } catch (e) {
    console.warn('Could not set the language restart pass', e);
  }
}

/**
 * Takes the pass if there is one: true only right after a language switch reloaded the app.
 * The native pass is taken on the first call and the answer kept, so it is read as the JavaScript
 * starts (App.tsx), before a storage fingerprint prompt could outlast its few seconds.
 */
export function takeLanguageRestartPass(): Promise<boolean> {
  if (!passAtStart) {
    passAtStart = (async () => {
      try {
        return !!(await DeepLinkIntent?.takeLanguageRestartPass?.());
      } catch (e) {
        console.warn('Could not read the language restart pass', e);
        return false;
      }
    })();
  }
  return passAtStart;
}

/** The lock was skipped with the pass: the language list opens by itself, once, if it asked to. */
export function markLanguageListToReopen() {
  let noLanguageList = false;
  try {
    noLanguageList = MMKV.getString(NO_LANGUAGE_LIST_RECORD) === '1';
  } catch {
    // Unreadable: a language switch's reopening is the default.
  }
  setNoLanguageList(false);
  reopenLanguageList = !noLanguageList;
}

/** The reload didn't happen: the pass must not be left for a later start to find. */
export function discardLanguageRestartPass() {
  passAtStart = undefined;
  try {
    // Taking it is how the native side clears it; the answer is not used.
    void DeepLinkIntent?.takeLanguageRestartPass?.();
  } catch (e) {
    console.warn('Could not clear the language restart pass', e);
  }
}

/** Whether the language list should open by itself, once, after such a reload. */
export function consumeReopenLanguageList(): boolean {
  const reopen = reopenLanguageList;
  reopenLanguageList = false;
  return reopen;
}
