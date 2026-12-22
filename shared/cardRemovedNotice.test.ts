import {onCardRemoved, watchCardRemoval} from './cardRemovedNotice';

// A stand-in for the card machine: each step is a state the removal goes through.
function fakeService() {
  let listener: (state: {matches: (v: unknown) => boolean}) => void = () => {};
  let unsubscribed = false;
  const at = (path: string) => ({
    matches: (value: unknown) => JSON.stringify(value) === path,
  });
  return {
    service: {
      subscribe: (l: typeof listener) => {
        listener = l;
        l(at(JSON.stringify({vcUtilitiesState: 'idle'})));
        return {unsubscribe: () => (unsubscribed = true)};
      },
    },
    go: (value: unknown) => listener(at(JSON.stringify(value))),
    isUnsubscribed: () => unsubscribed,
  };
}

describe('watchCardRemoval', () => {
  it('announces the removal only once it has finished', () => {
    const seen: string[] = [];
    const off = onCardRemoved(title => seen.push(title));
    const card = fakeService();
    watchCardRemoval(card.service, 'Health & Care');
    card.go({vcUtilitiesState: {kebabPopUp: 'removeWallet'}});
    card.go({vcUtilitiesState: {kebabPopUp: 'removingVc'}});
    expect(seen).toEqual([]);
    card.go({vcUtilitiesState: {kebabPopUp: 'triggerAutoBackup'}});
    // Review on #119: Home still lists the card until the backup check is done.
    expect(seen).toEqual([]);
    card.go({vcUtilitiesState: 'idle'});
    expect(seen).toEqual(['Health & Care']);
    expect(card.isUnsubscribed()).toBe(true);
    off();
  });

  // Review on #119: a cancelled removal stayed pending, so a later drop of the card from the list
  // showed a false "removed" message.
  it('stops watching when the holder cancels', () => {
    const seen: string[] = [];
    const off = onCardRemoved(title => seen.push(title));
    const card = fakeService();
    watchCardRemoval(card.service, 'Card');
    card.go({vcUtilitiesState: {kebabPopUp: 'removeWallet'}});
    card.go({vcUtilitiesState: 'idle'});
    expect(card.isUnsubscribed()).toBe(true);
    card.go({vcUtilitiesState: {kebabPopUp: 'triggerAutoBackup'}});
    expect(seen).toEqual([]);
    off();
  });
});
