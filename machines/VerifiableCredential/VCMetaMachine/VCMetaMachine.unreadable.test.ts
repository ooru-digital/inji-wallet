// credflow-api#5900: when the stored card list can't be opened, the wallet must say so instead
// of showing an empty wallet, and Try again (pull to refresh) loads it again.
// Only the state changes matter here: the store's events are plain objects.
jest.mock('../../store', () => {
  const events = new Proxy(
    {},
    {
      get:
        (_, type) =>
        (...args: unknown[]) => ({type, args}),
    },
  );
  return new Proxy(
    {},
    {
      get: (_, name) =>
        name === 'StoreEvents'
          ? events
          : name === '__esModule'
          ? true
          : jest.fn(),
    },
  );
});

import {vcMetaMachine} from './VCMetaMachine';
import {selectAreMyVcsUnreadable} from './VCMetaSelectors';

describe('vcMeta: a card list that cannot be opened', () => {
  const loadingMyVcs = vcMetaMachine.resolveState(
    vcMetaMachine.transition(vcMetaMachine.initialState, {
      type: 'REFRESH_MY_VCS',
    } as any),
  );

  it('starts by loading the card list', () => {
    expect(loadingMyVcs.matches('ready.myVcs')).toBe(true);
  });

  it('shows the list as unreadable when the store answers with an error', () => {
    const next = vcMetaMachine.transition(loadingMyVcs, {
      type: 'STORE_ERROR',
      error: new Error('The stored card list could not be opened'),
    } as any);

    expect(next.matches('ready.myVcsUnreadable')).toBe(true);
    expect(selectAreMyVcsUnreadable(next as any)).toBe(true);
    // Nothing about the cards changed: no empty list was set.
    expect(next.context.myVcsMetadata).toEqual(
      loadingMyVcs.context.myVcsMetadata,
    );
  });

  it('loads the list again on Try again', () => {
    const unreadable = vcMetaMachine.transition(loadingMyVcs, {
      type: 'STORE_ERROR',
      error: new Error('The stored card list could not be opened'),
    } as any);

    const retried = vcMetaMachine.transition(unreadable, {
      type: 'REFRESH_MY_VCS',
    } as any);

    expect(retried.matches('ready.myVcs')).toBe(true);
    expect(selectAreMyVcsUnreadable(retried as any)).toBe(false);
  });
});

// A card's update saves the whole in-memory card list over the stored one. Before the list has
// loaded (or when it couldn't be opened) that list is short, and saving it erased the missing
// cards for good (credflow-api#5900).
describe('vcMeta: saving a card update', () => {
  const card = (id: string) =>
    ({id, equals: (other: any) => other?.id === id} as any);
  it('saves nothing while the card list is not loaded', () => {
    const machine = vcMetaMachine.withContext({
      ...vcMetaMachine.context,
      myVcsMetadata: [],
    } as any);
    const start = machine.transition(machine.initialState, {
      type: 'REFRESH_MY_VCS',
    } as any);

    const next = machine.transition(start, {
      type: 'VC_METADATA_UPDATED',
      vcMetadata: card('a'),
    } as any);

    expect(next.changed).toBe(false);
    expect(next.context.myVcsMetadata).toEqual([]);
  });

  it('saves the update when the card is in the loaded list', () => {
    const machine = vcMetaMachine.withContext({
      ...vcMetaMachine.context,
      myVcsMetadata: [card('a'), card('b')],
    } as any);
    const start = machine.transition(machine.initialState, {
      type: 'REFRESH_MY_VCS',
    } as any);

    const updated = {...card('a'), isPinned: false, status: 'valid'};
    const next = machine.transition(start, {
      type: 'VC_METADATA_UPDATED',
      vcMetadata: updated,
    } as any);

    expect(next.changed).toBe(true);
    expect(next.context.myVcsMetadata).toHaveLength(2);
    expect(next.context.myVcsMetadata[0]).toBe(updated);
  });
});
