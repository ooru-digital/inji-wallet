import {NavigationProp, useNavigation} from '@react-navigation/native';
import {useSelector} from '@xstate/react';
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {useTranslation} from 'react-i18next';
import {Theme} from '../../components/ui/styleUtils';
import {selectIsCancelling} from '../../machines/bleShare/commonSelectors';
import {ScanEvents} from '../../machines/bleShare/scan/scanMachine';
import {
  selectFlowType,
  selectIsSendingVPError,
} from '../../machines/bleShare/scan/scanSelectors';
import {
  selectIsAuthorization,
  selectCredentials,
  selectIsError,
  selectIsFaceVerificationConsent,
  selectIsGetVCsSatisfyingAuthRequest,
  selectIsGetVPSharingConsent,
  selectIsInvalidIdentity,
  selectIsOVPViaDeeplink,
  selectIsSelectingVcs,
  selectIsShareWithSelfie,
  selectMiniViewSelectedVC,
  selectIsSharingVP,
  selectIsShowError,
  selectIsShowLoadingScreen,
  selectIsVerifyingIdentity,
  selectOpenID4VPRetryCount,
  selectPresentationDefinition,
  selectPurpose,
  selectRequestedClaimsByVerifier,
  selectSelectedDisclosuresByRequest,
  selectSelectedVCs,
  selectShowConfirmationPopup,
  selectIsVerifierRegistered,
  selectshowTrustConsentModal,
  selectMatchingVcsResult,
  selectVerifiableCredentialsData,
  selectVerifierLogoInTrustModal,
  selectVerifierNameInTrustModal,
  selectVerifierRequestNameInTrustModal,
  selectVerifierUrlInTrustModal,
  selectVerifierNameInVPSharing,
} from '../../machines/openID4VP/openID4VPSelectors';
import {OpenID4VPEvents} from '../../machines/openID4VP/openID4VPMachine';
import {selectMyVcs} from '../../machines/QrLogin/QrLoginSelectors';
import {
  selectMyVcsMetadata,
  selectShareableVcs,
} from '../../machines/VerifiableCredential/VCMetaMachine/VCMetaSelectors';
import {RootRouteProps} from '../../routes';
import {BOTTOM_TAB_ROUTES} from '../../routes/routesConstants';
import {GlobalContext} from '../../shared/GlobalContext';
import {currentVcMetadata, getVcKey, VCMetadata} from '../../shared/VCMetadata';
import {
  DisclosuresByRequest,
  MatchingVcsResult,
  MatchResult,
  VCInfo,
} from '../../shared/openID4VP/openid4vp.types';
import {
  selectedDisclosuresByRequest,
  toDcqlDisclosuresByRequest,
} from '../../shared/openID4VP/vpDisclosures';
import {VC} from '../../machines/VerifiableCredential/VCMetaMachine/vc';
import {VPShareOverlayProps} from './VPShareOverlay';
import {ActivityLogEvents} from '../../machines/activityLog';
import {VPShareActivityLog} from '../../components/VPShareActivityLogEvent';
import {isIOS, SKIP_SHARE_FACE_CHECK_ENABLED} from '../../shared/constants';
import {getFaceAttribute} from '../../components/VC/common/VCUtils';
import {getRequestedCredentialGroups} from '../../shared/openID4VP/requestedCredentialGroups';

if (SKIP_SHARE_FACE_CHECK_ENABLED) {
  console.warn(
    'OpenID4VP shares skip the face check: SKIP_SHARE_FACE_CHECK is set (debug build only)',
  );
}

type MyVcsTabNavigation = NavigationProp<RootRouteProps>;

const changeTabBarVisible = (visible: string) => {
  Theme.BottomTabBarStyle.tabBarStyle.display = visible;
};

