// credflow-api#5900: a stored card list that can't be opened was read as an empty list, so the
// wallet showed "No cards yet" with every card still stored, and adding a card saved a list of
// just that card over the real one.

// The shared jest setup replaces the store with a stub; this test needs the real functions.
jest.unmock('./store');

const mockStored = new Map<string, string>();

jest.mock('../shared/cryptoutil/cryptoUtil', () => ({
  isHardwareKeystoreExists: false,
  AUTH_TIMEOUT: 300,
  ENCRYPTION_ID: 'enc',
  HMAC_ALIAS: 'hmac',
  encryptJson: async (_key: string, data: string) => data,
  // A value the key in use can't open, as when the phone's keystore refuses it.
  decryptJson: async (_key: string, data: string) => {
    if (data.startsWith('LOCKED')) {
      throw new Error('Action Failed after biometric auth success');
    }
    return data;
  },
}));
jest.mock('../shared/storage', () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockStored.get(key) ?? null,
    setItem: async (key: string, data: string) => {
      mockStored.set(key, data);
    },
    removeItem: async (key: string) => {
      mockStored.delete(key);
    },
  },
  MMKV: {removeItem: jest.fn()},
}));
jest.mock('../shared/VCMetadata', () => ({
  VCMetadata: class {
    id = '';
    constructor(metadata: object) {
      Object.assign(this, metadata);
    }
    static fromVC(metadata: object) {
      return new this(metadata);
    }
    static isVCKey(key: string) {
      return key.startsWith('VC_');
    }
    getVcKey() {
      return `VC_${this.id}`;
    }
  },
}));
jest.mock('../shared/fileStorage', () => ({isVCStorageInitialised: jest.fn()}));
const mockReportError = jest.fn();
jest.mock('../shared/crashlytics', () => ({
  reportError: (...args: unknown[]) => mockReportError(...args),
}));
jest.mock('../shared/telemetry/TelemetryUtils', () => ({
  getErrorEventData: jest.fn(),
  sendErrorEvent: jest.fn(),
}));

import {
  STORED_LIST_UNREADABLE,
  getItem,
  getVCsData,
  prependItem,
} from './store';

describe('a stored card list that cannot be opened', () => {
  beforeEach(() => {
    mockStored.clear();
    mockReportError.mockClear();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('is an error, not an empty wallet', async () => {
    mockStored.set('myVCs', 'LOCKED[{"id":"card-1"}]');

    await expect(getVCsData('myVCs', 'key')).rejects.toThrow(
      STORED_LIST_UNREADABLE,
    );
    // Reported, so it can be seen from a tester's phone.
    expect(mockReportError).toHaveBeenCalledWith(
      expect.any(Error),
      'Card list could not be opened: myVCs',
    );
  });

  it('is never overwritten by a new card', async () => {
    mockStored.set('myVCs', 'LOCKED[{"id":"card-1"},{"id":"card-2"}]');

    await expect(prependItem('myVCs', {id: 'new'}, 'key')).rejects.toThrow(
      STORED_LIST_UNREADABLE,
    );
    expect(mockStored.get('myVCs')).toBe(
      'LOCKED[{"id":"card-1"},{"id":"card-2"}]',
    );
  });

  it('also covers the list of received cards', async () => {
    mockStored.set('receivedVCs', 'LOCKED[]');

    await expect(getItem('receivedVCs', [], 'key')).rejects.toThrow(
      STORED_LIST_UNREADABLE,
    );
  });

  it('leaves other values as before: their default when unreadable', async () => {
    mockStored.set('someSetting', 'LOCKED{}');

    await expect(getItem('someSetting', 'fallback', 'key')).resolves.toBe(
      'fallback',
    );
  });

  it('still reads a missing card list as empty, and adds to a readable one', async () => {
    await expect(getItem('myVCs', [], 'key')).resolves.toEqual([]);

    mockStored.set('myVCs', JSON.stringify([{id: 'card-1'}]));
    await prependItem('myVCs', {id: 'new'}, 'key');
    expect(JSON.parse(mockStored.get('myVCs')!)).toEqual([
      {id: 'new'},
      {id: 'card-1'},
    ]);
  });
});
