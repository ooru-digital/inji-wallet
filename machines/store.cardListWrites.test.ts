import {createMachine, interpret, send} from 'xstate';

// Akshay on #131: a card update saved the card list machine's whole in-memory list. If a new
// card's save (PREPEND) was still in flight, that list didn't have it yet, and the new card could
// drop out of the stored list. Card updates now replace just that card (UPDATE_IN_LIST), and the
// store runs writes to a card list one at a time.

// The shared jest setup replaces the store with a stub; this test needs the real machine.
jest.unmock('./store');

const mockStored = new Map<string, string>();
// Storage answers after a moment, as the phone's does, so overlapping writes really overlap.
const later = () => new Promise(resolve => setTimeout(resolve, 5));

jest.mock('../shared/cryptoutil/cryptoUtil', () => ({
  isHardwareKeystoreExists: true,
  AUTH_TIMEOUT: 300,
  ENCRYPTION_ID: 'enc',
  HMAC_ALIAS: 'hmac',
  encryptJson: async (_key: string, data: string) => data,
  decryptJson: async (_key: string, data: string) => data,
}));
jest.mock('../shared/storage', () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => {
      await later();
      return mockStored.get(key) ?? null;
    },
    setItem: async (key: string, data: string) => {
      await later();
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
    isPinned = false;
    constructor(metadata: object = {}) {
      Object.assign(this, metadata);
    }
    static fromVcMetadataString(metadata: string | object) {
      return new this(
        typeof metadata === 'string' ? JSON.parse(metadata) : metadata,
      );
    }
    static fromVC(metadata: object) {
      return new this(metadata);
    }
    static isVCKey(key: string) {
      return key.startsWith('VC_');
    }
    getVcKey() {
      return `VC_${(this as any).id}`;
    }
  },
}));
jest.mock('../shared/fileStorage', () => ({isVCStorageInitialised: jest.fn()}));
jest.mock('../shared/crashlytics', () => ({reportError: jest.fn()}));
jest.mock('../shared/telemetry/TelemetryUtils', () => ({
  getErrorEventData: jest.fn(),
  sendErrorEvent: jest.fn(),
}));

import {storeMachine, StoreEvents, updateInList} from './store';

const stored = () => JSON.parse(mockStored.get('myVCs')!);
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
// Waits for a condition instead of a fixed time, which a slow machine can outrun.
const until = async (done: () => boolean, timeoutMs = 10000) => {
  const start = Date.now();
  while (!done()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting');
    await wait(10);
  }
};

describe('updateInList', () => {
  beforeEach(() => mockStored.clear());

  it('replaces only that card, in place, keeping the others', async () => {
    mockStored.set(
      'myVCs',
      JSON.stringify([{id: 'new'}, {id: 'card-1'}, {id: 'card-2'}]),
    );
    await updateInList('myVCs', {id: 'card-1', status: 'revoked'}, 'key');
    expect(stored()).toEqual([
      {id: 'new'},
      {id: 'card-1', isPinned: false, status: 'revoked'},
      {id: 'card-2'},
    ]);
  });

  it('unpins the other cards when this one is pinned', async () => {
    mockStored.set(
      'myVCs',
      JSON.stringify([{id: 'card-1'}, {id: 'card-2', isPinned: true}]),
    );
    await updateInList('myVCs', {id: 'card-1', isPinned: true}, 'key');
    expect(stored()).toEqual([
      {id: 'card-1', isPinned: true},
      {id: 'card-2', isPinned: false},
    ]);
  });
});

describe('store: writes to a card list', () => {
  it('keeps a new card when a card update is saved while it is being added', async () => {
    mockStored.clear();
    mockStored.set('myVCs', JSON.stringify([{id: 'card-1'}]));
    const machine = storeMachine.withConfig({
      services: {
        checkFreshInstall: () => Promise.resolve('data'),
        hasEncryptionKey: () => callback => {
          setTimeout(() => callback(StoreEvents.READY()), 0);
        },
      },
    });
    const answers: string[] = [];
    const parent = interpret(
      createMachine({
        predictableActionArguments: true,
        invoke: {id: 'store', src: machine},
        on: {
          ASK: {actions: send((_, e: any) => e.request, {to: 'store'})},
          STORE_RESPONSE: {actions: () => answers.push('response')},
          STORE_ERROR: {actions: () => answers.push('error')},
        },
      }),
    ).start();
    const store = parent.children.get('store') as any;
    await until(() => store.getSnapshot().matches('ready'));

    // Sent back to back: both would read [card-1] if they ran at once.
    parent.send({
      type: 'ASK',
      request: StoreEvents.PREPEND('myVCs', {id: 'new'}),
    });
    parent.send({
      type: 'ASK',
      request: StoreEvents.UPDATE_IN_LIST('myVCs', {
        id: 'card-1',
        status: 'valid',
      }),
    });
    await until(() => answers.length === 2);

    expect(answers).toEqual(['response', 'response']);
    expect(stored().map((card: {id: string}) => card.id)).toEqual([
      'new',
      'card-1',
    ]);
    expect(stored()[1].status).toBe('valid');
    parent.stop();
  });
});
