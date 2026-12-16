/**
 * Plain (unencrypted) records about the storage key, kept in MMKV next to the data it protects.
 * They name keys and choices only, nothing secret.
 */
/** The alias of the storage key in use; absent for wallets from before the move existed. */
export const STORAGE_KEY_ALIAS_RECORD = 'storage.keyAlias';
/** 'biometric' or 'none': whether that key needs the fingerprint; absent when not known. */
export const STORAGE_KEY_BINDING_RECORD = 'storage.keyBinding';
/** An unfinished move to a new key, as JSON {from, to, binding}; resumed at the next start. */
export const STORAGE_KEY_MOVE_RECORD = 'storage.keyMove';

export const STORAGE_KEY_RECORDS = [
  STORAGE_KEY_ALIAS_RECORD,
  STORAGE_KEY_BINDING_RECORD,
  STORAGE_KEY_MOVE_RECORD,
];

export type StorageKeyBinding = 'biometric' | 'none';
