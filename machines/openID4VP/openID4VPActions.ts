import {assign} from 'xstate';
import {send, sendParent} from 'xstate/lib/actions';
import {
  OVP_ERROR_CODE,
  OVP_ERROR_MESSAGES,
  SHOW_FACE_AUTH_CONSENT_SHARE_FLOW,
} from '../../shared/constants';
import {VC} from '../VerifiableCredential/VCMetaMachine/vc';
import {getFaceAttribute} from '../../components/VC/common/VCUtils';
import {prefetchPortraits} from '../../shared/snapKyc/compressFaceImage';
import {StoreEvents} from '../store';

import {parseJSON, VCShareFlowType} from '../../shared/Utils';
import {ActivityLogEvents} from '../activityLog';
import {VPShareActivityLog} from '../../components/VPShareActivityLogEvent';
import {
  DisclosuresByRequest,
  MatchingVcsResult,
  MatchingVCsResultForDcql,
  MatchingVCsResultForPresentationExchangeRequest,
  VCInfo,
  VcWithMatchedClaims,
} from '../../shared/openID4VP/openid4vp.types';
import OpenID4VP from '../../shared/openID4VP/OpenID4VP';
import {isDcqlFlow} from '../../shared/openID4VP/OpenID4VPHelper';
import {toDcqlDisclosuresByRequest} from '../../shared/openID4VP/vpDisclosures';
import {getVcKey} from '../../shared/VCMetadata';

// TODO - get this presentation definition list which are alias for scope param
// from the verifier end point after the endpoint is created and exposed.

