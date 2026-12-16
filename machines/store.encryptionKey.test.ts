// The shared jest setup replaces the store with a stub; this test needs the real machine.
jest.unmock('./store');

jest.mock('../shared/cryptoutil/cryptoUtil', () => ({
  isHardwareKeystoreExists: true,
  AUTH_TIMEOUT: 300,
  ENCRYPTION_ID: 'enc',
  HMAC_ALIAS: 'hmac',
}));
jest.mock('../shared/storage', () => ({
  __esModule: true,
  default: {},
  MMKV: {},
}));
jest.mock('../shared/VCMetadata', () => ({VCMetadata: class {}}));
const mockRecordFirstStorageKey = jest.fn();
jest.mock('../shared/storageKeyMove', () => ({
  loadStorageKeyAlias: jest.fn(),
  makeStorageKeyFollowUnlockChoice: jest.fn(),
  recordFirstStorageKey: () => mockRecordFirstStorageKey(),
}));
jest.mock('../shared/fileStorage', () => ({isVCStorageInitialised: jest.fn()}));
jest.mock('../shared/telemetry/TelemetryUtils', () => ({
  getErrorEventData: jest.fn(),
  sendErrorEvent: jest.fn(),
}));

import {NativeModules} from 'react-native';
import {storeMachine} from './store';

// A holder who chose a passcode was asked for the phone's fingerprint at every start, because
// the storage key was tied to it whenever the phone had one enrolled.
describe('store: storage key', () => {
  const module = NativeModules.RNSecureKeystoreModule as Record<string, any>;
  let originals: Record<string, any>;
  beforeEach(() => {
    originals = {...module};
  });
  // The module is shared by every test in this Jest worker: put its methods back.
  afterEach(() => {
    Object.keys(module).forEach(key => delete module[key]);
    Object.assign(module, originals);
  });

  it("is not tied to the phone's fingerprint before the holder chooses", async () => {
    const keystore = {
      hasBiometricsEnabled: jest.fn().mockResolvedValue(true),
      generateKey: jest.fn().mockResolvedValue(undefined),
      generateHmacshaKey: jest.fn().mockResolvedValue(undefined),
    };
    // The store reads the module once when it loads, so its methods are swapped in place.
    Object.assign(NativeModules.RNSecureKeystoreModule, keystore);
    const service = (storeMachine.options.services as any)
      .generateEncryptionKey;
    const events: any[] = [];
    // Called as the machine calls it: with its context and the event that started it.
    await service(
      {},
      {type: 'KEY_NOT_FOUND'},
    )((event: any) => events.push(event));
    expect(keystore.generateKey).toHaveBeenCalledWith('enc', false, 300);
    // Recorded as not tied, so the next start can move it if the holder picks biometric unlock.
    expect(mockRecordFirstStorageKey).toHaveBeenCalled();
    expect(events.map(e => e.type)).toContain('KEY_RECEIVED');
  });
});
