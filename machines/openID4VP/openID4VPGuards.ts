import {getFaceAttribute} from '../../components/VC/common/VCUtils';
import {VCShareFlowType} from '../../shared/Utils';
import {isConsentGivenOnShareScreen} from './shareScreenConsent';

export const openID4VPGuards = () => {
  return {
    isAuthorizationFlow: (context: any) =>
      context.flowType === VCShareFlowType.OPENID4VP_AUTHORIZATION,

    isNotAuthorizationFlow: (context: any) =>
      context.flowType !== VCShareFlowType.OPENID4VP_AUTHORIZATION,

    showFaceAuthConsentScreen: (context: any) => {
      return context.showFaceAuthConsent && context.isShareWithSelfie;
    },

    isShareWithSelfie: context => context.isShareWithSelfie,

    // The Share Request screen's button says "I consent and share", so tapping it is the
    // consent; the screen shows its consent note under the same rule.
    isConsentGivenOnShareScreen: (context: {
      flowType?: string;
      isShareWithSelfie: boolean;
    }) =>
      isConsentGivenOnShareScreen(context.flowType, context.isShareWithSelfie),

    isSimpleOpenID4VPShare: context =>
      context.flowType === VCShareFlowType.OPENID4VP ||
      context.flowType === VCShareFlowType.OPENID4VP_AUTHORIZATION,

    isFlowTypeSimpleShare: context =>
      context.flowType === VCShareFlowType.SIMPLE_SHARE,

    isAnyVCHasImage: (context: any) => {
      const hasImage = Object.values(context.selectedVCs)
        .flatMap(vc => vc)
        .some(
          vc => getFaceAttribute(vc.verifiableCredential, vc.format) != null,
        );
      return !!hasImage;
    },

    isFaceVerificationRetryAttempt: (context: any) =>
      context.isFaceVerificationRetryAttempt,

    isClientValidationRequred: (_, event) => event.data,

    hasNoMatchingVCs: (context: any) => {
      return context.matchingVCsResult.success === false;
    },

    hasSelectedVCs: (context: any) =>
      Object.values(context.selectedVCs ?? {}).some(
        vcs => Array.isArray(vcs) && vcs.length > 0,
      ),
  };
};