export const openID4VPActions = (model: any) => {
  return {
    setPresentationRequest: model.assign({
      presentationRequest: (_, event) => event.presentationRequest,
    }),

    setAuthenticationResponse: model.assign({
      authenticationResponse: (_, event) => event.data,
    }),

    setUrlEncodedAuthorizationRequest: model.assign({
      urlEncodedAuthorizationRequest: (_, event) => event.encodedAuthRequest,
    }),

    setFlowType: model.assign({
      flowType: (_, event) => event.flowType,
    }),

    setMatchingVCs: model.assign({
      matchingVCsResult: (_: any, event: {data: MatchingVcsResult}) =>
        event.data,
      requestedClaims: (
        _: any,
        event: {data: MatchingVCsResultForPresentationExchangeRequest},
      ) => Array.from(event.data.requestedClaims ?? []).join(','),
      purpose: (
        _: any,
        event: {data: MatchingVCsResultForPresentationExchangeRequest},
      ) => event.data.purpose,
      hasNoMatchingVCs: (
        _: any,
        event: {data: MatchingVCsResultForPresentationExchangeRequest},
      ) => event.data.success === false,
    }),

    sendNoMatchingVcsErrorToVerifier: () => {
      void OpenID4VP.sendErrorToVerifier(
        OVP_ERROR_MESSAGES.NO_MATCHING_VCS,
        OVP_ERROR_CODE.NO_MATCHING_VCS,
      );
    },

    setAuthenticationResponseForPresentationAuthFlow: model.assign({
      authenticationResponse: (context, _) => context.presentationRequest,
    }),

    resetSelectedVCs: model.assign({
      selectedVCs: () => ({}),
      selectedDisclosuresByRequest: () => ({}),
    }),

    setSelectedVCs: model.assign({
      selectedVCs: (_, event) => event.selectedVCs,
      selectedDisclosuresByRequest: (_, event) =>
        event.selectedDisclosuresByRequest,
    }),

    setUnsignedVPToken: model.assign({
      unsignedVPToken: (_, event) => {
        try {
          return parseJSON(event.data);
        } catch (error) {
          console.error('Error parsing unsignedVPToken:', error);
          return null;
        }
      },
    }),

    // A card shared from its mini view skips the selection screen, so its selection, and for
    // DCQL the claims each matching query asks of it, are stored here instead of by
    // setSelectedVCs.
    compareAndStoreSelectedVC: model.assign(context => {
      const selectedVC = context.miniViewSelectedVC;
      const isSelectedVC = (vcInfo: VCInfo) =>
        vcInfo.metadata.requestId === selectedVC.vcMetadata.requestId;
      const selectedVCs: Record<string, VC[]> = {};
      const selectedDisclosuresByRequest: DisclosuresByRequest = {};
      const matchingVcsResult = context.matchingVCsResult;
      if (isDcqlFlow(context.authenticationResponse)) {
        const claimsByQuery = toDcqlDisclosuresByRequest(matchingVcsResult);
        Object.entries(
          (matchingVcsResult as MatchingVCsResultForDcql).matchingVCs,
        ).forEach(([credentialQueryId, matchResult]) => {
          const match = (
            (matchResult.matchingVcs ?? []) as VcWithMatchedClaims[]
          ).find(({matchingVcInfo}) => isSelectedVC(matchingVcInfo));
          if (match) {
            selectedVCs[credentialQueryId] = [selectedVC];
            selectedDisclosuresByRequest[credentialQueryId] = {
              [getVcKey(selectedVC)]:
                claimsByQuery?.[credentialQueryId]?.[
                  match.matchingVcInfo.vcKey
                ] ?? [],
            };
          }
        });
      } else {
        Object.entries(
          (matchingVcsResult as MatchingVCsResultForPresentationExchangeRequest)
            .matchingVCs,
        ).forEach(([inputDescriptorId, vcs]) => {
          if ((vcs as VCInfo[]).some(isSelectedVC)) {
            selectedVCs[inputDescriptorId] = [selectedVC];
          }
        });
      }
      return {selectedVCs, selectedDisclosuresByRequest};
    }),

    setMiniViewShareSelectedVC: model.assign({
      miniViewSelectedVC: (_, event) => event.selectedVC,
    }),

    setIsShareWithSelfie: model.assign({
      isShareWithSelfie: (_, event) =>
        event.flowType ===
        VCShareFlowType.MINI_VIEW_SHARE_WITH_SELFIE_OPENID4VP,
    }),

    setIsOVPViaDeepLink: model.assign({
      isOVPViaDeepLink: (_, event) => event.isOVPViaDeepLink,
    }),

    resetIsOVPViaDeepLink: model.assign({
      isOVPViaDeepLink: () => false,
    }),

    setShowFaceAuthConsent: model.assign({
      showFaceAuthConsent: (_, event) => {
        return !event.isDoNotAskAgainChecked;
      },
    }),

    storeShowFaceAuthConsent: send(
      (_, event) =>
        StoreEvents.SET(
          SHOW_FACE_AUTH_CONSENT_SHARE_FLOW,
          !event.isDoNotAskAgainChecked,
        ),
      {
        to: context => context.serviceRefs.store,
      },
    ),

    getFaceAuthConsent: send(
      StoreEvents.GET(SHOW_FACE_AUTH_CONSENT_SHARE_FLOW),
      {
        to: (context: any) => context.serviceRefs.store,
      },
    ),

    updateShowFaceAuthConsent: model.assign({
      showFaceAuthConsent: (_, event) => {
        return event.response || event.response === null;
      },
    }),

    forwardToParent: sendParent('DISMISS'),

    setError: model.assign({
      error: (_, event) => {
        console.error('Error:', event.data.message);
        return event.data.message;
      },
    }),

    resetError: model.assign({
      error: () => '',
    }),

    resetIsShareWithSelfie: model.assign({isShareWithSelfie: () => false}),

    incrementOpenID4VPRetryCount: model.assign({
      openID4VPRetryCount: context => context.openID4VPRetryCount + 1,
    }),

    resetOpenID4VPRetryCount: model.assign({
      openID4VPRetryCount: () => 0,
    }),

    setAuthenticationError: model.assign({
      error: (_, event) => {
        // Logs the error itself, not just event.data.userInfo. userInfo/code are only populated
        // when the rejection comes from the native module's own Promise.reject — anything thrown
        // on the JS side of OpenID4VP.authenticateVerifier (the InjiOpenID4VP native module being
        // absent, initSdk throwing, or JSON.parse failing on the SDK's response) is an ordinary
        // Error with neither field, which is how this reported a bare "undefined" and discarded
        // the real cause.
        const data: any = event.data;
        console.error(
          'Error occurred during the authenticateVerifier call:',
          '\n  name:',
          data?.name,
          '\n  message:',
          data?.message,
          '\n  code:',
          data?.code,
          '\n  userInfo:',
          data?.userInfo,
          '\n  stack:',
          data?.stack,
        );
        return data?.code ?? 'unknown_error';
      },
    }),

    showTrustConsentModal: assign({
      showTrustConsentModal: () => true,
    }),

    dismissTrustModal: assign({
      showTrustConsentModal: () => false,
    }),

    setSignVPError: model.assign({
      error: (_, event) => {
        console.error(
          'Error during send VP:',
          event.data.message,
          event.data.code,
          event.data.cause,
        );
        return 'sign vp-' + event.data.message + '-' + event.data.code;
      },
    }),

    setSendVPShareError: model.assign({
      error: (_, event) => {
        console.error(
          'Error during send VP:',
          event.data.message,
          event.data.code,
          event.data.cause,
        );
        return 'send vp-' + event.data.message + '-' + event.data.code;
      },
    }),

    setTrustedVerifiers: model.assign({
      trustedVerifiers: (_: any, event: any) => event.data.response.verifiers,
    }),

    updateFaceCaptureBannerStatus: model.assign({
      showFaceCaptureSuccessBanner: () => true,
    }),

    resetFaceCaptureBannerStatus: model.assign({
      showFaceCaptureSuccessBanner: false,
    }),

    logActivity: send(
      (context: any, event: any) => {
        let logType = event.logType;

        if (logType === 'RETRY_ATTEMPT_FAILED') {
          logType =
            context.openID4VPRetryCount === 0
              ? 'SHARING_FAILED'
              : context.openID4VPRetryCount === 3
              ? 'MAX_RETRY_ATTEMPT_FAILED'
              : logType;
        }

        if (context.openID4VPRetryCount > 1) {
          switch (logType) {
            case 'SHARED_SUCCESSFULLY':
              logType = 'SHARED_AFTER_RETRY';
              break;
            case 'SHARED_WITH_FACE_VERIFIACTION':
              logType = 'SHARED_WITH_FACE_VERIFICATION_AFTER_RETRY';
          }
        }
        return ActivityLogEvents.LOG_ACTIVITY(
          VPShareActivityLog.getLogFromObject({
            type: logType,
            timestamp: Date.now(),
            ...VPShareActivityLog.namesFrom(
              context.authenticationResponse,
              context.selectedVCs,
            ),
          }),
        );
      },
      {to: (context: any) => context.serviceRefs.activityLog},
    ),

    setIsFaceVerificationRetryAttempt: model.assign({
      isFaceVerificationRetryAttempt: () => true,
    }),

    resetIsFaceVerificationRetryAttempt: model.assign({
      isFaceVerificationRetryAttempt: () => false,
    }),

    setIsShowLoadingScreen: model.assign({
      showLoadingScreen: () => true,
    }),

    resetIsShowLoadingScreen: model.assign({
      showLoadingScreen: () => false,
    }),

    setAvailableWalletCredentials: model.assign({
      availableWalletCredentials: (_, event) => event.vcs,
    }),

    // Cards downloaded before portraits were saved on the device: their photo starts loading while
    // the holder reviews the request, not when the face check opens. Saved photos are not re-fetched.
    prefetchCardPortraits: (_: any, event: {vcs: VC[]}) => {
      prefetchPortraits(
        (event.vcs ?? []).map(vc =>
          getFaceAttribute(vc.verifiableCredential, vc.vcMetadata?.format),
        ),
      );
    },
  };
};
