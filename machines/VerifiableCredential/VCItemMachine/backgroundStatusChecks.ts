/**
 * The background "Check Card Status" runs hand out a few cards at a time. A card leaves idle only
 * when its own check starts, so while it waits for its turn it still takes taps (pin, menu,
 * activation), and a manual check waits behind at most a few background checks.
 *
 * Each check is mostly network (signature, status list, DID document), about 2.6 s a card, so
 * one at a time kept a wallet with many cards busy for most of a minute after every opening.
 */
import type {InterpreterFrom} from 'xstate';
import type {VCItemMachine} from './VCItemMachine';

type CardService = InterpreterFrom<typeof VCItemMachine>;

type Job = {run: () => Promise<void>; cancelled: boolean; cardId?: string};

/** How many cards are checked at once; the same as the verifier runs at once (VERIFICATIONS_AT_ONCE). */
export const MAX_PARALLEL_CHECKS = 3;

/** The card on screen, kept until its check is queued if it isn't queued yet. */
let preferredCardId: string | undefined;

const queue: Job[] = [];
let running = 0;
const holds = new Set<symbol>();
let resumeDrain: (() => void) | undefined;

/**
 * Keeps queued background checks from starting until the returned function is called, or
 * `maxMs` has passed. Home holds them while the card in front loads: a check started at the
 * same moment competes with it and keeps the card on its skeleton for seconds.
 */
export function holdBackgroundStatusChecks(maxMs: number): () => void {
  const hold = Symbol('hold');
  holds.add(hold);
  const release = () => {
    clearTimeout(timer);
    if (holds.delete(hold) && holds.size === 0) resumeDrain?.();
  };
  const timer = setTimeout(release, maxMs);
  return release;
}

/**
 * Queues a background check; returns a function that drops it if it hasn't started yet.
 * `cardId` lets the card on screen be moved to the front of the queue.
 */
export function queueBackgroundStatusCheck(
  run: () => Promise<void>,
  cardId?: string,
): () => void {
  const job: Job = {run, cancelled: false, cardId};
  if (cardId && cardId === preferredCardId) {
    preferredCardId = undefined;
    queue.unshift(job);
  } else {
    queue.push(job);
  }
  drain();
  return () => {
    job.cancelled = true;
  };
}

/** Moves the card's queued check, if any, to the front, so the card on screen is checked next. */
export function preferBackgroundStatusCheck(cardId: string) {
  const at = queue.findIndex(job => job.cardId === cardId && !job.cancelled);
  if (at >= 0) {
    preferredCardId = undefined;
    if (at > 0) queue.unshift(...queue.splice(at, 1));
  } else {
    // Not queued yet (the card isn't idle, or its request comes later): it goes first when it is.
    preferredCardId = cardId;
  }
}

function drain() {
  if (holds.size) {
    resumeDrain = () => {
      resumeDrain = undefined;
      drain();
    };
    return;
  }
  while (running < MAX_PARALLEL_CHECKS && queue.length) {
    const job = queue.shift()!;
    if (job.cancelled) continue;
    running++;
    job
      .run()
      .catch(error =>
        console.error('Background card status check failed:', error),
      )
      .finally(() => {
        running--;
        drain();
      });
  }
}

const IDLE = 'vcUtilitiesState.idle';
const REVERIFYING = 'vcUtilitiesState.reverificationState';

/**
 * Runs one card's background check and resolves when it has finished. Does nothing, and
 * resolves false, when the card is busy (a menu or activation is open), so it can be queued
 * again once it's idle. `onStart` runs just before the check starts. A card that never finishes
 * is let go after `maxWaitMs`, so it can't hold up the cards behind it.
 */
export function checkCardInBackground(
  service: CardService,
  maxWaitMs: number,
  onStart?: () => void,
): Promise<boolean> {
  if (!service.getSnapshot().matches(IDLE)) return Promise.resolve(false);
  onStart?.();

  return new Promise(resolve => {
    // Assigned after `finish`, which xstate may call from inside `subscribe`.
    let subscription: {unsubscribe: () => void} | undefined = undefined;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      subscription?.unsubscribe();
      resolve(true);
    };
    const timer = setTimeout(finish, maxWaitMs);

    service.send('REVERIFY_VC_IN_BACKGROUND');
    if (!service.getSnapshot().matches(REVERIFYING)) {
      finish();
      return;
    }
    subscription = service.subscribe(
      state => {
        if (!state.matches(REVERIFYING)) finish();
      },
      finish,
      finish,
    );
  });
}
