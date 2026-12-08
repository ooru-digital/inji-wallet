import {openID4VPMachine} from './openID4VPMachine';
import {getVcKey} from '../../shared/VCMetadata';

// Only the machine's transitions are under test: nothing here calls a service or native module.
jest.mock('./openID4VPServices', () => ({openID4VPServices: () => ({})}));
jest.mock('../../shared/openID4VP/OpenID4VP', () => ({
  __esModule: true,
  default: {},
}));

const card = (requestId: string) =>
  ({
    vcMetadata: {id: requestId, requestId, format: 'dc+sd-jwt'},
  } as any);
const sharedCard = card('shared');
const otherCard = card('other');
const claim = (name: string) => ({
  id: undefined,
  path: [name],
  values: undefined,
});
const vcMatch = (vc: any, ...claims: string[]) => ({
  matchingVcInfo: {vcKey: `key-${vc.vcMetadata.id}`, metadata: vc.vcMetadata},
  matchedClaims: claims.map(claim),
});

// Shares the card picked in its mini view, which skips the selection screen.
const shareFromMiniView = (
  authenticationResponse: object,
  matchingVCsResult: object,
) =>
  openID4VPMachine.transition(
    'setSelectedVC',
    {type: 'SET_SELECTED_VC'} as any,
    {
      ...openID4VPMachine.context,
      authenticationResponse,
      matchingVCsResult,
      miniViewSelectedVC: sharedCard,
    } as any,
  ).context;

describe('OpenID4VP share from a card’s mini view', () => {
  it('stores, for a DCQL request, the claims each matching query asks of the card', () => {
    const context = shareFromMiniView(
      {dcql_query: {}},
      {
        matchingVCs: {
          identity: {
            allowMultipleCredentials: false,
            matchingVcs: [
              vcMatch(sharedCard, 'given_name'),
              vcMatch(otherCard, 'given_name'),
            ],
          },
          address: {
            allowMultipleCredentials: false,
            matchingVcs: [vcMatch(sharedCard, 'address')],
          },
          licence: {
            allowMultipleCredentials: false,
            matchingVcs: [vcMatch(otherCard, 'licence_number')],
          },
        },
      },
    );

    expect(context.selectedVCs).toEqual({
      identity: [sharedCard],
      address: [sharedCard],
    });
    expect(context.selectedDisclosuresByRequest).toEqual({
      identity: {[getVcKey(sharedCard)]: ['given_name']},
      address: {[getVcKey(sharedCard)]: ['address']},
    });
  });

  it('stores no claims for a presentation-definition request, as before', () => {
    const context = shareFromMiniView(
      {presentation_definition: {}},
      {
        matchingVCs: {
          descriptor: [{vcKey: 'key-shared', metadata: sharedCard.vcMetadata}],
        },
      },
    );

    expect(context.selectedVCs).toEqual({descriptor: [sharedCard]});
    expect(context.selectedDisclosuresByRequest).toEqual({});
  });
});
