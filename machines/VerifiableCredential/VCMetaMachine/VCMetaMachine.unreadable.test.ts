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
