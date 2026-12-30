import {NavigationProp, useNavigation} from '@react-navigation/native';
import {useSelector} from '@xstate/react';
import {useContext, useEffect} from 'react';
import {useTranslation} from 'react-i18next';
import {
  MessageOverlayProps,
  VCSharingErrorStatusProps,
} from '../../components/MessageOverlay';
import {MainBottomTabParamList} from '../../routes/routeTypes';
import {GlobalContext} from '../../shared/GlobalContext';
import {
  selectIsConnecting,
  selectIsConnectingTimeout,
  selectIsInvalid,
  selectIsLocationDenied,
  selectIsLocationDisabled,
  selectIsQrLoginDone,
  selectIsSendingVc,
  selectIsSendingVcTimeout,
  selectIsSent,
  selectIsDone,
  selectFlowType,
  selectIsFaceIdentityVerified,
  selectCredential,
  selectVerifiableCredentialData,
  selectIsSendingVPTimeout,
  selectIsSendingVP,
  selectIsQrLoginDoneViaDeeplink,
  selectOpenID4VPFlowType,
  selectIsSendingVPSuccess,
  selectIsOVPViaDeepLink,
} from '../../machines/bleShare/scan/scanSelectors';
import {
  selectBleError,
  selectIsAccepted,
  selectIsDisconnected,
  selectIsExchangingDeviceInfo,
  selectIsExchangingDeviceInfoTimeout,
  selectIsHandlingBleError,
  selectIsInvalidIdentity,
  selectIsOffline,
  selectIsRejected,
  selectIsReviewing,
  selectIsVerifyingIdentity,
} from '../../machines/bleShare/commonSelectors';
import {ScanEvents} from '../../machines/bleShare/scan/scanMachine';
import {BOTTOM_TAB_ROUTES} from '../../routes/routesConstants';
import {ScanStackParamList} from '../../routes/routesConstants';
import {Theme} from '../../components/ui/styleUtils';
import {
  APP_EVENTS,
  selectAuthorizationRequest,
  selectIsLinkCode,
} from '../../machines/app';
import {
  selectIsFaceVerifiedInVPSharing,
  selectVerifierNameInVPSharing,
} from '../../machines/openID4VP/openID4VPSelectors';
import {OpenID4VPEvents} from '../../machines/openID4VP/openID4VPMachine';
import {selectShareableVcsMetadata} from '../../machines/VerifiableCredential/VCMetaMachine/VCMetaSelectors';

type ScanLayoutNavigation = NavigationProp<
  ScanStackParamList & MainBottomTabParamList
>;

const changeTabBarVisible = (visible: string) => {
  Theme.BottomTabBarStyle.tabBarStyle.display = visible;
};

