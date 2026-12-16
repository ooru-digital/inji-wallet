import {Dimensions, Image} from 'react-native';
import {RootRouteProps} from '../routes';
import React, {useContext, useEffect, useRef, useState} from 'react';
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
import {takeStorageUnlockedByFingerprint} from '../shared/startupUnlock';
import {selectBiometricUnlockEnabled} from '../machines/settings';
import CredIssuerWalletLogo from '../assets/images/png/CredIssuerWalletLogo.svg';

const isPurpleTheme = APPLICATION_THEME?.toLowerCase() === 'purple';

// The logo's own viewBox aspect ratio (width/height), used to size it without distortion.
const LOGO_ASPECT_RATIO = 209 / 174;
const LOGO_WIDTH = Dimensions.get('screen').width * 0.6;

const SPLASH_MS = 3000;
const SKIPPED_LOCK_GIVE_UP_MS = 5000;
// When the wallet turns out locked, the skips (a reload's pass, a start-up fingerprint) are decided
// in effects that run just after; the lock screen waits this long so they always get their turn.
const SKIP_DECISION_MS = 500;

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
  // When the lock was skipped: the give-up wait counts from then, as opening the storage can take
  // a fingerprint and longer than the splash itself.
  const skippedLockAt = useRef(0);
  // Where a skipped lock leads: back to Settings after a reload from there, Home otherwise.
  const skippedLockTo = useRef<'settings' | 'home'>('home');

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
        skippedLockAt.current = Date.now();
        skippedLockTo.current = 'settings';
        // Only now that the lock is really skipped does the language list reopen by itself.
        markLanguageListToReopen();
      }
    });
  }, [controller.isUnAuthorized]);

  // The holder just gave their fingerprint to open the wallet's storage: that is the unlock, so
  // the wallet's own lock screen isn't shown again a second later. Only for a holder who chose
  // biometric unlock: one who chose the passcode still gets the wallet's own lock, whatever the
  // storage asked for. The setting is followed rather than read once, as it may load after this
  // screen opens.
  const [biometricUnlockOn, setBiometricUnlockOn] = useState(false);
  useEffect(() => {
    const settings = appService.children.get('settings');
    if (!settings) {
      return;
    }
    const read = (state: unknown) =>
      setBiometricUnlockOn(!!selectBiometricUnlockEnabled(state as any));
    read(settings.getSnapshot());
    const subscription = settings.subscribe(read);
    return () => subscription.unsubscribe();
  }, [appService, controller.isUnAuthorized]);
  useEffect(() => {
    if (!controller.isUnAuthorized || !biometricUnlockOn) {
      return;
    }
    // A reload from Settings comes first: it leads back there, not Home.
    restartPass.current?.then(valid => {
      if (
        !valid &&
        !skippedLock.current &&
        latest.current.isUnAuthorized &&
        authService &&
        takeStorageUnlockedByFingerprint()
      ) {
        authService.send(AuthEvents.LOGIN());
        // Only once the unlock was sent: otherwise the usual lock screen still comes.
        skippedLock.current = true;
        skippedLockAt.current = Date.now();
        skippedLockTo.current = 'home';
      }
    });
  }, [controller.isUnAuthorized, biometricUnlockOn]);

  useEffect(() => {
    if (controller.isAuthorized && skippedLock.current) {
      props.navigation.reset({
        index: 0,
        routes: [
          skippedLockTo.current === 'settings'
            ? ({
                name: 'Main',
                params: {screen: BOTTOM_TAB_ROUTES.settings},
              } as never)
            : ({name: 'Main'} as never),
        ],
      });
    }
  }, [controller.isAuthorized]);

  // One wait from mount, then onward as soon as the state has settled. A skipped lock that never
  // leads to the wallet (LOGIN refused) gives up after a few more seconds and goes on as usual, so
  // the splash can't stay up for good.
  useEffect(() => {
    const started = Date.now();
    let lockedSince = 0;
    const timer = setInterval(() => {
      const now = Date.now();
      if (now - started < SPLASH_MS) {
        return;
      }
      if (skippedLock.current) {
        if (now - skippedLockAt.current < SKIPPED_LOCK_GIVE_UP_MS) {
          return;
        }
        skippedLock.current = false;
      }
      if (latest.current.isLanguagesetup) {
        clearInterval(timer);
        props.navigation.navigate('Language');
      } else if (latest.current.isUnAuthorized) {
        if (!lockedSince) {
          lockedSince = now;
        }
        if (now - lockedSince < SKIP_DECISION_MS) {
          return;
        }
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
