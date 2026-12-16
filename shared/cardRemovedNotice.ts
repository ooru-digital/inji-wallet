/**
 * Says a card was removed, once the removal has really finished.
 *
 * The message is shown by the Home tab (MyVcsTab), which stays on screen even when the last card
 * goes and the card list (WalletHome) with it.
 */
type Listener = (title: string) => void;

const listeners = new Set<Listener>();

export function onCardRemoved(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function announceCardRemoved(title: string) {
  listeners.forEach(listener => listener(title));
}

type StateLike = {matches: (value: unknown) => boolean};
type ServiceLike = {
  subscribe: (listener: (state: StateLike) => void) => {
    unsubscribe: () => void;
  };
};

/**
 * Watches one card's machine after Remove is tapped. Announces the removal when it has finished,
 * and stops watching if the holder cancels, so a later, unrelated drop of the card from the list
 * (a re-download, say) can't be reported as their removal.
 */
export function watchCardRemoval(service: ServiceLike, title: string) {
  let asked = false;
  let done = false;
  let subscription: {unsubscribe: () => void} | undefined;
  const stop = () => {
    done = true;
    subscription?.unsubscribe();
  };
  subscription = service.subscribe(state => {
    if (done) {
      return;
    }
    if (
      state.matches({vcUtilitiesState: {kebabPopUp: 'removeWallet'}}) ||
      state.matches({vcUtilitiesState: {kebabPopUp: 'removingVc'}})
    ) {
      asked = true;
    } else if (
      state.matches({vcUtilitiesState: {kebabPopUp: 'triggerAutoBackup'}})
    ) {
      stop();
      announceCardRemoved(title);
    } else if (asked && state.matches({vcUtilitiesState: 'idle'})) {
      // Cancelled, or the removal didn't go through.
      stop();
    }
  });
  if (done) {
    subscription.unsubscribe();
  }
}