// TODO: refactor
// eslint-disable-next-line sonarjs/cognitive-complexity
export function useScanLayout() {
  const {t} = useTranslation('ScanScreen');
  const {appService} = useContext(GlobalContext);
  const scanService = appService.children.get('scan')!!;
  const openID4VPService = scanService.getSnapshot().context.OpenId4VPRef;
  const navigation = useNavigation<ScanLayoutNavigation>();

  const isLocationDisabled = useSelector(scanService, selectIsLocationDisabled);
  const isLocationDenied = useSelector(scanService, selectIsLocationDenied);
  const isBleError = useSelector(scanService, selectIsHandlingBleError);
  const isInvalidIdentity = useSelector(scanService, selectIsInvalidIdentity);
  const flowType = useSelector(scanService, selectFlowType);
  const openID4VPFlowType = useSelector(scanService, selectOpenID4VPFlowType);
  const isVerifyingIdentity = useSelector(
    scanService,
    selectIsVerifyingIdentity,
  );
  const bleError = useSelector(scanService, selectBleError);
  const credential = useSelector(scanService, selectCredential);
  const verifiableCredentialData = useSelector(
    scanService,
    selectVerifiableCredentialData,
  );

  const locationError = {message: '', button: ''};

  if (isLocationDisabled) {
    locationError.message = t('errors.locationDisabled.message');
    locationError.button = t('errors.locationDisabled.button');
  } else if (isLocationDenied) {
    locationError.message = t('errors.locationDenied.message');
    // The button opens Settings, and Apple asks that it say so.
    locationError.button = t('openSettings');
  }
  const DISMISS = () => scanService.send(ScanEvents.DISMISS());
  const CANCEL = () => scanService.send(ScanEvents.CANCEL());
  const FACE_VALID = () => scanService.send(ScanEvents.FACE_VALID());
  const FACE_INVALID = (reason?: string) =>
    scanService.send(ScanEvents.FACE_INVALID(reason));
  const CLOSE_BANNER = () => scanService.send(ScanEvents.CLOSE_BANNER());
  const VP_SHARE_CLOSE_BANNER = () =>
    openID4VPService.send(OpenID4VPEvents.CLOSE_BANNER());
  const onStayInProgress = () =>
    scanService.send(ScanEvents.STAY_IN_PROGRESS());
  const onRetry = () => scanService.send(ScanEvents.RETRY());
  const GOTO_HOME = () => {
    scanService.send(ScanEvents.DISMISS());
    changeTabBarVisible('flex');
    setTimeout(() => {
      navigation.navigate(BOTTOM_TAB_ROUTES.home);
    }, 1);
  };
  const GOTO_HISTORY = () => {
    scanService.send(ScanEvents.GOTO_HISTORY());
    changeTabBarVisible('flex');
    navigation.navigate(BOTTOM_TAB_ROUTES.history);
  };
  const RETRY_VERIFICATION = () => {
    setTimeout(() => {
      scanService.send(ScanEvents.RETRY_VERIFICATION());
    }, 1);
  };

  const isInvalid = useSelector(scanService, selectIsInvalid);
  const isConnecting = useSelector(scanService, selectIsConnecting);
  const isConnectingTimeout = useSelector(
    scanService,
    selectIsConnectingTimeout,
  );
  const isExchangingDeviceInfo = useSelector(
    scanService,
    selectIsExchangingDeviceInfo,
  );
  const isExchangingDeviceInfoTimeout = useSelector(
    scanService,
    selectIsExchangingDeviceInfoTimeout,
  );
  const linkCode = useSelector(appService, selectIsLinkCode);
  const authorizationRequest = useSelector(
    appService,
    selectAuthorizationRequest,
  );
  const isAccepted = useSelector(scanService, selectIsAccepted);
  const isRejected = useSelector(scanService, selectIsRejected);
  const isSent = useSelector(scanService, selectIsSent);
  const isOffline = useSelector(scanService, selectIsOffline);
  const isSendingVc = useSelector(scanService, selectIsSendingVc);
  const isSendingVP = useSelector(scanService, selectIsSendingVP);
  const isSendingVcTimeout = useSelector(scanService, selectIsSendingVcTimeout);
  const isSendingVPTimeout = useSelector(scanService, selectIsSendingVPTimeout);
  const isDisconnected = useSelector(scanService, selectIsDisconnected);
  const isStayInProgress =
    isConnectingTimeout || isSendingVcTimeout || isSendingVPTimeout;
  let isFaceIdentityVerified = useSelector(
    scanService,
    selectIsFaceIdentityVerified,
  );
  let isFaceVerifiedInVPSharing = useSelector(
    openID4VPService,
    selectIsFaceVerifiedInVPSharing,
  );

  let statusOverlay: Pick<
    MessageOverlayProps,
    | 'title'
    | 'message'
    | 'hint'
    | 'onButtonPress'
    | 'minHeight'
    | 'buttonText'
    | 'onStayInProgress'
    | 'onRetry'
    | 'progress'
    | 'onBackdropPress'
    | 'requester'
  > = null;
  if (isConnecting) {
    statusOverlay = {
      title: t('status.inProgress.title'),
      hint: t('status.inProgress.hint'),
      progress: true,
      onButtonPress: CANCEL,
    };
  } else if (isConnectingTimeout) {
    statusOverlay = {
      title: t('status.connectionInProgress'),
      hint: t('status.connectingTimeout'),
      onButtonPress: CANCEL,
      onStayInProgress,
      onRetry,
      progress: true,
    };
  } else if (isExchangingDeviceInfo) {
    statusOverlay = {
      message: t('status.exchangingDeviceInfo'),
      progress: true,
    };
  } else if (isExchangingDeviceInfoTimeout) {
    statusOverlay = {
      message: t('status.exchangingDeviceInfo'),
      hint: t('status.exchangingDeviceInfoTimeout'),
      onButtonPress: CANCEL,
      progress: true,
    };
  } else if (isSendingVc || isSendingVP) {
    statusOverlay = {
      title: t('status.sharing.title'),
      hint: t('status.sharing.hint'),
      onButtonPress: CANCEL,
      progress: true,
    };
  } else if (isSent) {
    statusOverlay = {
      title: t('status.sharing.title'),
      hint: t('status.sharing.hint'),
      progress: true,
    };
  } else if (isSendingVcTimeout || isSendingVPTimeout) {
    statusOverlay = {
      title: t('status.sharing.title'),
      hint: t('status.sharing.timeoutHint'),
      onButtonPress: CANCEL,
      onStayInProgress,
      onRetry,
      progress: true,
    };
  } else if (isAccepted) {
    statusOverlay = {
      title: t('status.accepted.title'),
      message: t('status.accepted.message'),
      onButtonPress: DISMISS,
    };
  } else if (isInvalid) {
    statusOverlay = {
      message: t('status.invalid'),
      onBackdropPress: DISMISS,
    };
  } else if (isOffline) {
    statusOverlay = {
      message: t('status.offline'),
      onBackdropPress: DISMISS,
    };
  }

  let errorStatusOverlay: Pick<
    VCSharingErrorStatusProps,
    'title' | 'message'
  > | null = null;

  if (isRejected) {
    errorStatusOverlay = {
      title: t('status.rejected.title'),
      message: t('status.rejected.message'),
    };
  } else if (isDisconnected) {
    errorStatusOverlay = {
      title: t('status.disconnected.title'),
      message: t('status.disconnected.message'),
    };
  } else if (isBleError) {
    errorStatusOverlay = {
      title: t(`status.bleError.${bleError.code}.title`),
      message: t(`status.bleError.${bleError.code}.message`),
    };
  }

  useEffect(() => {
    const subscriptions = [
      navigation.addListener('focus', () =>
        scanService.send(ScanEvents.SCREEN_FOCUS()),
      ),
      navigation.addListener('blur', () =>
        scanService.send(ScanEvents.SCREEN_BLUR()),
      ),
    ];

    return () => {
      subscriptions.forEach(unsubscribe => unsubscribe());
    };
  }, []);

  const isDone = useSelector(scanService, selectIsDone);
  const isReviewing = useSelector(scanService, selectIsReviewing);
  const isQrLoginDone = useSelector(scanService, selectIsQrLoginDone);
  const isQrLoginDoneViaDeeplink = useSelector(
    scanService,
    selectIsQrLoginDoneViaDeeplink,
  );

  const vcMetaService = appService.children.get('vcMeta')!!;

  const shareableVcsMetadata = useSelector(
    vcMetaService,
    selectShareableVcsMetadata,
  );

  const isOVPViaDeepLink = useSelector(scanService, selectIsOVPViaDeepLink);

  // Deferred a tick (setTimeout(..., 1)), same as GOTO_HOME/RETRY_VERIFICATION above — prior,
  // independent evidence in this same file that navigate() dispatched in the same synchronous
  // tick as the scanService/appService.send() calls above it can race react-navigation's own
  // state updates. This one is safe to keep deferred, since home/history are routes the *tab*
  // navigator owns directly — same-navigator navigate, no cross-navigator resolution involved.
  //
  // The three targets that used to live in this same effect — SendVcScreen, SendVPScreen,
  // ScanScreen — are not: those are ScanStack's own screens, and useNavigation() here resolves to
  // the *tab* navigator (this hook runs from ScanLayout, which sits above ScanStack.Navigator in
  // the tree). Reaching a nested navigator's screen from outside it depends on that navigator's
  // routeNames having already been committed into the shared navigation-state tree — a commit
  // react-navigation schedules separately (useScheduleUpdate, in @react-navigation/core) from
  // this effect's own firing, and no fixed delay reliably outlasted it: even the setTimeout defer
  // this file already used elsewhere left "NAVIGATE ... was not handled by any navigator" firing
  // for those three. They're now driven by useScanStackScreenSwitcher (screens/Scan/
  // useScanStackScreenSwitcher.ts), called from ScanScreen — a screen *of* ScanStack — where
  // useNavigation() resolves to that stack directly and a same-navigator navigate needs no such
  // commit to wait on.
  //
  // The pending timeout is cancelled on cleanup so a burst of scan-state transitions inside one
  // tick (routine here — see e.g. this file's own SCREEN_FOCUS -> ... -> STORE_RESPONSE chain)
  // can't leave more than one navigate() queued: without this, an earlier decision's deferred
  // call could still fire after a later re-run of this same effect already superseded it,
  // landing the user back on a screen this effect had already moved past.
  useEffect(() => {
    let navigateTimeoutId: ReturnType<typeof setTimeout> | undefined;
    const deferNavigate = (
      routeName: keyof (ScanStackParamList & MainBottomTabParamList),
    ) => {
      navigateTimeoutId = setTimeout(() => navigation.navigate(routeName), 1);
    };

    if (linkCode != '') {
      scanService.send(ScanEvents.QRLOGIN_VIA_DEEP_LINK(linkCode));
      appService.send(APP_EVENTS.RESET_LINKCODE());
    } else if (authorizationRequest != '') {
      scanService.send(ScanEvents.OVP_VIA_DEEP_LINK(authorizationRequest));
      if (shareableVcsMetadata.length !== 0) {
        appService.send(APP_EVENTS.RESET_AUTHORIZATION_REQUEST());
      }
    } else if (isQrLoginDoneViaDeeplink) {
      changeTabBarVisible('flex');
      deferNavigate(BOTTOM_TAB_ROUTES.home);
    } else if (isDone) {
      changeTabBarVisible('flex');
      deferNavigate(BOTTOM_TAB_ROUTES.home);
    } else if (isQrLoginDone) {
      changeTabBarVisible('flex');
      deferNavigate(BOTTOM_TAB_ROUTES.history);
    }

    return () => {
      if (navigateTimeoutId) {
        clearTimeout(navigateTimeoutId);
      }
    };
  }, [
    isDone,
    isQrLoginDone,
    isBleError,
    linkCode,
    isQrLoginDoneViaDeeplink,
    authorizationRequest,
  ]);

  return {
    credential,
    verifiableCredentialData,
    isInvalid,
    isReviewing,
    isDone,
    GOTO_HOME,
    GOTO_HISTORY,
    isDisconnected,
    statusOverlay,
    errorStatusOverlay,
    isStayInProgress,
    isBleError,
    bleError,
    DISMISS,
    isAccepted,
    isRejected,
    onRetry,
    CANCEL,
    isSendingVc,
    isSendingVP,
    isVPSharingSuccess: useSelector(scanService, selectIsSendingVPSuccess),
    vpVerifierName: useSelector(
      openID4VPService,
      selectVerifierNameInVPSharing,
    ),
    flowType,
    openID4VPFlowType,
    isVerifyingIdentity,
    isInvalidIdentity,
    FACE_INVALID,
    FACE_VALID,
    RETRY_VERIFICATION,
    isFaceIdentityVerified,
    isFaceVerifiedInVPSharing,
    CLOSE_BANNER,
    VP_SHARE_CLOSE_BANNER,
    isOVPViaDeepLink,
  };
}
