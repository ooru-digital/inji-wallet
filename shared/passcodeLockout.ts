import {MMKV} from './storage';

/**
 * Wrong-passcode limit. The first FREE_ATTEMPTS wrong passcodes in a row only show the mismatch
 * message; each one after that makes the holder wait, 30 seconds the first time and twice as long
 * each time after, up to MAX_WAIT_MS. Nothing is ever erased. The count and the end of the wait are
 * stored, so closing or restarting the app doesn't reset them; a right passcode does.
 */
export const FREE_ATTEMPTS = 5;
export const FIRST_WAIT_MS = 30_000;
export const MAX_WAIT_MS = 60 * 60_000;

const FAILURES_KEY = 'passcode.failedAttempts';
const LOCKED_UNTIL_KEY = 'passcode.lockedUntil';

export function failedAttempts(): number {
  const stored = MMKV.getInt(FAILURES_KEY);
  return typeof stored === 'number' && stored > 0 ? stored : 0;
}

/** When the current wait ends (ms since epoch), or 0 when there is none. */
export function lockedUntil(now = Date.now()): number {
  const stored = MMKV.getInt(LOCKED_UNTIL_KEY);
  // A clock moved back far before the wait was set doesn't stretch it: a wait is never longer
  // than the longest one.
  if (typeof stored !== 'number' || stored <= now) {
    return 0;
  }
  return Math.min(stored, now + MAX_WAIT_MS);
}

/** The wait after `failures` wrong passcodes in a row; 0 while they are still free. */
export function waitAfter(failures: number): number {
  if (failures < FREE_ATTEMPTS) {
    return 0;
  }
  return Math.min(FIRST_WAIT_MS * 2 ** (failures - FREE_ATTEMPTS), MAX_WAIT_MS);
}

/** Records a wrong passcode; returns the new count and when the wait it starts ends (0: none). */
export function recordFailedAttempt(now = Date.now()): {
  failures: number;
  lockedUntil: number;
} {
  const failures = failedAttempts() + 1;
  MMKV.setInt(FAILURES_KEY, failures);
  const wait = waitAfter(failures);
  const until = wait > 0 ? now + wait : 0;
  MMKV.setInt(LOCKED_UNTIL_KEY, until);
  return {failures, lockedUntil: until};
}

/** A right passcode starts the count over. */
export function resetFailedAttempts() {
  MMKV.setInt(FAILURES_KEY, 0);
  MMKV.setInt(LOCKED_UNTIL_KEY, 0);
}

/** "0:30", "2:00", "1:00:00", for the wait message. */
export function formatWait(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
