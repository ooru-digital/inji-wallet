jest.mock('./cryptoutil/cryptoUtil', () => ({ENCRYPTION_ID: 'storage-key'}));

import {NativeModules} from 'react-native';
import {
  noteStorageLockStateAtStart,
  noteStorageOpened,
  takeStorageUnlockedByFingerprint,
} from './startupUnlock';

const mockIsKeyUnlocked = jest.fn();
NativeModules.RNSecureKeystoreModule = {
  ...(NativeModules.RNSecureKeystoreModule ?? {}),
  isKeyUnlocked: mockIsKeyUnlocked,
};

describe('one unlock at start-up', () => {
  it('counts the storage fingerprint as the unlock when the key needed one', () => {
    mockIsKeyUnlocked.mockReturnValue(false);
    noteStorageLockStateAtStart();
    expect(mockIsKeyUnlocked).toHaveBeenCalledWith('storage-key');
    noteStorageOpened();
    expect(takeStorageUnlockedByFingerprint()).toBe(true);
    // Only once.
    expect(takeStorageUnlockedByFingerprint()).toBe(false);
  });

  it('keeps the wallet lock when the key was still unlocked (no fingerprint given)', () => {
    mockIsKeyUnlocked.mockReturnValue(true);
    noteStorageLockStateAtStart();
    expect(takeStorageUnlockedByFingerprint()).toBe(false);
  });

  it('keeps the wallet lock when the check is unavailable or fails', () => {
    mockIsKeyUnlocked.mockReturnValue(undefined);
    noteStorageLockStateAtStart();
    expect(takeStorageUnlockedByFingerprint()).toBe(false);
    mockIsKeyUnlocked.mockImplementation(() => {
      throw new Error('no module');
    });
    noteStorageLockStateAtStart();
    expect(takeStorageUnlockedByFingerprint()).toBe(false);
  });

  // Review on #110: a cancelled prompt or a failed open must never count as the unlock.
  it('does not count a fingerprint the storage asked for but never got', () => {
    mockIsKeyUnlocked.mockReturnValue(false);
    noteStorageLockStateAtStart();
    expect(takeStorageUnlockedByFingerprint()).toBe(false);
  });
});
