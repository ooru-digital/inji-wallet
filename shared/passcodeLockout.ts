import {NativeModules} from 'react-native';
import {MMKV} from './storage';

/**
 * Wrong-passcode limit. The first FREE_ATTEMPTS wrong passcodes in a row only show the mismatch
 * message; the next one makes the holder wait 30 seconds, and each one after that twice as long,
 * up to MAX_WAIT_MS. Nothing is ever erased. The count and the wait are stored, so closing or
 * restarting the app doesn't reset them; a right passcode does.
 *
 * The wait is measured on the time since the phone started, which the holder can't change, not on
 * the wall clock: moving the clock forward would end a wait at once, and moving it back would
 * stretch one. A restart of the phone resets that time, so the wait then starts over in full. A
 * restart is recognised by the phone's boot id where it has one, and otherwise by the time since
 * boot going backwards.
 */
export const FREE_ATTEMPTS = 5;
export const FIRST_WAIT_MS = 30_000;
export const MAX_WAIT_MS = 60 * 60_000;

const FAILURES_KEY = 'passcode.failedAttempts';
const WAIT_KEY = 'passcode.waitMs';
const WAIT_STARTED_KEY = 'passcode.waitStartedSinceBoot';
const WAIT_BOOT_KEY = 'passcode.waitBootId';

/**
 * Milliseconds since the phone started (Android `SystemClock.elapsedRealtime`, iOS
 * `CLOCK_MONOTONIC`; both keep counting while the phone sleeps). Falls back to the wall clock only
 * if the native function is missing.
 */
export function sinceBoot(): number {
  const value = NativeModules.VersionModule?.elapsedSinceBoot?.();
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : Date.now();
}

/** Which start of the phone this is ('' where the phone doesn't say). */
export function bootId(): string {
  try {
    const value = NativeModules.VersionModule?.bootId?.();
    return typeof value === 'string' ? value : '';
  } catch (error) {
    // Never let the unlock screen fail over this: the time since boot still catches most restarts.
    console.warn('[passcodeLockout] boot id unavailable', error);
    return '';
  }
}

function readNumber(key: string): number {
  const stored = Number(MMKV.getString(key));
  return Number.isFinite(stored) && stored > 0 ? stored : 0;
}

// Strings, not ints: the time since boot passes 2^31 ms after about 25 days.
function writeNumber(key: string, value: number) {
  MMKV.setString(key, String(value));
}

export function failedAttempts(): number {
  return readNumber(FAILURES_KEY);
}

/** How long the current wait still lasts, in ms; 0 when there is none. */
export function remainingWait(now = sinceBoot(), boot = bootId()): number {
  const wait = readNumber(WAIT_KEY);
  if (!wait) {
    return 0;
  }
  const startedAt = readNumber(WAIT_STARTED_KEY);
  const startedBoot = MMKV.getString(WAIT_BOOT_KEY) ?? '';
  if (now < startedAt || (boot && startedBoot && boot !== startedBoot)) {
    // The phone was restarted since the wait began, so the time it has run can't be known: it
    // starts over in full.
    writeNumber(WAIT_STARTED_KEY, now);
    MMKV.setString(WAIT_BOOT_KEY, boot);
    return wait;
  }
  const left = wait - (now - startedAt);
  if (left <= 0) {
    writeNumber(WAIT_KEY, 0);
    return 0;
  }
  return Math.min(left, wait);
}

/** The wait after `failures` wrong passcodes in a row; 0 while they are still free. */
export function waitAfter(failures: number): number {
  if (failures <= FREE_ATTEMPTS) {
    return 0;
  }
  return Math.min(
    FIRST_WAIT_MS * 2 ** (failures - FREE_ATTEMPTS - 1),
    MAX_WAIT_MS,
  );
}

/** Records a wrong passcode; returns the new count and the wait it starts (0: none). */
export function recordFailedAttempt(
  now = sinceBoot(),
  boot = bootId(),
): {
  failures: number;
  wait: number;
} {
  const failures = failedAttempts() + 1;
  writeNumber(FAILURES_KEY, failures);
  const wait = waitAfter(failures);
  writeNumber(WAIT_KEY, wait);
  writeNumber(WAIT_STARTED_KEY, wait ? now : 0);
  MMKV.setString(WAIT_BOOT_KEY, wait ? boot : '');
  return {failures, wait};
}

/**
 * A guess is being checked (argon2 takes a moment), on any passcode screen. Shared by all of them:
 * a screen closed and reopened mid-check would otherwise take a new guess before the first one's
 * failure, and the wait it starts, were recorded.
 */
let checkRunning = false;

/** Claims the check for one guess; false while another guess is still being checked. */
export function startPasscodeCheck(): boolean {
  if (checkRunning) {
    return false;
  }
  checkRunning = true;
  return true;
}

export function endPasscodeCheck() {
  checkRunning = false;
}

/** A right passcode starts the count over. */
export function resetFailedAttempts() {
  writeNumber(FAILURES_KEY, 0);
  writeNumber(WAIT_KEY, 0);
  writeNumber(WAIT_STARTED_KEY, 0);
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