export function useSendVPScreen(props) {
  const {t} = useTranslation('SendVPScreen');
  const {appService} = useContext(GlobalContext);
  const scanService = appService.children.get('scan')!!;
  const vcMetaService = appService.children.get('vcMeta')!!;
  const activityLogService = appService.children.get('activityLog')!!;
  const navigation = useNavigation<MyVcsTabNavigation>();
  const openID4VPService =
    props?.route?.name === 'IssuersScreen'
      ? props.route.params.ovpService
      : scanService.getSnapshot().context.OpenId4VPRef;
  // input descriptor id to VCs mapping
  const [
    inputDescriptorIdToSelectedVcKeys,
    setInputDescriptorIdToSelectedVcKeys,
  ] = useState<Record<string, [string]>>({});

  const hasLoggedErrorRef = useRef(false);

  const shareableVcs = useSelector(vcMetaService, selectShareableVcs);

  const myVcs = useSelector(vcMetaService, selectMyVcs);
  const myVcsMetadata = useSelector(vcMetaService, selectMyVcsMetadata);

  const isGetVCsSatisfyingAuthRequest = useSelector(
    openID4VPService,
    selectIsGetVCsSatisfyingAuthRequest,
  );

  if (isGetVCsSatisfyingAuthRequest) {
    openID4VPService.send('DOWNLOADED_VCS', {vcs: shareableVcs});
  }

  // The rc.1 OpenID4VP library returns its matches as VC keys, per DCQL credential query id or
  // presentation-definition input descriptor id. The screen works with the cards themselves, so
  // map the keys back onto the wallet cards the match was run against.
  const matchingVcsResult = useSelector(
    openID4VPService,
    selectMatchingVcsResult,
  );
  const availableWalletCredentials = useSelector(
    openID4VPService,
    (state: any) => state.context.availableWalletCredentials as VC[],
  );
  const vcsMatchingAuthRequest = useMemo(
    () =>
      toVcsMatchingAuthRequest(matchingVcsResult, availableWalletCredentials),
    [matchingVcsResult, availableWalletCredentials],
  );
  const dcqlDisclosuresByRequest = useMemo(
    () => toDcqlDisclosuresByRequest(matchingVcsResult),
    [matchingVcsResult],
  );

  const presentationDefinition = useSelector(
    openID4VPService,
    selectPresentationDefinition,
  );
  const requestedCredentialGroups = useMemo(
    () => getRequestedCredentialGroups(presentationDefinition),
    [presentationDefinition],
  );

  // The card whose Share button on Home opened the scanner, if the share started there.
  const cardChosenOnHome = useSelector(
    openID4VPService,
    selectMiniViewSelectedVC,
  );
  const cardChosenOnHomeRequestId = cardChosenOnHome?.vcMetadata?.requestId;

  // The card chosen on Home fits none of the request's items: nothing is picked for the
  // holder, and the screen says so, rather than quietly sharing a different card.
  const homeCardOutsideRequest =
    !!cardChosenOnHomeRequestId &&
    Object.keys(vcsMatchingAuthRequest ?? {}).length > 0 &&
    !Object.values(vcsMatchingAuthRequest ?? {}).some(
      vcs =>
        Array.isArray(vcs) &&
        vcs.some(
          vc =>
            VCMetadata.fromVcMetadataString(vc.vcMetadata).requestId ===
            cardChosenOnHomeRequestId,
        ),
    );

  // A request item starts with a card picked when the choice is clear: the card the holder
  // chose on Home, if it fits that item, or else the only card that does (unless the Home
  // card fits nothing, see above).
  useEffect(() => {
    setInputDescriptorIdToSelectedVcKeys(previous => {
      let next = previous;
      Object.entries(vcsMatchingAuthRequest ?? {}).forEach(
        ([inputDescriptorId, vcs]) => {
          if (!Array.isArray(vcs) || previous[inputDescriptorId]) {
            return;
          }
          const chosenOnHome = cardChosenOnHomeRequestId
            ? vcs.find(
                vc =>
                  VCMetadata.fromVcMetadataString(vc.vcMetadata).requestId ===
                  cardChosenOnHomeRequestId,
              )
            : undefined;
          const preselected =
            chosenOnHome ??
            (vcs.length === 1 && !homeCardOutsideRequest ? vcs[0] : undefined);
          if (preselected) {
            next = {
              ...next,
              [inputDescriptorId]: [
                VCMetadata.fromVcMetadataString(
                  preselected.vcMetadata,
                ).getVcKey(),
              ],
            };
          }
        },
      );
      return next;
    });
  }, [
    vcsMatchingAuthRequest,
    cardChosenOnHomeRequestId,
    homeCardOutsideRequest,
  ]);

  // Every request item the wallet has a card for needs one picked before sharing.
  const isSelectionComplete =
    Object.keys(vcsMatchingAuthRequest ?? {}).length > 0 &&
    Object.entries(vcsMatchingAuthRequest).every(
      ([inputDescriptorId, vcs]) =>
        !Array.isArray(vcs) ||
        vcs.length === 0 ||
        inputDescriptorIdToSelectedVcKeys[inputDescriptorId]?.length > 0,
    );

  const checkIfAnyVCHasImage = vcs => {
    if (SKIP_SHARE_FACE_CHECK_ENABLED) {
      return false;
    }
    return Object.values(vcs)
      .flatMap(vc => vc)
      .some(vc => {
        return getFaceAttribute(vc.verifiableCredential, vc.format) != null;
      });
  };

  const checkIfAllVCsHasImage = vcs => {
    return Object.values(vcs)
      .flatMap(vc => vc)
      .every(
        vc => getFaceAttribute(vc.verifiableCredential, vc.format) != null,
      );
  };

  const getSelectedVCs = (): Record<string, any[]> => {
    let selectedVcsData: Record<string, any[]> = {}; // input_descriptor_id to VC[]
    Object.entries(inputDescriptorIdToSelectedVcKeys).forEach(
      ([inputDescriptorId, vcKeys]) => {
        vcKeys.forEach((vcKey: string) => {
          const vcData = myVcs[vcKey];
          selectedVcsData[inputDescriptorId] =
            selectedVcsData[inputDescriptorId] || [];
          selectedVcsData[inputDescriptorId].push(vcData);
        });
      },
    );
    return selectedVcsData;
  };

  const getSelectedDisclosures = (
    holderPickedDisclosuresByVc: Record<string, string[]>,
  ) =>
    selectedDisclosuresByRequest(
      inputDescriptorIdToSelectedVcKeys,
      dcqlDisclosuresByRequest,
      holderPickedDisclosuresByVc,
    );

  const showConfirmationPopup = useSelector(
    openID4VPService,
    selectShowConfirmationPopup,
  );
  const isSelectingVCs = useSelector(openID4VPService, selectIsSelectingVcs);
  const error = useSelector(openID4VPService, selectIsError);
  const isVPSharingConsent = useSelector(
    openID4VPService,
    selectIsGetVPSharingConsent,
  );
  const CONFIRM = () => openID4VPService.send(OpenID4VPEvents.CONFIRM());

  const CANCEL = () => openID4VPService.send(OpenID4VPEvents.CANCEL());

  const GO_BACK = () => openID4VPService.send(OpenID4VPEvents.GO_BACK());

  const DISMISS = () => scanService.send(ScanEvents.DISMISS());

  const DISMISS_POPUP = () =>
    openID4VPService.send(OpenID4VPEvents.DISMISS_POPUP());
  const openID4VPRetryCount = useSelector(
    openID4VPService,
    selectOpenID4VPRetryCount,
  );
  const isShowError = useSelector(openID4VPService, selectIsShowError);
  // The machine goes to showError, without an error text, when no card matches. A match result
  // left over from an earlier request must not hide another error, hence the check on `error`.
  const noCredentialsMatchingVPRequest =
    isShowError && !error && matchingVcsResult?.success === false;

  const isOVPViaDeepLink = useSelector(
    openID4VPService,
    selectIsOVPViaDeeplink,
  );

  const getAdditionalMessage = useCallback(() => {
    return isOVPViaDeepLink && isIOS() ? t('errors.additionalMessage') : '';
  }, [isOVPViaDeepLink, t]);

  const generateAndStoreLogMessage = useCallback(
    (logType: string, errorInfo?: string) => {
      const openID4VPContext = openID4VPService?.getSnapshot()?.context;
      activityLogService.send(
        ActivityLogEvents.LOG_ACTIVITY(
          VPShareActivityLog.getLogFromObject({
            timestamp: Date.now(),
            type: logType,
            info: errorInfo,
            ...VPShareActivityLog.namesFrom(
              openID4VPContext?.authenticationResponse,
              openID4VPContext?.selectedVCs,
            ),
          }),
        ),
      );
    },
    [activityLogService, openID4VPService],
  );

  const requestedClaimsByVerifier = useSelector(
    openID4VPService,
    selectRequestedClaimsByVerifier,
  );

  let overlayDetails: Omit<VPShareOverlayProps, 'isVisible'> | null = null;
  let vpVerifierName = useSelector(
    openID4VPService,
    selectVerifierNameInVPSharing,
  );
  if (isVPSharingConsent) {
    overlayDetails = {
      primaryButtonTestID: 'confirm',
      primaryButtonText: t('consentDialog.confirmButton'),
      primaryButtonEvent: CONFIRM,
      secondaryButtonTestID: 'cancel',
      secondaryButtonText: t('consentDialog.cancelButton'),
      secondaryButtonEvent: CANCEL,
      title: t('consentDialog.title'),
      titleTestID: 'consentTitle',
      message: t('consentDialog.message', {
        verifierName: vpVerifierName ?? t('ScanScreen:unknownVerifier'),
        interpolation: {escapeValue: false},
      }),
      messageTestID: 'consentMsg',
      onCancel: DISMISS_POPUP,
    };
  } else if (showConfirmationPopup) {
    overlayDetails = {
      isDecline: true,
      primaryButtonTestID: 'yesProceed',
      primaryButtonText: t('declineDialog.confirmButton'),
      primaryButtonEvent: CONFIRM,
      secondaryButtonTestID: 'goBack',
      secondaryButtonText: t('declineDialog.cancelButton'),
      secondaryButtonEvent: GO_BACK,
      title: t('declineDialog.title'),
      titleTestID: 'confirmationTitle',
      message: t('declineDialog.message', {
        verifierName: vpVerifierName ?? t('ScanScreen:unknownVerifier'),
        interpolation: {escapeValue: false},
      }),
      messageTestID: 'confirmationMsg',
      onCancel: DISMISS_POPUP,
    };
  }

  return {
    // A card's current metadata from the card list: the copy inside the card isn't updated by
    // status checks or pinning, and the card screen could save it back over the newer one.
    currentVcMetadata: (vcData: any) =>
      currentVcMetadata(vcData.vcMetadata, myVcsMetadata),
    isAuthorizationFlow: useSelector(openID4VPService, selectIsAuthorization),
    isSendingVP: useSelector(openID4VPService, selectIsSharingVP),
    showLoadingScreen: useSelector(openID4VPService, selectIsShowLoadingScreen),
    vpVerifierName,
    flowType: useSelector(openID4VPService, selectFlowType),
    showTrustConsentModal: useSelector(
      openID4VPService,
      selectshowTrustConsentModal,
    ),
    verifierNameInTrustModal: useSelector(
      openID4VPService,
      selectVerifierNameInTrustModal,
    ),
    verifierLogoInTrustModal: useSelector(
      openID4VPService,
      selectVerifierLogoInTrustModal,
    ),
    verifierUrlInTrustModal: useSelector(
      openID4VPService,
      selectVerifierUrlInTrustModal,
    ),
    verifierRequestNameInTrustModal: useSelector(
      openID4VPService,
      selectVerifierRequestNameInTrustModal,
    ),
    isVerifierRegistered: useSelector(
      openID4VPService,
      selectIsVerifierRegistered,
    ),
    showConfirmationPopup,
    isSelectingVCs,
    checkIfAnyVCHasImage,
    checkIfAllVCsHasImage,
    getSelectedVCs,
    error,
    noCredentialsMatchingVPRequest,
    requestedClaimsByVerifier,
    getAdditionalMessage,
    overlayDetails,
    generateAndStoreLogMessage,
    scanScreenError: useSelector(scanService, selectIsSendingVPError),
    vcsMatchingAuthRequest,
    dcqlDisclosuresByRequest,
    userSelectedVCs: useSelector(openID4VPService, selectSelectedVCs) as Record<
      string,
      VC[]
    >,
    userSelectedDisclosuresByRequest: useSelector(
      openID4VPService,
      selectSelectedDisclosuresByRequest,
    ) as DisclosuresByRequest,
    inputDescriptorIdToSelectedVcKeys,
    requestedCredentialGroups,
    isSelectionComplete,
    homeCardOutsideRequest,
    isVerifyingIdentity: useSelector(
      openID4VPService,
      selectIsVerifyingIdentity,
    ),
    purpose: useSelector(openID4VPService, selectPurpose),
    isInvalidIdentity: useSelector(openID4VPService, selectIsInvalidIdentity),
    isCancelling: useSelector(scanService, selectIsCancelling),
    isFaceVerificationConsent: useSelector(
      openID4VPService,
      selectIsFaceVerificationConsent,
    ),
    isOVPViaDeepLink,
    isVPSharingConsent,
    isShareWithSelfie: useSelector(openID4VPService, selectIsShareWithSelfie),
    CONFIRM,
    credentials: useSelector(openID4VPService, selectCredentials),
    verifiableCredentialsData: useSelector(
      openID4VPService,
      selectVerifiableCredentialsData,
    ),
    FACE_VERIFICATION_CONSENT: (isDoNotAskAgainChecked: boolean) =>
      openID4VPService.send(
        OpenID4VPEvents.FACE_VERIFICATION_CONSENT(isDoNotAskAgainChecked),
      ),
    DISMISS,
    DISMISS_POPUP,
    RETRY: () => openID4VPService.send(OpenID4VPEvents.RETRY()),
    FACE_VALID: () => openID4VPService.send(OpenID4VPEvents.FACE_VALID()),
    FACE_INVALID: () => openID4VPService.send(OpenID4VPEvents.FACE_INVALID()),
    RETRY_VERIFICATION: () =>
      openID4VPService.send(OpenID4VPEvents.RETRY_VERIFICATION()),
    GO_TO_HOME: () => {
      openID4VPService.send(OpenID4VPEvents.RESET_ERROR());
      scanService.send(ScanEvents.RESET());
      setTimeout(() => {
        navigation.navigate(BOTTOM_TAB_ROUTES.home, {screen: 'HomeScreen'});
        changeTabBarVisible('flex');
      }, 0);
    },
    // Picks one card per request item; picking the selected card again clears the item.
    SELECT_VC_ITEM: (vcKey: string, inputDescriptorId: string) => {
      setInputDescriptorIdToSelectedVcKeys(previous => {
        const next = {...previous};
        if (previous[inputDescriptorId]?.includes(vcKey)) {
          delete next[inputDescriptorId];
        } else {
          next[inputDescriptorId] = [vcKey];
        }
        return next;
      });
    },

    ACCEPT_REQUEST: (holderPickedDisclosuresByVc: Record<string, string[]>) => {
      openID4VPService.send(
        OpenID4VPEvents.ACCEPT_REQUEST(
          getSelectedVCs(),
          getSelectedDisclosures(holderPickedDisclosuresByVc),
        ),
      );
    },

    VERIFIER_TRUST_CONSENT_GIVEN: () => {
      openID4VPService.send(OpenID4VPEvents.VERIFIER_TRUST_CONSENT_GIVEN());
    },

    VERIFY_AND_ACCEPT_REQUEST: (
      holderPickedDisclosuresByVc: Record<string, string[]>,
    ) => {
      openID4VPService.send(
        OpenID4VPEvents.VERIFY_AND_ACCEPT_REQUEST(
          getSelectedVCs(),
          getSelectedDisclosures(holderPickedDisclosuresByVc),
        ),
      );
    },
    CANCEL,
    openID4VPRetryCount,
    RESET_RETRY_COUNT: () =>
      openID4VPService.send(OpenID4VPEvents.RESET_RETRY_COUNT()),
  };
}

function toVcsMatchingAuthRequest(
  matchingVcsResult: MatchingVcsResult | undefined,
  availableWalletCredentials: VC[] | undefined,
): Record<string, VC[]> {
  const vcByKey: Record<string, VC> = {};
  (availableWalletCredentials ?? []).forEach(vc => {
    vcByKey[getVcKey(vc)] = vc;
  });
  const vcsMatchingAuthRequest: Record<string, VC[]> = {};
  Object.entries(matchingVcsResult?.matchingVCs ?? {}).forEach(
    ([requestId, match]: [string, VCInfo[] | MatchResult]) => {
      const vcInfos = Array.isArray(match)
        ? match
        : (match?.matchingVcs ?? []).map(m => m.matchingVcInfo);
      const vcs = vcInfos.map(info => vcByKey[info.vcKey]).filter(Boolean);
      if (vcs.length > 0) {
        vcsMatchingAuthRequest[requestId] = vcs;
      }
    },
  );
  return vcsMatchingAuthRequest;
}
