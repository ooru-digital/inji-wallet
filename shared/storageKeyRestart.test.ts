const mockWanted = {value: undefined as string | undefined};
const mockPasscode = {value: undefined as string | undefined};
const mockLocked = {value: false};
jest.mock('./storageKeyMove', () => ({
  storageKeyMatches: (biometric: boolean) =>
    mockWanted.value === (biometric ? 'biometric' : 'none'),
  wantedBinding: async () => mockWanted.value,
  savedPasscode: async () => mockPasscode.value,
}));
jest.mock('./cryptoutil/cryptoUtil', () => ({isHardwareKeystoreExists: true}));
jest.mock('../screens/Settings/autoLock', () => ({
  isAppLockedNow: () => mockLocked.value,
}));
const mockGrant = jest.fn();
const mockDiscard = jest.fn();
jest.mock('./languageRestartPass', () => ({
  grantLanguageRestartPass: (options: unknown) => mockGrant(options),
  discardLanguageRestartPass: () => mockDiscard(),
}));
const mockRestart = jest.fn();
jest.mock('react-native-restart', () => ({
  __esModule: true,
  default: {Restart: () => mockRestart()},
}));

import {AppState} from 'react-native';
import {restartToMoveStorageKey} from './storageKeyRestart';

describe('restartToMoveStorageKey', () => {
  const sleep = async () => undefined;

  beforeEach(() => {
    mockWanted.value = undefined;
    mockPasscode.value = undefined;
    mockLocked.value = false;
    mockGrant.mockClear();
    mockDiscard.mockClear();
    mockRestart.mockReset();
    Object.defineProperty(AppState, 'currentState', {
      value: 'active',
      configurable: true,
    });
  });

  it('reloads once the new choice is saved, without reopening the language list', async () => {
    let reads = 0;
    mockWanted.value = 'none';
    const saving = restartToMoveStorageKey(true, {
      sleep: async () => {
        if (++reads === 3) {
          mockWanted.value = 'biometric';
        }
      },
    });
    await expect(saving).resolves.toBe(true);
    expect(mockGrant).toHaveBeenCalledWith({reopenLanguageList: false});
    expect(mockRestart).toHaveBeenCalledTimes(1);
  });

  // The move reads the choice from storage: reloading before it is saved would move nothing.
  it("doesn't reload when the choice isn't saved in time", async () => {
    mockWanted.value = 'none';
    await expect(
      restartToMoveStorageKey(true, {waitMs: 300, sleep}),
    ).resolves.toBe(false);
    expect(mockRestart).not.toHaveBeenCalled();
    expect(mockGrant).not.toHaveBeenCalled();
  });

  it("doesn't reload a locked wallet", async () => {
    mockWanted.value = 'biometric';
    mockLocked.value = true;
    await expect(restartToMoveStorageKey(true, {sleep})).resolves.toBe(false);
    expect(mockRestart).not.toHaveBeenCalled();
  });

  it('clears the pass when the reload fails', async () => {
    mockWanted.value = 'none';
    mockRestart.mockImplementation(() => {
      throw new Error('no reload');
    });
    await expect(restartToMoveStorageKey(false, {sleep})).resolves.toBe(false);
    expect(mockDiscard).toHaveBeenCalledTimes(1);
  });

  // CodeRabbit on #120: a passcode set while switching biometric unlock off is saved after the
  // settings; reloading before it lands would lose it.
  it('waits for a new passcode to be saved before reloading', async () => {
    mockWanted.value = 'none';
    mockPasscode.value = 'old-hash';
    let polls = 0;
    const saving = restartToMoveStorageKey(false, {
      passcode: 'new-hash',
      sleep: async () => {
        if (++polls === 2) {
          mockPasscode.value = 'new-hash';
        }
      },
    });
    await expect(saving).resolves.toBe(true);
    expect(polls).toBe(2);
    expect(mockRestart).toHaveBeenCalledTimes(1);
  });

  it("doesn't reload when the new passcode isn't saved in time", async () => {
    mockWanted.value = 'none';
    mockPasscode.value = 'old-hash';
    await expect(
      restartToMoveStorageKey(false, {
        passcode: 'new-hash',
        waitMs: 300,
        sleep,
      }),
    ).resolves.toBe(false);
    expect(mockRestart).not.toHaveBeenCalled();
  });
});
