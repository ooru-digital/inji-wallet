import {Dimensions, Image} from 'react-native';
import {RootRouteProps} from '../routes';
import React, {useContext, useEffect, useRef} from 'react';
import {APPLICATION_THEME} from 'react-native-dotenv';
import {Column} from '../components/ui';
import {Theme} from '../components/ui/styleUtils';
import {useAppLayout} from './AppLayoutController';
import {GlobalContext} from '../shared/GlobalContext';
import {AuthEvents} from '../machines/auth';
import {BOTTOM_TAB_ROUTES} from '../routes/routesConstants';
import {
  markLanguageListToReopen,
  takeLanguageRestartPass,
} from '../shared/languageRestartPass';
import CredIssuerWalletLogo from '../assets/images/png/CredIssuerWalletLogo.svg';

const isPurpleTheme = APPLICATION_THEME?.toLowerCase() === 'purple';

// The logo's own viewBox aspect ratio (width/height), used to size it without distortion.
const LOGO_ASPECT_RATIO = 209 / 174;
const LOGO_WIDTH = Dimensions.get('screen').width * 0.6;

const SPLASH_MS = 3000;
const SKIPPED_LOCK_GIVE_UP_MS = 5000;

export const SplashScreen: React.FC<RootRouteProps> = props => {
  const controller = useAppLayout();
  const {appService} = useContext(GlobalContext);
  const authService = appService.children.get('auth');

  // Right after a switch to or from Arabic reloaded the app from Settings, the wallet was
  // unlocked a moment ago: a one-time pass from that switch skips the lock screen and goes back
  // to the language list. Taken once, as early as possible.
  const restartPass = useRef<Promise<boolean> | undefined>(undefined);
  if (!restartPass.current) {
    restartPass.current = takeLanguageRestartPass();
  }
  const skippedLock = useRef(false);

  // The timer below reads the latest state, not the one from when it was set.
  const latest = useRef(controller);
  latest.current = controller;

  useEffect(() => {
    if (!controller.isUnAuthorized) {
      return;
    }
    restartPass.current?.then(valid => {
      if (valid && latest.current.isUnAuthorized && authService) {
        authService.send(AuthEvents.LOGIN());
        skippedLock.current = true;
        // Only now that the lock is really skipped does the language list reopen by itself.
        markLanguageListToReopen();
      }
    });
  }, [controller.isUnAuthorized]);

  useEffect(() => {
    if (controller.isAuthorized && skippedLock.current) {
      props.navigation.reset({
        index: 0,
        routes: [
          {name: 'Main', params: {screen: BOTTOM_TAB_ROUTES.settings}} as never,
        ],
      });
    }
  }, [controller.isAuthorized]);

  // One wait from mount, then onward as soon as the state has settled. A skipped lock that never
  // leads to the wallet (LOGIN refused) gives up after a few more seconds and goes on as usual, so
  // the splash can't stay up for good.
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => {
      const waited = Date.now() - started;
      if (waited < SPLASH_MS) {
        return;
      }
      if (skippedLock.current) {
        if (waited < SPLASH_MS + SKIPPED_LOCK_GIVE_UP_MS) {
          return;
        }
        skippedLock.current = false;
      }
      if (latest.current.isLanguagesetup) {
        clearInterval(timer);
        props.navigation.navigate('Language');
      } else if (latest.current.isUnAuthorized) {
        clearInterval(timer);
        props.navigation.navigate('Welcome');
      } else if (latest.current.isAuthorized) {
        clearInterval(timer);
      }
    }, 250);
    return () => clearInterval(timer);
  }, []);
  return (
    <Column
      crossAlign="center"
      style={{
        flex: 1,
        justifyContent: 'center',
        height: Dimensions.get('screen').height,
        width: Dimensions.get('screen').width,
        backgroundColor: Theme.Colors.whiteBackgroundColor,
      }}>
      {isPurpleTheme ? (
        <Image
          resizeMode="stretch"
          style={{width: 400, height: 450}}
          source={require('../assets/images/png/purpleSplashScreen.png')}
        />
      ) : (
        <CredIssuerWalletLogo
          width={LOGO_WIDTH}
          height={LOGO_WIDTH / LOGO_ASPECT_RATIO}
        />
      )}
    </Column>
  );
};
