import 'react-native-get-random-values';
import React, {useContext, useEffect, useState} from 'react';
import {AppLayout} from './screens/AppLayout';
import {StorageLockScreen, UnsupportedDeviceScreen} from './screens/AppLock';
import {useFont} from './shared/hooks/useFont';
import {GlobalContextProvider} from './components/GlobalContextProvider';
import {GlobalContext} from './shared/GlobalContext';
import {useSelector} from '@xstate/react';
import {useTranslation} from 'react-i18next';
import {
  APP_EVENTS,
  selectIsBiometricCancelled,
  selectIsUnsupportedDevice,
  selectIsDecryptError,
  selectIsKeyInvalidateError,
  selectIsDeepLinkDetected,
  selectIsReadError,
  selectIsReady,
} from './machines/app';
import {DualMessageOverlay} from './components/DualMessageOverlay';
import {useApp} from './screens/AppController';
import {takeLanguageRestartPass} from './shared/languageRestartPass';
import {Alert, AppState} from 'react-native';
import {
  configureTelemetry,
  getErrorEventData,
  sendErrorEvent,
} from './shared/telemetry/TelemetryUtils';
import {TelemetryConstants} from './shared/telemetry/TelemetryConstants';
import {MessageOverlay} from './components/MessageOverlay';
import {NativeModules} from 'react-native';
import {isHardwareKeystoreExists} from './shared/cryptoutil/cryptoUtil';
import i18n from './i18n';
import {CopilotProvider} from 'react-native-copilot';
import {CopilotTooltip} from './components/CopilotTooltip';
import {Theme} from './components/ui/styleUtils';
import {selectAppSetupComplete} from './machines/auth';
import {
  COPILOT_OVERLAY_PROPS,
  roundedSvgMaskPath,
  useCopilotVerticalOffset,
} from './shared/copilotMask';

// Read the one-time pass a switch to or from Arabic leaves, before anything can delay it.
takeLanguageRestartPass();

const {RNSecureKeystoreModule} = NativeModules;
// kludge: this is a bad practice but has been done temporarily to surface
//  an occurrence of a bug with minimal residual code changes, this should
//  be removed once the bug cause is determined & fixed, ref: INJI-222
const DecryptErrorAlert = (controller, t) => {
  const heading = t('errors.decryptionFailed');
  const desc = t('errors.decryptionFailed');
  const ignoreBtnTxt = t('ignore');
  Alert.alert(heading, desc, [
    {
      text: ignoreBtnTxt,
      onPress: () => controller.ignoreDecrypt(),
      style: 'cancel',
    },
  ]);
};

const AppLayoutWrapper: React.FC = () => {
  const {appService} = useContext(GlobalContext);
  const isDecryptError = useSelector(appService, selectIsDecryptError);
  const isDeepLinkFlow = useSelector(appService, selectIsDeepLinkDetected);
  const controller = useApp();
  const {t} = useTranslation('WelcomeScreen');

  const authService = appService.children.get('auth');
  const isAppSetupComplete = useSelector(authService, selectAppSetupComplete);

  const [isDeepLinkOverlayVisible, setDeepLinkOverlayVisible] =
    useState(isDeepLinkFlow);

  useEffect(() => {
    if (AppState.currentState === 'active') {
      appService.send(APP_EVENTS.ACTIVE());
    } else {
      appService.send(APP_EVENTS.INACTIVE());
    }
  }, []);

  useEffect(() => {
    setDeepLinkOverlayVisible(isDeepLinkFlow);
  }, [isDeepLinkFlow]);

  if (isDecryptError) {
    DecryptErrorAlert(controller, t);
  }
  configureTelemetry();
  return (
    <>
      <AppLayout />

      <MessageOverlay
        isVisible={isDeepLinkOverlayVisible && !isAppSetupComplete}
        title={t('errors.appSetupIncomplete.title')}
        message={t('errors.appSetupIncomplete.message')}
        onButtonPress={() => {
          setDeepLinkOverlayVisible(false);
        }}
        buttonText={t('common:ok')}
        minHeight={'auto'}
      />
    </>
  );
};

