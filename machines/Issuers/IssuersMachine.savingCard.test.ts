jest.mock('../../shared/vciClient/VciClient', () => ({
  __esModule: true,
  default: {getInstance: () => ({})},
}));
jest.mock('../openID4VP/openID4VPMachine', () => ({
  createOpenID4VPMachine: jest.fn(),
  openID4VPMachine: {},
  OpenID4VPEvents: {},
}));

// Only the state changes matter here: the store's events are plain objects.
jest.mock('../store', () => {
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

import {IssuersMachine} from './IssuersMachine';
import {VCMetadata} from '../../shared/VCMetadata';

// CodeRabbit on #131: the download announced the card as added (and showed "Added to Your
// Wallet") without waiting for the card list to save it. With a card list that can't be opened
// the save fails, so the card was announced but never in the stored list (credflow-api#5900).
// The card list entry is now saved first, and only its confirmation leads on.
describe('IssuersMachine: the card list entry is saved before the card is added', () => {
  const vcMetadata = new VCMetadata({
    id: 'card-1',
    issuer: 'Government of Utopia',
    format: 'ldp_vc',
  } as any);
  const machine = IssuersMachine.withContext({
    ...IssuersMachine.context,
    vcMetadata,
  } as any);
  const saving = machine.resolveState(
    machine.transition('savingCardListEntry' as any, {type: 'noop'} as any),
  );

  it('waits for the store to confirm the entry, then saves the card', () => {
    const next = machine.transition(saving, {
      type: 'STORE_RESPONSE',
      response: {...vcMetadata},
    } as any);
    expect(next.matches('storing')).toBe(true);
  });

  it("ignores another request's answer", () => {
    const next = machine.transition(saving, {
      type: 'STORE_RESPONSE',
      response: {id: 'some-other-card', issuer: 'x', format: 'ldp_vc'},
    } as any);
    expect(next.matches('savingCardListEntry')).toBe(true);
  });

  it('shows an error, and never "added", when the entry can\'t be saved', () => {
    const next = machine.transition(saving, {
      type: 'STORE_ERROR',
      error: Object.assign(
        new Error('The stored card list could not be opened'),
        {
          storeRequest: 'PREPEND',
        },
      ),
    } as any);
    expect(next.matches('error')).toBe(true);
    expect(next.matches('storing')).toBe(false);
    expect(next.context.errorMessage).toBe('cardNotSaved');
    // Nothing tells the card list the card was added.
    expect(
      next.actions.some((a: any) =>
        String(a.type).includes('storeVcMetaContext'),
      ),
    ).toBe(false);
  });
});
