import {NativeModules} from 'react-native';
import Storage, {
  decryptIfThisKey,
  MMKV,
  setItemVerified,
  setStringVerified,
} from './storage';
import {
  ENCRYPTION_ID,
  encryptJson,
  setStorageKeyAlias,
  storageKeyAlias,
} from './cryptoutil/cryptoUtil';
import {
  SETTINGS_STORE_KEY,
  SHOW_FACE_AUTH_CONSENT_SHARE_FLOW,
} from './constants';
import {VCMetadata} from './VCMetadata';
import {
  STORAGE_KEY_ALIAS_RECORD,
  STORAGE_KEY_AUTH_WINDOW,
  STORAGE_KEY_AUTH_WINDOW_RECORD,
  STORAGE_KEY_BINDING_RECORD,
  STORAGE_KEY_MOVE_RECORD,
  STORAGE_KEY_RECORDS,
  StorageKeyBinding,
} from './storageKeyRecords';

const {RNSecureKeystoreModule} = NativeModules;

type Move = {
  from: string;
  to: string;
  binding: StorageKeyBinding;
  /** Absent on moves recorded before it existed: those keys have the old 5 minutes. */
  window?: number;
};

/**
 * Puts the storage key in use, from the records, before anything is read. During an unfinished
 * move, reads that fail with one key try the other.
 */
export function loadStorageKeyAlias(): string {
  const move = readMove();
  const alias = MMKV.getString(STORAGE_KEY_ALIAS_RECORD) || ENCRYPTION_ID;
  setStorageKeyAlias(alias, move ? move.to : undefined);
  return alias;
}

/**
 * A new wallet's first key: not tied to the fingerprint, as no unlock is chosen yet. If the
 * records can't be written, the wallet still works on this key; with no binding on record, the
 * next start moves it once.
 */
export function recordFirstStorageKey() {
  setStorageKeyAlias(ENCRYPTION_ID);
  try {
    MMKV.removeItem(STORAGE_KEY_MOVE_RECORD);
    setStringVerified(STORAGE_KEY_ALIAS_RECORD, ENCRYPTION_ID);
    setStringVerified(STORAGE_KEY_BINDING_RECORD, 'none');
  } catch (e) {
    console.warn('[storage key] Could not record the first key', e);
  }
}

/**
 * A fresh alias for each new key. iOS keeps an existing key unchanged when asked to make one
 * under the same alias, so reusing an earlier alias could keep the wrong fingerprint setting.
 */
function newStorageKeyAlias(): string {
  return `${ENCRYPTION_ID}-${Date.now().toString(36)}`;
}

/**
 * Makes the storage key follow the holder's unlock choice: tied to the fingerprint for biometric
 * unlock, not tied to it for the passcode. Whether a key needs the fingerprint can't change after
 * it is made, so a different choice gets a new key under the other alias, and every stored item
 * is encrypted again with it. Runs at start, once the current key has opened and before the store
 * serves anything, so nothing else reads or writes meanwhile.
 *
 * Safe to interrupt: the move is recorded (and read back) before the first item, every write is
 * read back, the alias in use changes only after the last item, and each item is either still
 * under the old key or already under the new one, so the next start carries on (reads in between
 * try both keys).
 *
 * Wallets from before this existed have no record of their key's binding, so they move once.
 * So do fingerprint-bound keys made with the old 5-minute window (see STORAGE_KEY_AUTH_WINDOW).
 */
