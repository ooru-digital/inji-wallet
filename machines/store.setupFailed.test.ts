import {createMachine, interpret} from 'xstate';
import {NativeModules} from 'react-native';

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
jest.mock('../shared/storageKeyMove', () => ({
  loadStorageKeyAlias: jest.fn(),
  makeStorageKeyFollowUnlockChoice: jest.fn(),
  recordFirstStorageKey: jest.fn(),
}));
jest.mock('../shared/fileStorage', () => ({isVCStorageInitialised: jest.fn()}));
jest.mock('../shared/telemetry/TelemetryUtils', () => ({
  getErrorEventData: jest.fn(),
  sendErrorEvent: jest.fn(),
}));

// The store reads the keystore module when it loads, so it is set up before the store is required.
const keystore = {
  hasBiometricsEnabled: jest.fn(),
  generateKey: jest.fn(),
  generateHmacshaKey: jest.fn(),
};
(NativeModules as any).RNSecureKeystoreModule = keystore;
const {storeMachine, StoreEvents} = require('./store');

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function start() {
  const parentEvents: string[] = [];
  const machine = storeMachine.withConfig({
    services: {
      // A fresh install: no data yet, so the key is made.
      checkFreshInstall: () => Promise.resolve(null),
      store: () => () => undefined,
    },
    actions: {notifyParent: () => undefined},
  });
  // The store reports to its parent (the app machine), so it runs under a stand-in one.
  const parent = interpret(
    createMachine({
      predictableActionArguments: true,
      invoke: {id: 'store', src: machine},
      on: {
        '*': {
          actions: (_: unknown, event: any) => parentEvents.push(event.type),
        },
      },
    }),
  ).start();
  return {parent, store: parent.children.get('store') as any, parentEvents};
}

describe('store: setting up the storage fails', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    keystore.hasBiometricsEnabled.mockResolvedValue(false);
    keystore.generateHmacshaKey.mockResolvedValue(undefined);
  });

  it('tells the app when the key cannot be made, instead of waiting forever', async () => {
    keystore.generateKey.mockRejectedValue(
      new Error('Secure lock screen must be enabled'),
    );
    const {parent, store, parentEvents} = start();

    for (let i = 0; i < 5; i++) await tick();

    expect(store.getSnapshot().matches('setupFailed')).toBe(true);
    expect(parentEvents).toContain('STORAGE_SETUP_FAILED');
    parent.stop();
  });

  it('makes the key again when the holder tries again', async () => {
    keystore.generateKey
      .mockRejectedValueOnce(new Error('Secure lock screen must be enabled'))
      .mockResolvedValue(undefined);
    const {parent, store} = start();

    for (let i = 0; i < 5; i++) await tick();
    expect(store.getSnapshot().matches('setupFailed')).toBe(true);

    store.send(StoreEvents.RETRY_SETUP());
    for (let i = 0; i < 5; i++) await tick();

    expect(keystore.generateKey).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot().matches('ready')).toBe(true);
    parent.stop();
  });
});
