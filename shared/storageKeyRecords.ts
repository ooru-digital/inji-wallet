/**
 * Plain (unencrypted) records about the storage key, kept in MMKV next to the data it protects.
 * They name keys and choices only, nothing secret.
 */
/** The alias of the storage key in use; absent for wallets from before the move existed. */
export const STORAGE_KEY_ALIAS_RECORD = 'storage.keyAlias';
/** 'biometric' or 'none': whether that key needs the fingerprint; absent when not known. */
export const STORAGE_KEY_BINDING_RECORD = 'storage.keyBinding';
/**
 * How long, in seconds, the key stays usable after the holder's last fingerprint (or phone
 * unlock), as JSON {alias, window}: the window belongs to the key with that alias only, so a key
 * made later by a build that doesn't write this record isn't mistaken for it. Absent for keys made
 * before it was recorded, which had 5 minutes.
 */
export const STORAGE_KEY_AUTH_WINDOW_RECORD = 'storage.keyAuthWindow';
/**
 * An unfinished move to a new key, as JSON {from, to, binding, window}; resumed at the next
 * start. Moves recorded before `window` existed have none.
 */
export const STORAGE_KEY_MOVE_RECORD = 'storage.keyMove';

/**
 * The window a fingerprint-bound storage key is made with. It used to be 5 minutes, so after 5
 * minutes in the app the next read or write of the cards asked for the fingerprint again, while
 * the holder was using the wallet (credflow-api#5859). The wallet's own lock now decides when to
 * ask again: at start, and after the Auto-lock time away; the key no longer runs out under it.
 *
 * Intended trade-off: Auto-lock is "never" unless the holder turns it on, so with default settings
 * a fingerprint user isn't asked again on coming back from the background, only at the next
 * start. That is what #5859 asks for. The holder can set an Auto-lock time in Settings.
 */
export const STORAGE_KEY_AUTH_WINDOW = 24 * 60 * 60;

export const STORAGE_KEY_RECORDS = [
  STORAGE_KEY_ALIAS_RECORD,
  STORAGE_KEY_BINDING_RECORD,
  STORAGE_KEY_AUTH_WINDOW_RECORD,
  STORAGE_KEY_MOVE_RECORD,
];

export type StorageKeyBinding = 'biometric' | 'none';