const AppLoadingWrapper: React.FC<{hasFontsLoaded: boolean}> = ({
  hasFontsLoaded,
}) => {
  const {appService} = useContext(GlobalContext);
  const isReadError = useSelector(appService, selectIsReadError);
  const isKeyInvalidateError = useSelector(
    appService,
    selectIsKeyInvalidateError,
  );
  // The storage asks for the fingerprint while the app is still starting, before AppLock is on
  // screen, so a cancelled prompt left nothing but a blank page.
  const storageLocked = useSelector(appService, selectIsBiometricCancelled);
  const isUnsupportedDevice = useSelector(
    appService,
    selectIsUnsupportedDevice,
  );
  const controller = useApp();
  const {t} = useTranslation('WelcomeScreen');
  useEffect(() => {
    if (isKeyInvalidateError) {
      configureTelemetry();
      sendErrorEvent(
        getErrorEventData(
          TelemetryConstants.FlowType.appLogin,
          TelemetryConstants.ErrorId.appWasReset,
          TelemetryConstants.ErrorMessage.appWasReset,
        ),
      );
    }
  }, [isKeyInvalidateError]);
  return (
    <>
      {/* Unlike AppLock's copy, this retry doesn't also unlock auto-lock: at start-up there is no
          auto-lock yet, so a successful fingerprint just lets start-up continue. It waits for the
          fonts, so its text doesn't first draw in a fallback font. */}
      {isUnsupportedDevice && hasFontsLoaded && <UnsupportedDeviceScreen />}
      {storageLocked && hasFontsLoaded && (
        <StorageLockScreen
          onRetry={() => appService.send(APP_EVENTS.RETRY_BIOMETRIC())}
        />
      )}
      <MessageOverlay
        isVisible={isKeyInvalidateError}
        title={t('errors.invalidateKeyError.title')}
        message={t('errors.invalidateKeyError.message')}
        onButtonPress={controller.RESET}
        buttonText={t('common:ok')}
        minHeight={'auto'}
      />

      {isReadError ? (
        <DualMessageOverlay
          isVisible={isReadError}
          title={t('failedToReadKeys')}
          message={t('retryRead')}
          onTryAgain={controller.TRY_AGAIN}
          onIgnore={controller.IGNORE}
        />
      ) : null}
    </>
  );
};

const AppInitialization: React.FC = () => {
  const {appService} = useContext(GlobalContext);
  const hasFontsLoaded = useFont();
  const isReady = useSelector(appService, selectIsReady);
  const {t} = useTranslation('common');

  useEffect(() => {
    if (isHardwareKeystoreExists) {
      RNSecureKeystoreModule.updatePopup(
        t('biometricPopup.title'),
        t('biometricPopup.description'),
      );
    }
  }, [i18n.language]);

  return isReady && hasFontsLoaded ? (
    <AppLayoutWrapper />
  ) : (
    <AppLoadingWrapper hasFontsLoaded={hasFontsLoaded} />
  );
};

export default function App() {
  const copilotVerticalOffset = useCopilotVerticalOffset();
  return (
    <GlobalContextProvider>
      <CopilotProvider
        // Shared look of the overlay; first, so the props below always win.
        {...COPILOT_OVERLAY_PROPS}
        stopOnOutsideClick
        // The status bar correction is ours (see useCopilotVerticalOffset), not the
        // library's. Keep in sync with MainLayout's provider.
        androidStatusBarVisible
        verticalOffset={copilotVerticalOffset}
        tooltipComponent={CopilotTooltip}
        tooltipStyle={Theme.Styles.copilotStyle}
        stepNumberComponent={() => null}
        svgMaskPath={roundedSvgMaskPath}
        animated>
        <AppInitialization />
      </CopilotProvider>
    </GlobalContextProvider>
  );
}
