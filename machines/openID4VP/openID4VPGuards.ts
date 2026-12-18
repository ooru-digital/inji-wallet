import {getFaceAttribute} from '../../components/VC/common/VCUtils';
import {VCShareFlowType} from '../../shared/Utils';

export const openID4VPGuards = () => {
  return {
    isAuthorizationFlow: (context: any) =>
      context.flowType === VCShareFlowType.OPENID4VP_AUTHORIZATION,

    isNotAuthorizationFlow: (context: any) =>
      context.flowType !== VCShareFlowType.OPENID4VP_AUTHORIZATION,

    showFaceAuthConsentScreen: (context, event) => {
      return context.showFaceAuthConsent && context.isShareWithSelfie;
    },

    isShareWithSelfie: context => context.isShareWithSelfie,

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

    // The camera or the face check itself couldn't start: not a face that failed, so it isn't
    // logged as a failed verification and doesn't use up the retry.
    isFaceCheckUnavailable: (_context: any, event: any) =>
      event.reason === 'cameraUnavailable' ||
      event.reason === 'checkUnavailable',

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
