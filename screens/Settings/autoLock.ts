import {useEffect, useRef, useState} from 'react';
import {AppState} from 'react-native';
import {MMKV} from '../../shared/storage';
import {forgetPresentmentKey} from '../../shared/mdoc/presentmentKeyCache';

const AUTO_LOCK_KEY = 'settings.autoLockMinutes';

/** Minutes in the background before the wallet locks; 0 means never. */
export const AUTO_LOCK_OPTIONS = [1, 5, 15, 0];
/** Off until the holder turns it on, so nobody is locked out by an update. */
const DEFAULT_MINUTES = 0;

export function readAutoLockMinutes(): number {
  const stored = MMKV.getInt(AUTO_LOCK_KEY);
  return typeof stored === 'number' && AUTO_LOCK_OPTIONS.includes(stored)
    ? stored
    : DEFAULT_MINUTES;
}

/** A clock moved back while away gives a negative time; that locks too. */
export function shouldLock(awayMs: number, minutes: number): boolean {
  return minutes > 0 && (awayMs < 0 || awayMs >= minutes * 60_000);
}

/** The setter answers whether the choice was saved; a failed write leaves the setting as it was. */
export function useAutoLockSetting(): [number, (minutes: number) => boolean] {
  const [minutes, setMinutes] = useState(readAutoLockMinutes);
  const update = (next: number) => {
    // Read back: the storage doesn't throw when it can't write, and its answer isn't the real
    // write result either.
    MMKV.setInt(AUTO_LOCK_KEY, next);
    if (MMKV.getInt(AUTO_LOCK_KEY) !== next) {
      return false;
    }
    setMinutes(next);
    return true;
  };
  return [minutes, update];
}

/**
 * Whether the wallet should be locked: true once it comes back to the foreground after spending
 * longer than the chosen time in the background. The screens underneath stay as they were.
 */
const lockListeners = new Set<(locked: boolean) => void>();
let lockedNow = false;

/** Whether the lock page is up right now, read once (not a hook). */
export function isAppLockedNow(): boolean {
  return lockedNow;
}

/** Whether the lock page is up, for things that must wait behind it (e.g. a reader's tap). */
export function useIsAppLocked(): boolean {
  const [locked, setLocked] = useState(lockedNow);
  useEffect(() => {
    lockListeners.add(setLocked);
    setLocked(lockedNow);
    return () => {
      lockListeners.delete(setLocked);
    };
  }, []);
  return locked;
}

export function useAutoLock(): [boolean, () => void] {
  const [locked, setLockedState] = useState(false);
  const setLocked = (next: boolean) => {
    if (next) {
      // Locking means the next mdoc presentment asks for Face ID again (credflow-api#5496).
      forgetPresentmentKey();
    }
    lockedNow = next;
    lockListeners.forEach(l => l(next));
    setLockedState(next);
  };
  const leftAt = useRef<number | null>(null);

  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state === 'background') {
        leftAt.current = Date.now();
        return;
      }
      if (state !== 'active' || leftAt.current === null) return;
      const away = Date.now() - leftAt.current;
      leftAt.current = null;
      if (shouldLock(away, readAutoLockMinutes())) setLocked(true);
    });
    return () => sub.remove();
  }, []);

  return [locked, () => setLocked(false)];
}
