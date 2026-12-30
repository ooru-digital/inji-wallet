import {VCShareFlowType} from '../../shared/Utils';

/**
 * Whether tapping the Share Request screen's button is the holder's consent. A selfie share
 * still asks in its consent sheet, which also covers the face check, and a share started from
 * a card has no Share Request screen. The machine's guard and the screen's consent note both
 * ask this, so they can't disagree.
 */
export function isConsentGivenOnShareScreen(
  flowType: string | undefined,
  sharesWithSelfie: boolean,
): boolean {
  return flowType === VCShareFlowType.OPENID4VP && !sharesWithSelfie;
}
