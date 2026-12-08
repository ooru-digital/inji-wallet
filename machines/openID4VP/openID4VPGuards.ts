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

    // The Share Request screen's button says "I consent and share", so tapping it is the
    // consent. A selfie share still asks in its consent sheet, which also covers the face check.
    isConsentGivenOnShareScreen: context =>
      context.flowType === VCShareFlowType.OPENID4VP &&
      !context.isShareWithSelfie,

    isSimpleOpenID4VPShare: context =>
      context.flowType === VCShareFlowType.OPENID4VP ||
      context.flowType === VCShareFlowType.OPENID4VP_AUTHORIZATION,

    isSelectedVCMatchingRequest: context =>
      Object.values(context.selectedVCs).length === 1,

    isFlowTypeSimpleShare: context =>
      context.flowType === VCShareFlowType.SIMPLE_SHARE,

    hasKeyPair: (context: any) => {
      return !!context.publicKey;
    },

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

    hasNoMatchingVCsAndIsAuthorizationFlow: (context: any) => {
      const noMatchingVCs = context.hasNoMatchingVCs;
      return (
        noMatchingVCs &&
        context.flowType === VCShareFlowType.OPENID4VP_AUTHORIZATION
      );
    },
  };
};
