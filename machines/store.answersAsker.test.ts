import {createMachine, interpret, send} from 'xstate';

// credflow-api#5899: a request failing with a decrypt/JSON error only told the app
// (DECRYPT_ERROR); whoever asked never got an answer, so the card list stayed "loading" and
// Home's refresh spinner never stopped. The asker now gets STORE_ERROR as well.

// The shared jest setup replaces the store with a stub; this test needs the real machine.
jest.unmock('./store');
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
    getItem: async () => null,
    // The phone's storage fails the write with a JSON error.
    setItem: async () => {
      throw new Error('JSON Parse error: Unexpected end of input');
    },
    removeItem: async () => undefined,
  },
  MMKV: {},
}));
jest.mock('../shared/VCMetadata', () => ({VCMetadata: class {}}));
jest.mock('../shared/fileStorage', () => ({isVCStorageInitialised: jest.fn()}));
jest.mock('../shared/telemetry/TelemetryUtils', () => ({
  getErrorEventData: jest.fn(),
  sendErrorEvent: jest.fn(),
}));

import {storeMachine, StoreEvents} from './store';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

describe('store: an error the app is told about', () => {
  it('is also answered to whoever asked', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const machine = storeMachine.withConfig({
      services: {
        checkFreshInstall: () => Promise.resolve('data'),
        hasEncryptionKey: () => callback => {
          setTimeout(() => callback(StoreEvents.READY()), 0);
        },
      },
    });
    // The parent asks, so the store records it as the requester (as with the card list).
    const seen: string[] = [];
    const parent = interpret(
      createMachine({
        predictableActionArguments: true,
        invoke: {id: 'store', src: machine},
        on: {
          ASK: {actions: send((_, e: any) => e.request, {to: 'store'})},
          '*': {actions: (_, e) => seen.push(e.type)},
        },
      }),
    ).start();
    const store = parent.children.get('store') as any;
    await tick();
    await tick();
    expect(store.getSnapshot().matches('ready')).toBe(true);

    parent.send({type: 'ASK', request: StoreEvents.SET('myVCs', [])});
    await tick();
    await tick();

    // The app is told, as before, and the asker gets its answer.
    expect(seen).toContain('DECRYPT_ERROR');
    expect(seen).toContain('STORE_ERROR');
    parent.stop();
  });
});
