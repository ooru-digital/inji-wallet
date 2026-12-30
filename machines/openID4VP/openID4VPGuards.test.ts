import {VCShareFlowType} from '../../shared/Utils';
import {openID4VPGuards} from './openID4VPGuards';

describe('isConsentGivenOnShareScreen', () => {
  const {isConsentGivenOnShareScreen} = openID4VPGuards();

  it('takes the consent from the Share Request button', () => {
    expect(
      isConsentGivenOnShareScreen({
        flowType: VCShareFlowType.OPENID4VP,
        isShareWithSelfie: false,
      }),
    ).toBe(true);
  });

  it('leaves a selfie share to its consent sheet', () => {
    expect(
      isConsentGivenOnShareScreen({
        flowType: VCShareFlowType.OPENID4VP,
        isShareWithSelfie: true,
      }),
    ).toBe(false);
  });

  it('asks in a dialog when sharing from a card, which has no Share Request screen', () => {
    for (const flowType of [
      VCShareFlowType.MINI_VIEW_SHARE_OPENID4VP,
      VCShareFlowType.MINI_VIEW_SHARE_WITH_SELFIE_OPENID4VP,
    ]) {
      expect(
        isConsentGivenOnShareScreen({flowType, isShareWithSelfie: false}),
      ).toBe(false);
    }
  });
});
