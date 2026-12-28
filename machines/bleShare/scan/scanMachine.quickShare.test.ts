// The Bluetooth module needs the phone's native side, which tests don't have.
jest.mock('../../../shared/tuvali', () => ({
  wallet: {},
  verifier: {},
  EventTypes: {},
  VerificationStatus: {},
}));
jest.mock('../../QrLogin/QrLoginMachine', () => ({qrLoginMachine: {}}));
jest.mock('../../openID4VP/openID4VPMachine', () => ({
  openID4VPMachine: {},
  createOpenID4VPMachine: jest.fn(),
  OpenID4VPEvents: {},
}));

import {scanMachine} from './scanMachine';
import {selectIsQuickShareNotSaved} from './scanSelectors';

// Akshay on #131: when the stored card list can't be opened, the store now answers a Quick Share
// import with STORE_ERROR. The import handled only STORE_RESPONSE, so it waited on its loading
// step for good. It now says the card wasn't saved.
describe('scanMachine: a Quick Share import the card list cannot take', () => {
  const at = (stateValue: string) =>
    scanMachine.resolveState(
      scanMachine.transition(stateValue as any, {type: 'noop'} as any),
    );
  const storeError = {
    type: 'STORE_ERROR',
    error: Object.assign(
      new Error('The stored card list could not be opened'),
      {
        storeRequest: 'PREPEND',
      },
    ),
  } as any;

  it('says the card was not saved when the card list entry fails', () => {
    const next = scanMachine.transition(at('decodeQuickShareData'), storeError);
    expect(next.matches('quickShareNotSaved')).toBe(true);
    expect(selectIsQuickShareNotSaved(next as any)).toBe(true);
  });

  it('says the card was not saved when the card data fails', () => {
    const next = scanMachine.transition(at('loadVCS'), storeError);
    expect(next.matches('quickShareNotSaved')).toBe(true);
  });

  it('leaves the message when it is dismissed', () => {
    const shown = scanMachine.transition(
      at('decodeQuickShareData'),
      storeError,
    );
    const next = scanMachine.transition(shown, {type: 'DISMISS'} as any);
    expect(next.matches('quickShareNotSaved')).toBe(false);
  });
});