export async function makeStorageKeyFollowUnlockChoice({
  newAlias = newStorageKeyAlias,
}: {newAlias?: () => string} = {}): Promise<void> {
  await dropStaleKeyRecord();
  let move = readMove();
  const resumed = !!move;
  if (!move) {
    const current = loadStorageKeyAlias();
    const wanted = await wantedBinding();
    if (wanted === undefined || keyIsUpToDate(wanted)) {
      return;
    }
    const to = newAlias();
    await RNSecureKeystoreModule.generateKey(
      to,
      wanted === 'biometric',
      STORAGE_KEY_AUTH_WINDOW,
    );
    move = {
      from: current,
      to,
      binding: wanted,
      window: STORAGE_KEY_AUTH_WINDOW,
    };
    // Nothing moves until the move is on record, so a later start knows to carry it on.
    setStringVerified(STORAGE_KEY_MOVE_RECORD, JSON.stringify(move));
    setStorageKeyAlias(current, to);
  }
  await moveEverything(move);
  setStringVerified(STORAGE_KEY_ALIAS_RECORD, move.to);
  setStringVerified(STORAGE_KEY_BINDING_RECORD, move.binding);
  if (move.window) {
    setStringVerified(
      STORAGE_KEY_AUTH_WINDOW_RECORD,
      JSON.stringify({alias: move.to, window: move.window}),
    );
  } else {
    MMKV.removeItem(STORAGE_KEY_AUTH_WINDOW_RECORD);
  }
  MMKV.removeItem(STORAGE_KEY_MOVE_RECORD);
  setStorageKeyAlias(move.to);
  // A move carried on from an earlier start may be for a choice the holder has changed since
  // (the wallet kept working while it was unfinished): check the saved choice once more.
  if (resumed) {
    await makeStorageKeyFollowUnlockChoice({newAlias});
  }
}

/**
 * A key record that points at a key the data isn't under: the records survive a fresh start of
 * the wallet (see Storage.clear), so a build without them that started over under the first key
 * (installed over one with them, then this one again) left every read failing with the recorded
 * key, and the wallet looked empty. When the recorded key can't open the settings but the first
 * key can, the data is under the first key: the records go back to it, and the move below takes
 * it from there. Nothing is moved or deleted here, and a wallet whose settings the recorded key
 * opens is left alone.
 *
 * An unfinished move recorded from such a stale key can't finish either (nothing is under its
 * `from`), so it is dropped too, but only when neither its `from` nor its `to` opens the settings:
 * during a real move they are always under one of the two.
 */
async function dropStaleKeyRecord() {
  const recorded = MMKV.getString(STORAGE_KEY_ALIAS_RECORD);
  const move = readMove();
  const named = [recorded, move?.from, move?.to].filter(
    (alias): alias is string => !!alias,
  );
  // No record, or one that names the first key: the data is where the records say.
  if (!recorded || named.includes(ENCRYPTION_ID)) {
    return;
  }
  const candidates = [...new Set(named)];
  const encryptedSettings = await storedSettings();
  if (encryptedSettings === undefined) {
    return;
  }
  for (const alias of candidates) {
    if ((await decryptIfThisKey(encryptedSettings, alias)) !== undefined) {
      return;
    }
  }
  if (
    (await decryptIfThisKey(encryptedSettings, ENCRYPTION_ID)) === undefined
  ) {
    return;
  }
  console.warn(
    `[storage key] The data is under ${ENCRYPTION_ID}, not the recorded ${candidates.join(
      ', ',
    )}: using it`,
  );
  setStringVerified(STORAGE_KEY_ALIAS_RECORD, ENCRYPTION_ID);
  MMKV.removeItem(STORAGE_KEY_BINDING_RECORD);
  MMKV.removeItem(STORAGE_KEY_MOVE_RECORD);
  setStorageKeyAlias(ENCRYPTION_ID);
}

