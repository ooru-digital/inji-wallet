const store: Record<string, number> = {};
jest.mock('./storage', () => ({
  MMKV: {
    getInt: (key: string) => store[key],
    setInt: (key: string, value: number) => {
      store[key] = value;
    },
  },
}));

import {
  failedAttempts,
  FIRST_WAIT_MS,
  formatWait,
  lockedUntil,
  MAX_WAIT_MS,
  recordFailedAttempt,
  resetFailedAttempts,
  waitAfter,
} from './passcodeLockout';

describe('passcode lockout', () => {
  beforeEach(() => resetFailedAttempts());

  it('lets the first five wrong passcodes through without a wait', () => {
    for (let i = 1; i <= 4; i++) {
      expect(recordFailedAttempt(1000).lockedUntil).toBe(0);
    }
    expect(failedAttempts()).toBe(4);
  });

  it('waits 30 seconds after the fifth, then twice as long each time', () => {
    expect(waitAfter(4)).toBe(0);
    expect(waitAfter(5)).toBe(FIRST_WAIT_MS);
    expect(waitAfter(6)).toBe(2 * FIRST_WAIT_MS);
    expect(waitAfter(7)).toBe(4 * FIRST_WAIT_MS);
    expect(waitAfter(30)).toBe(MAX_WAIT_MS);
  });

  it('keeps the wait after a restart, as it is stored', () => {
    for (let i = 0; i < 5; i++) recordFailedAttempt(1000);
    expect(lockedUntil(1000)).toBe(1000 + FIRST_WAIT_MS);
    expect(lockedUntil(1000 + FIRST_WAIT_MS)).toBe(0);
  });

  it('starts over after the right passcode', () => {
    for (let i = 0; i < 6; i++) recordFailedAttempt(1000);
    resetFailedAttempts();
    expect(failedAttempts()).toBe(0);
    expect(lockedUntil(1000)).toBe(0);
  });

  it('formats the wait', () => {
    expect(formatWait(30_000)).toBe('0:30');
    expect(formatWait(120_000)).toBe('2:00');
    expect(formatWait(3_600_000)).toBe('1:00:00');
  });
});
