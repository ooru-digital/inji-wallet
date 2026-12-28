const mockValues = new Map<string, string>();
const mockFiles = new Map<string, string>();
const mockFail = {moveFile: false, dropWritesTo: '' as string};
const mockPlatform = {ios: false};

jest.mock('react-native-mmkv-storage', () => ({
  MMKVLoader: class {
    initialize() {
      return {
        getItem: async (key: string) => mockValues.get(key) ?? null,
        setItem: async (key: string, value: string) => {
          // A write the native side lost, though the library reports it done.
          if (key !== mockFail.dropWritesTo) {
            mockValues.set(key, value);
          }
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
  isAndroid: () => !mockPlatform.ios,
  isIOS: () => mockPlatform.ios,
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
import {makeStorageKeyFollowUnlockChoice as moveStorageKey} from './storageKeyMove';
import {decryptIfThisKey} from './storage';

// Each move gets a fresh alias; the tests name them in order.
let mockAliases: string[] = [];
const makeStorageKeyFollowUnlockChoice = () =>
  moveStorageKey({newAlias: () => mockAliases.shift()!});

// The window new storage keys get (STORAGE_KEY_AUTH_WINDOW): 24 hours, not the old 5 minutes.
const WINDOW = 24 * 60 * 60;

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
    mockFail.dropWritesTo = '';
    mockPlatform.ios = false;
    mockAliases = ['B', 'C'];
    mockAlias.current = 'A';
    mockAlias.fallback = undefined;
    generateKey = jest.fn().mockResolvedValue(true);
    keystore.generateKey = generateKey;
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('moves a passcode holder to a key without the fingerprint, once', async () => {
    oldWallet(false);
    await makeStorageKeyFollowUnlockChoice();

    expect(generateKey).toHaveBeenCalledWith('B', false, WINDOW);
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

    expect(generateKey).toHaveBeenCalledWith('B', true, WINDOW);
    expectEverythingUnder('B');
    expect(mockValues.get('storage.keyBinding')).toBe('biometric');
  });

  // CodeRabbit on #120: iOS keeps an existing key when asked to make one under the same alias, so
  // moving back to the first alias could keep its fingerprint requirement.
  it('moves to a new key, never an earlier alias, when the choice changes back', async () => {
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

    expect(generateKey).toHaveBeenLastCalledWith('C', false, WINDOW);
    expectEverythingUnder('C');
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

  // CodeRabbit on #120: the storage library reports a lost write as done.
  it('stops, keeping the old key in use, when a moved value does not stick', async () => {
    oldWallet(false);
    mockFail.dropWritesTo = 'myVCs';

    await expect(makeStorageKeyFollowUnlockChoice()).rejects.toThrow(
      'did not stick',
    );

    expect(mockValues.get('myVCs')).toBe('A(["card-1"])');
    expect(mockValues.has('storage.keyAlias')).toBe(false);
    expect(mockValues.get('storage.keyMove')).toBeDefined();
  });

  it("keeps a card on the old key when its new HMAC doesn't stick", async () => {
    oldWallet(false);
    const card = mockFiles.get(CARD_FILE);
    mockFail.dropWritesTo = CARD;

    await expect(makeStorageKeyFollowUnlockChoice()).rejects.toThrow(
      'did not stick',
    );

    expect(mockFiles.get(CARD_FILE)).toBe(card);
    expect(mockValues.get(CARD)).toBe(`A(hmac(${card}))`);
    expect(mockFiles.has(`${CARD_FILE}.tmp`)).toBe(false);
  });

  // CodeRabbit on #120: iOS's decrypt crashes the app on a value that isn't base64.
  it('never hands a plain value to the keystore on iOS', async () => {
    mockPlatform.ios = true;
    const cryptoUtil = jest.requireMock('./cryptoutil/cryptoUtil');
    const decrypt = cryptoUtil.decryptJson;
    const seen: string[] = [];
    cryptoUtil.decryptJson = async (k: string, d: string, a?: string) => {
      seen.push(d);
      return decrypt(k, d, a);
    };
    try {
      await expect(
        decryptIfThisKey('{"svg":"<svg/>"}', 'A'),
      ).resolves.toBeUndefined();
      await expect(decryptIfThisKey('QUJDRA==', 'A')).resolves.toBeUndefined();
      expect(seen).toEqual(['QUJDRA==']);
    } finally {
      cryptoUtil.decryptJson = decrypt;
    }
  });

  // CodeRabbit on #120: a move resumed after a failure can be for a choice changed since.
  it('moves again after a resumed move when the choice changed meanwhile', async () => {
    oldWallet(false);
    mockFail.moveFile = true;
    await expect(makeStorageKeyFollowUnlockChoice()).rejects.toThrow();
    // Meanwhile the holder turned biometric unlock on; the setting was saved with the old key.
    mockValues.set(
      'settings',
      JSON.stringify({
        appId: 'app-1',
        encryptedData: 'A({"isBiometricUnlockEnabled":true})',
      }),
    );
    mockFail.moveFile = false;

    await makeStorageKeyFollowUnlockChoice();

    expect(generateKey).toHaveBeenNthCalledWith(1, 'B', false, WINDOW);
    expect(generateKey).toHaveBeenNthCalledWith(2, 'C', true, WINDOW);
    expect(mockValues.get('storage.keyAlias')).toBe('C');
    expect(mockValues.get('storage.keyBinding')).toBe('biometric');
    expect(mockValues.get('myVCs')).toBe('C(["card-1"])');
  });
  // Found on a phone: a build with these records, then one without them that started over under
  // the first key (keeping the records), then this one again: every read failed and the wallet
  // looked empty.
  it('goes back to the first key when the recorded key no longer holds the data', async () => {
    oldWallet(true);
    mockValues.set('storage.keyAlias', 'OLD');
    mockValues.set('storage.keyBinding', 'none');
    mockAlias.current = 'OLD';

    await makeStorageKeyFollowUnlockChoice();

    // The data was found under A, then moved to a key that follows the choice, as usual.
    expect(generateKey).toHaveBeenCalledTimes(1);
    expect(generateKey).toHaveBeenCalledWith('B', true, WINDOW);
    expectEverythingUnder('B');
    expect(mockValues.get('storage.keyAlias')).toBe('B');
    expect(mockValues.get('storage.keyBinding')).toBe('biometric');
  });

  it('keeps the recorded key when it opens the data', async () => {
    oldWallet(false);
    mockValues.set('storage.keyAlias', 'A');
    mockValues.set('storage.keyBinding', 'none');
    // Data is under A and the record says A: nothing to recover, nothing to move.
    await makeStorageKeyFollowUnlockChoice();
    expect(generateKey).not.toHaveBeenCalled();
    expect(mockValues.get('storage.keyAlias')).toBe('A');
  });

  it("doesn't touch the records when neither key opens the settings", async () => {
    mockValues.set(
      'settings',
      JSON.stringify({
        appId: 'app-1',
        encryptedData: 'Z({"isBiometricUnlockEnabled":true})',
      }),
    );
    mockValues.set('storage.keyAlias', 'OLD');
    mockValues.set('storage.keyBinding', 'biometric');
    mockAlias.current = 'OLD';

    await makeStorageKeyFollowUnlockChoice();

    expect(generateKey).not.toHaveBeenCalled();
    expect(mockValues.get('storage.keyAlias')).toBe('OLD');
    expect(mockValues.get('storage.keyBinding')).toBe('biometric');
  });
  // Found on the same phone: a run that started a move from the stale key (before the check
  // existed) left it unfinished; every later start resumed it and failed before the check ran.
  it('drops an unfinished move from a stale key when the data is under the first key', async () => {
    oldWallet(true);
    mockValues.set('storage.keyAlias', 'OLD');
    mockValues.set('storage.keyBinding', 'biometric');
    mockValues.set(
      'storage.keyMove',
      JSON.stringify({from: 'OLD', to: 'STUCK', binding: 'biometric'}),
    );
    mockAlias.current = 'OLD';
    mockAlias.fallback = 'STUCK';

    await makeStorageKeyFollowUnlockChoice();

    expect(generateKey).toHaveBeenCalledTimes(1);
    expect(generateKey).toHaveBeenCalledWith('B', true, WINDOW);
    expectEverythingUnder('B');
    expect(mockValues.get('storage.keyAlias')).toBe('B');
    expect(mockValues.has('storage.keyMove')).toBe(false);
  });

  it('keeps a real unfinished move, whose new key already holds the settings', async () => {
    // A move from OLD to B, interrupted after the settings moved: they are under B.
    mockValues.set('storage.keyAlias', 'OLD');
    mockValues.set('storage.keyBinding', 'biometric');
    mockValues.set(
      'settings',
      JSON.stringify({
        appId: 'app-1',
        encryptedData: 'B({"isBiometricUnlockEnabled":false})',
      }),
    );
    mockValues.set('myVCs', 'OLD(["card-1"])');
    mockValues.set(
      'storage.keyMove',
      JSON.stringify({from: 'OLD', to: 'B', binding: 'none'}),
    );
    mockAlias.current = 'OLD';
    mockAlias.fallback = 'B';

    await makeStorageKeyFollowUnlockChoice();

    // Carried on to B, never sent back to A.
    expect(generateKey).not.toHaveBeenCalled();
    expect(mockValues.get('myVCs')).toBe('B(["card-1"])');
    expect(mockValues.get('storage.keyAlias')).toBe('B');
    expect(mockValues.has('storage.keyMove')).toBe(false);
  });
  // credflow-api#5859: a fingerprint key with the old 5-minute window asked for the fingerprint
  // again after 5 minutes in the app. It moves once to a key with the long window.
  it('moves a fingerprint key made with the old 5-minute window to one with the long window', async () => {
    oldWallet(true);
    mockValues.set('storage.keyAlias', 'A');
    mockValues.set('storage.keyBinding', 'biometric');

    await makeStorageKeyFollowUnlockChoice();

    expect(generateKey).toHaveBeenCalledTimes(1);
    expect(generateKey).toHaveBeenCalledWith('B', true, WINDOW);
    expectEverythingUnder('B');
    expect(mockValues.get('storage.keyBinding')).toBe('biometric');
    expect(JSON.parse(mockValues.get('storage.keyAuthWindow')!)).toEqual({
      alias: 'B',
      window: WINDOW,
    });

    // The next start finds it up to date.
    await makeStorageKeyFollowUnlockChoice();
    expect(generateKey).toHaveBeenCalledTimes(1);
  });

  // Akshay on #129: a build without the window record (installed over this one) can make a new
  // 5-minute key and leave the record behind. Tied to its alias, it no longer passes for that key.
  it('moves again when the window on record belongs to another key', async () => {
    oldWallet(true);
    mockValues.set('storage.keyAlias', 'A');
    mockValues.set('storage.keyBinding', 'biometric');
    mockValues.set(
      'storage.keyAuthWindow',
      JSON.stringify({alias: 'OLD', window: WINDOW}),
    );

    await makeStorageKeyFollowUnlockChoice();

    expect(generateKey).toHaveBeenCalledWith('B', true, WINDOW);
    expectEverythingUnder('B');
  });

  it('leaves a passcode key alone: without the fingerprint it has no window to run out', async () => {
    oldWallet(false);
    mockValues.set('storage.keyAlias', 'A');
    mockValues.set('storage.keyBinding', 'none');

    await makeStorageKeyFollowUnlockChoice();

    expect(generateKey).not.toHaveBeenCalled();
    expect(mockValues.get('myVCs')).toBe('A(["card-1"])');
  });

  it('finishes a move recorded before the window existed, then moves to the long window', async () => {
    oldWallet(true);
    // An unfinished move from the earlier version, to a fingerprint key with 5 minutes. New
    // aliases are unique in the app; here the next one is C.
    mockAliases = ['C'];
    mockAlias.fallback = 'B';
    mockValues.set(
      'storage.keyMove',
      JSON.stringify({from: 'A', to: 'B', binding: 'biometric'}),
    );

    await makeStorageKeyFollowUnlockChoice();

    expect(generateKey).toHaveBeenCalledTimes(1);
    expect(generateKey).toHaveBeenCalledWith('C', true, WINDOW);
    expectEverythingUnder('C');
    expect(mockValues.get('storage.keyAlias')).toBe('C');
    expect(JSON.parse(mockValues.get('storage.keyAuthWindow')!)).toEqual({
      alias: 'C',
      window: WINDOW,
    });
    expect(mockValues.has('storage.keyMove')).toBe(false);
  });
});
