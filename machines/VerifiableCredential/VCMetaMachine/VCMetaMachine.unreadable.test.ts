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

// The store tags a failed request with its type (see machines/store.ts).
const listLoadError = () =>
  Object.assign(new Error('The stored card list could not be opened'), {
    storeRequest: 'GET_VCS_DATA',
  });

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
      error: listLoadError(),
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
      error: listLoadError(),
    } as any);

    const retried = vcMetaMachine.transition(unreadable, {
      type: 'REFRESH_MY_VCS',
    } as any);

    expect(retried.matches('ready.myVcs')).toBe(true);
    // Still said while it reloads, so the wallet doesn't flash "No cards yet" meanwhile.
    expect(selectAreMyVcsUnreadable(retried as any)).toBe(true);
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

// CodeRabbit on #131: only a failed load of the list makes it unreadable, the state survives a
// retry until a load succeeds, and a failed received-cards read doesn't stall loading.
describe('vcMeta: what counts as an unreadable card list', () => {
  const loading = vcMetaMachine.transition(vcMetaMachine.initialState, {
    type: 'REFRESH_MY_VCS',
  } as any);

  it('ignores a failed save that answers while the list loads', () => {
    const next = vcMetaMachine.transition(loading, {
      type: 'STORE_ERROR',
      error: Object.assign(new Error('save failed'), {storeRequest: 'SET'}),
    } as any);
    expect(next.matches('ready.myVcs')).toBe(true);
    expect(selectAreMyVcsUnreadable(next as any)).toBe(false);
  });

  it('stays unreadable while Try again reloads, until a load succeeds', () => {
    const unreadable = vcMetaMachine.transition(loading, {
      type: 'STORE_ERROR',
      error: listLoadError(),
    } as any);
    const retrying = vcMetaMachine.transition(unreadable, {
      type: 'REFRESH_MY_VCS',
    } as any);
    expect(retrying.matches('ready.myVcs')).toBe(true);
    expect(selectAreMyVcsUnreadable(retrying as any)).toBe(true);

    const loaded = vcMetaMachine.transition(retrying, {
      type: 'STORE_RESPONSE',
      response: {vcsData: {}, vcsMetadata: [], tamperedVcsList: []},
    } as any);
    expect(selectAreMyVcsUnreadable(loaded as any)).toBe(false);
  });

  it("moves on when the received cards can't be opened", () => {
    const received = vcMetaMachine.transition(loading, {
      type: 'STORE_RESPONSE',
      response: {vcsData: {}, vcsMetadata: [], tamperedVcsList: []},
    } as any);
    expect(received.matches('ready.receivedVcs')).toBe(true);

    const next = vcMetaMachine.transition(received, {
      type: 'STORE_ERROR',
      error: listLoadError(),
    } as any);
    expect(next.matches('ready.receivedVcs')).toBe(false);
  });

  it('saves no card update while the list is unreadable, even for a card it holds', () => {
    const card = {id: 'a', equals: (other: any) => other?.id === 'a'} as any;
    const machine = vcMetaMachine.withContext({
      ...vcMetaMachine.context,
      myVcsMetadata: [card],
      myVcsUnreadable: true,
    } as any);
    const start = machine.transition(machine.initialState, {
      type: 'REFRESH_MY_VCS',
    } as any);
    const next = machine.transition(start, {
      type: 'VC_METADATA_UPDATED',
      vcMetadata: card,
    } as any);
    expect(next.changed).toBe(false);
  });
});
