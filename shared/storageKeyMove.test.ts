const mockValues = new Map<string, string>();
const mockFiles = new Map<string, string>();
const mockFail = {moveFile: false};

jest.mock('react-native-mmkv-storage', () => ({
  MMKVLoader: class {
    initialize() {
      return {
        getItem: async (key: string) => mockValues.get(key) ?? null,
        setItem: async (key: string, value: string) => {
          mockValues.set(key, value);
        },
        getString: (key: string) => mockValues.get(key),
        setString: (key: string, value: string) => mockValues.set(key, value),
        removeItem: (key: string) => mockValues.delete(key),
        indexer: {strings: {getKeys: async () => [...mockValues.keys()]}},
      };
    }
  },
}));

jest.mock('./fileStorage', () => {
  const getFilePath = (key: string) => `/vc/${key}.txt`;
  return {
    __esModule: true,
    default: {
      createDirectory: async () => undefined,
      writeFile: async (path: string, data: string) => {
        mockFiles.set(path, data);
      },
      readFile: async (path: string) => mockFiles.get(path),
      exists: async (path: string) => mockFiles.has(path),
      removeItem: async (path: string) => {
        mockFiles.delete(path);
      },
      removeItemIfExist: async (path: string) => mockFiles.delete(path),
      moveFile: async (from: string, to: string) => {
        if (mockFail.moveFile) {
          throw new Error('killed while moving the file');
        }
        mockFiles.set(to, mockFiles.get(from)!);
        mockFiles.delete(from);
      },
    },
    getFilePath,
    getPendingFilePath: (key: string) => `${getFilePath(key)}.tmp`,
    getDirectorySize: async () => 0,
    vcDirectoryPath: '/vc',
  };
});

// A keystore where each key opens only what it encrypted: "A(...)" needs key A.
const mockAlias = {current: 'A', fallback: undefined as string | undefined};
jest.mock('./cryptoutil/cryptoUtil', () => ({
  isHardwareKeystoreExists: false,
  AUTH_TIMEOUT: 300,
  ENCRYPTION_ID: 'A',
  STORAGE_KEY_ALIASES: ['A', 'B'],
  HMAC_ALIAS: 'hmac',
  hmacSHA: (_key: string, data: string) => `hmac(${data})`,
  storageKeyAlias: () => mockAlias.current,
  setStorageKeyAlias: (alias: string, fallback?: string) => {
    mockAlias.current = alias;
    mockAlias.fallback = fallback;
  },
  encryptJson: async (_key: string, data: string, alias?: string) =>
    `${alias ?? mockAlias.current}(${data})`,
  decryptJson: async (_key: string, data: string, alias?: string) => {
    const key = alias ?? mockAlias.current;
    if (!data.startsWith(`${key}(`)) {
      throw new Error('Tag mismatch');
    }
    return data.slice(key.length + 1, -1);
  },
}));

jest.mock('./constants', () => ({
  androidVersion: 33,
  API_CACHED_STORAGE_KEYS: {fetchIssuerWellknownConfig: () => 'wellknown_'},
  BIOMETRIC_CANCELLED: 'User has cancelled biometric',
  ENOENT: 'No such file or directory',
  isAndroid: () => true,
  isIOS: () => false,
  SETTINGS_STORE_KEY: 'settings',
  SHOW_FACE_AUTH_CONSENT_SHARE_FLOW: 'showFaceAuthConsent',
}));
jest.mock('./VCMetadata', () => ({
  VCMetadata: {isVCKey: (key: string) => /^VC_[a-zA-Z0-9_-]+$/.test(key)},
}));
jest.mock('./api', () => jest.fn());
jest.mock('./backupUtils/backupData', () => ({exportData: jest.fn()}));
jest.mock('./backupUtils/restoreData', () => ({loadBackupData: jest.fn()}));
jest.mock('./GlobalVariables', () => ({__AppId: {setValue: jest.fn()}}));
jest.mock('./telemetry/TelemetryUtils', () => ({
  getErrorEventData: jest.fn(),
  sendErrorEvent: jest.fn(),
}));

import {NativeModules} from 'react-native';
import {makeStorageKeyFollowUnlockChoice} from './storageKeyMove';

const CARD = 'VC_card-1';
const CARD_FILE = `/vc/${CARD}.txt`;

/** A wallet from before the move: everything under key A, no records. */
function oldWallet(biometricUnlock: boolean) {
  mockValues.set(
    'settings',
    JSON.stringify({
      appId: 'app-1',
      encryptedData: `A(${JSON.stringify({
        isBiometricUnlockEnabled: biometricUnlock,
      })})`,
    }),
  );
  mockValues.set('myVCs', 'A(["card-1"])');
  mockValues.set('passcode.failures', '2');
  mockValues.set('showFaceAuthConsent', 'true');
  const card = 'A({"credential":"..."})';
  mockFiles.set(CARD_FILE, card);
  mockValues.set(CARD, `A(hmac(${card}))`);
}

