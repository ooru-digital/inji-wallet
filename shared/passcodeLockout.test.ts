const store: Record<string, string> = {};
jest.mock('./storage', () => ({
  MMKV: {
    getString: (key: string) => store[key],
    setString: (key: string, value: string) => {
      store[key] = value;
    },
  },
}));

import {
  endPasscodeCheck,
  failedAttempts,
  FIRST_WAIT_MS,
  formatWait,
  MAX_WAIT_MS,
  recordFailedAttempt,
  remainingWait,
  resetFailedAttempts,
  startPasscodeCheck,
  waitAfter,
} from './passcodeLockout';

// Times below are "ms since the phone started", the clock the wait is measured on.
const BOOT = 1_000_000;

describe('passcode lockout', () => {
  beforeEach(() => resetFailedAttempts());

  it('lets the first five wrong passcodes through without a wait', () => {
    for (let i = 1; i <= 5; i++) {
      expect(recordFailedAttempt(BOOT).wait).toBe(0);
    }
    expect(failedAttempts()).toBe(5);
    expect(remainingWait(BOOT)).toBe(0);
  });

  it('waits 30 seconds after the sixth, then twice as long each time, up to an hour', () => {
    expect(waitAfter(5)).toBe(0);
    expect(waitAfter(6)).toBe(FIRST_WAIT_MS);
    expect(waitAfter(7)).toBe(2 * FIRST_WAIT_MS);
    expect(waitAfter(8)).toBe(4 * FIRST_WAIT_MS);
    expect(waitAfter(30)).toBe(MAX_WAIT_MS);
  });

  it('counts the wait down on the time since boot, and ends it', () => {
    for (let i = 1; i <= 6; i++) {
      recordFailedAttempt(BOOT);
    }
    expect(remainingWait(BOOT)).toBe(FIRST_WAIT_MS);
    expect(remainingWait(BOOT + 10_000)).toBe(FIRST_WAIT_MS - 10_000);
    expect(remainingWait(BOOT + FIRST_WAIT_MS)).toBe(0);
    // Over: the next wrong passcode starts a longer wait.
    expect(recordFailedAttempt(BOOT + FIRST_WAIT_MS).wait).toBe(
      2 * FIRST_WAIT_MS,
    );
  });

  // Akshay's review on #108: a wall-clock deadline let the clock be moved forward to skip a wait,
  // or back to stretch one. The wait no longer reads the wall clock at all.
  it("isn't shortened or stretched by changing the phone's clock", () => {
    const realNow = Date.now;
    for (let i = 1; i <= 6; i++) {
      recordFailedAttempt(BOOT);
    }
    Date.now = () => realNow() + 24 * 60 * 60_000;
    expect(remainingWait(BOOT + 5_000)).toBe(FIRST_WAIT_MS - 5_000);
    Date.now = () => realNow() - 24 * 60 * 60_000;
    expect(remainingWait(BOOT + 5_000)).toBe(FIRST_WAIT_MS - 5_000);
    Date.now = realNow;
  });

  it('starts the wait over in full after the phone restarts', () => {
    for (let i = 1; i <= 6; i++) {
      recordFailedAttempt(BOOT);
    }
    expect(remainingWait(BOOT + 20_000)).toBe(FIRST_WAIT_MS - 20_000);
    // After a restart the time since boot is small again.
    expect(remainingWait(5_000)).toBe(FIRST_WAIT_MS);
    expect(remainingWait(5_000 + 10_000)).toBe(FIRST_WAIT_MS - 10_000);
  });

  // CodeRabbit on #108: if the phone has been up longer after the restart than before it, the
  // time since boot alone doesn't show the restart; the boot id does.
  it('starts the wait over after a restart even when the new time since boot is later', () => {
    for (let i = 1; i <= 6; i++) {
      recordFailedAttempt(BOOT, 'boot-1');
    }
    expect(remainingWait(BOOT + 10_000, 'boot-1')).toBe(FIRST_WAIT_MS - 10_000);
    expect(remainingWait(BOOT + 20_000, 'boot-2')).toBe(FIRST_WAIT_MS);
    expect(remainingWait(BOOT + 25_000, 'boot-2')).toBe(FIRST_WAIT_MS - 5_000);
  });

  it('keeps the count and the wait across app restarts, as they are stored', () => {
    for (let i = 1; i <= 7; i++) {
      recordFailedAttempt(BOOT);
    }
    expect(failedAttempts()).toBe(7);
    expect(remainingWait(BOOT + 1_000)).toBe(2 * FIRST_WAIT_MS - 1_000);
  });

  it('starts over after a right passcode', () => {
    for (let i = 1; i <= 6; i++) {
      recordFailedAttempt(BOOT);
    }
    resetFailedAttempts();
    expect(failedAttempts()).toBe(0);
    expect(remainingWait(BOOT)).toBe(0);
  });

  it('formats the wait', () => {
    expect(formatWait(30_000)).toBe('0:30');
    expect(formatWait(120_000)).toBe('2:00');
    expect(formatWait(MAX_WAIT_MS)).toBe('1:00:00');
  });
});

// CodeRabbit on #108: a reopened Change PIN took a guess while the closed one's was still hashing.
describe('startPasscodeCheck', () => {
  it('lets one guess be checked at a time, across screens', () => {
    expect(startPasscodeCheck()).toBe(true);
    expect(startPasscodeCheck()).toBe(false);
    endPasscodeCheck();
    expect(startPasscodeCheck()).toBe(true);
    endPasscodeCheck();
  });
});