/** The settings' encryptedData as stored; undefined when there are none. */
async function storedSettings(): Promise<string | undefined> {
  const stored = await MMKV.getItem(SETTINGS_STORE_KEY);
  if (typeof stored !== 'string' || !stored) {
    return undefined;
  }
  try {
    const {encryptedData} = JSON.parse(stored);
    return typeof encryptedData === 'string' ? encryptedData : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the storage key is known to match this unlock choice already. */
export function storageKeyMatches(biometricUnlock: boolean): boolean {
  return keyIsUpToDate(biometricUnlock ? 'biometric' : 'none');
}

/**
 * Whether the key in use is the one this choice wants: the same binding and, when it needs the
 * fingerprint, the current window. A key without the fingerprint has no window to run out.
 */
function keyIsUpToDate(wanted: StorageKeyBinding): boolean {
  if (MMKV.getString(STORAGE_KEY_BINDING_RECORD) !== wanted) {
    return false;
  }
  return wanted === 'none' || keyHasCurrentWindow();
}

/**
 * Whether the window on record is the current one and belongs to the key in use. A build without
 * the record (installed over this one) can make a new 5-minute key and leave the old record
 * behind; tied to its alias, that record no longer vouches for the new key.
 */
function keyHasCurrentWindow(): boolean {
  try {
    const record = JSON.parse(
      MMKV.getString(STORAGE_KEY_AUTH_WINDOW_RECORD) || 'null',
    );
    return (
      record?.window === STORAGE_KEY_AUTH_WINDOW &&
      record?.alias === MMKV.getString(STORAGE_KEY_ALIAS_RECORD)
    );
  } catch {
    // An older plain-number record has no alias: treat the key as not up to date.
    return false;
  }
}

/** The passcode (as stored, hashed) in the saved auth record; undefined if none is saved. */
export async function savedPasscode(): Promise<string | undefined> {
  const stored = await MMKV.getItem('auth');
  if (typeof stored !== 'string' || !stored) {
    return undefined;
  }
  const auth = await decryptIfThisKey(stored, storageKeyAlias());
  if (auth === undefined) {
    return undefined;
  }
  const passcode = JSON.parse(auth)?.passcode;
  return typeof passcode === 'string' && passcode ? passcode : undefined;
}

/** The unlock the holder chose, from the stored settings; undefined before any is stored. */
export async function wantedBinding(): Promise<StorageKeyBinding | undefined> {
  const stored = await MMKV.getItem(SETTINGS_STORE_KEY);
  if (!stored) {
    return undefined;
  }
  const {encryptedData} = JSON.parse(stored);
  if (typeof encryptedData !== 'string') {
    return undefined;
  }
  const settings = await decryptIfThisKey(
    encryptedData,
    MMKV.getString(STORAGE_KEY_ALIAS_RECORD) || ENCRYPTION_ID,
  );
  if (settings === undefined) {
    return undefined;
  }
  return JSON.parse(settings).isBiometricUnlockEnabled ? 'biometric' : 'none';
}

async function moveEverything({from, to}: Move) {
  const keys: string[] = await MMKV.indexer.strings.getKeys();
  for (const key of keys) {
    if (
      STORAGE_KEY_RECORDS.includes(key) ||
      key === SHOW_FACE_AUTH_CONSENT_SHARE_FLOW
    ) {
      continue;
    }
    if (VCMetadata.isVCKey(key)) {
      await Storage.moveVcToKey(key, from, to);
    } else if (key === SETTINGS_STORE_KEY) {
      await moveSettings(from, to);
    } else {
      const value = await MMKV.getItem(key);
      const moved = value ? await encryptedWith(value, from, to) : undefined;
      if (moved !== undefined) {
        await setItemVerified(key, moved);
      }
    }
  }
}

/** The settings are stored as {appId, encryptedData}: only encryptedData moves. */
async function moveSettings(from: string, to: string) {
  const stored = await MMKV.getItem(SETTINGS_STORE_KEY);
  if (!stored) {
    return;
  }
  const settings = JSON.parse(stored);
  if (typeof settings.encryptedData !== 'string') {
    return;
  }
  const moved = await encryptedWith(settings.encryptedData, from, to);
  if (moved !== undefined) {
    await setItemVerified(
      SETTINGS_STORE_KEY,
      JSON.stringify({...settings, encryptedData: moved}),
    );
  }
}

/**
 * `value` encrypted again with `to`, or undefined when there's nothing to do: already under `to`,
 * or not encrypted at all (plain values kept in MMKV by other parts of the app).
 */
async function encryptedWith(
  value: string,
  from: string,
  to: string,
): Promise<string | undefined> {
  const plain = await decryptIfThisKey(value, from);
  if (plain === undefined) {
    return undefined;
  }
  return encryptJson('', plain, to);
}

function readMove(): Move | undefined {
  const record = MMKV.getString(STORAGE_KEY_MOVE_RECORD);
  if (!record) {
    return undefined;
  }
  try {
    return JSON.parse(record);
  } catch {
    MMKV.removeItem(STORAGE_KEY_MOVE_RECORD);
    return undefined;
  }
}