function expectEverythingUnder(key: string) {
  expect(JSON.parse(mockValues.get('settings')!)).toEqual({
    appId: 'app-1',
    encryptedData: expect.stringMatching(new RegExp(`^${key}\\(`)),
  });
  expect(mockValues.get('myVCs')).toBe(`${key}(["card-1"])`);
  const card = mockFiles.get(CARD_FILE)!;
  expect(card).toBe(`${key}({"credential":"..."})`);
  // The HMAC is over the encrypted file, so it is made again for the new file.
  expect(mockValues.get(CARD)).toBe(`${key}(hmac(${card}))`);
  expect(mockFiles.has(`${CARD_FILE}.tmp`)).toBe(false);
  // Plain values are left as they are.
  expect(mockValues.get('passcode.failures')).toBe('2');
  expect(mockValues.get('showFaceAuthConsent')).toBe('true');
}

describe('makeStorageKeyFollowUnlockChoice', () => {
  const keystore = NativeModules.RNSecureKeystoreModule as Record<string, any>;
  let generateKey: jest.Mock;

  beforeEach(() => {
    mockValues.clear();
    mockFiles.clear();
    mockFail.moveFile = false;
    mockAlias.current = 'A';
    mockAlias.fallback = undefined;
    generateKey = jest.fn().mockResolvedValue(true);
    keystore.generateKey = generateKey;
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('moves a passcode holder to a key without the fingerprint, once', async () => {
    oldWallet(false);
    await makeStorageKeyFollowUnlockChoice();

    expect(generateKey).toHaveBeenCalledWith('B', false, 300);
    expectEverythingUnder('B');
    expect(mockValues.get('storage.keyAlias')).toBe('B');
    expect(mockValues.get('storage.keyBinding')).toBe('none');
    expect(mockValues.has('storage.keyMove')).toBe(false);
    expect(mockAlias.current).toBe('B');

    // The next start finds the key already matching the choice.
    await makeStorageKeyFollowUnlockChoice();
    expect(generateKey).toHaveBeenCalledTimes(1);
  });

  it('moves a biometric holder to a key tied to the fingerprint', async () => {
    oldWallet(true);
    await makeStorageKeyFollowUnlockChoice();

    expect(generateKey).toHaveBeenCalledWith('B', true, 300);
    expectEverythingUnder('B');
    expect(mockValues.get('storage.keyBinding')).toBe('biometric');
  });

  it('moves back when the holder changes their choice', async () => {
    oldWallet(true);
    await makeStorageKeyFollowUnlockChoice();
    mockValues.set(
      'settings',
      JSON.stringify({
        appId: 'app-1',
        encryptedData: 'B({"isBiometricUnlockEnabled":false})',
      }),
    );

    await makeStorageKeyFollowUnlockChoice();

    expect(generateKey).toHaveBeenLastCalledWith('A', false, 300);
    expectEverythingUnder('A');
    expect(mockValues.get('storage.keyBinding')).toBe('none');
  });

  it('carries on after an interruption without losing anything', async () => {
    oldWallet(false);
    mockFail.moveFile = true;
    await expect(makeStorageKeyFollowUnlockChoice()).rejects.toThrow(
      'killed while moving the file',
    );
    // Still on the old key, with the move recorded and reads able to try the new one.
    expect(mockValues.get('storage.keyMove')).toBeDefined();
    expect(mockAlias).toEqual({current: 'A', fallback: 'B'});

    mockFail.moveFile = false;
    await makeStorageKeyFollowUnlockChoice();

    // Not made again: that would lose what was already moved.
    expect(generateKey).toHaveBeenCalledTimes(1);
    expectEverythingUnder('B');
    expect(mockValues.has('storage.keyMove')).toBe(false);
  });

  it('does nothing before the holder has chosen', async () => {
    await makeStorageKeyFollowUnlockChoice();
    expect(generateKey).not.toHaveBeenCalled();
  });

  it('stops on a cancelled fingerprint instead of skipping items', async () => {
    oldWallet(false);
    const original = mockValues.get('myVCs');
    mockValues.set('myVCs', 'cancel');
    const cryptoUtil = jest.requireMock('./cryptoutil/cryptoUtil');
    const decrypt = cryptoUtil.decryptJson;
    cryptoUtil.decryptJson = async (k: string, d: string, a?: string) => {
      if (d === 'cancel') {
        throw new Error('User has cancelled biometric');
      }
      return decrypt(k, d, a);
    };
    try {
      await expect(makeStorageKeyFollowUnlockChoice()).rejects.toThrow(
        'cancelled',
      );
      expect(mockValues.get('storage.keyMove')).toBeDefined();
    } finally {
      cryptoUtil.decryptJson = decrypt;
      mockValues.set('myVCs', original!);
    }
  });
});
