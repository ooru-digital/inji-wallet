import {Dimensions, Image} from 'react-native';
import {RootRouteProps} from '../routes';
import React, {useContext, useEffect, useRef} from 'react';
import {APPLICATION_THEME} from 'react-native-dotenv';
import {Column} from '../components/ui';
import {Theme} from '../components/ui/styleUtils';
import {useAppLayout} from './AppLayoutController';
import {GlobalContext} from '../shared/GlobalContext';
import {AuthEvents} from '../machines/auth';
import {takeStorageUnlockedByFingerprint} from '../shared/startupUnlock';
import CredIssuerWalletLogo from '../assets/images/png/CredIssuerWalletLogo.svg';

const isPurpleTheme = APPLICATION_THEME?.toLowerCase() === 'purple';

// The logo's own viewBox aspect ratio (width/height), used to size it without distortion.
const LOGO_ASPECT_RATIO = 209 / 174;
const LOGO_WIDTH = Dimensions.get('screen').width * 0.6;

export const SplashScreen: React.FC<RootRouteProps> = props => {
  const controller = useAppLayout();
  const {appService} = useContext(GlobalContext);

  // The holder just gave their fingerprint to open the wallet's storage: that is the unlock, so
  // the wallet's own lock screen isn't shown again a second later.
  const unlockedByFingerprint = useRef(false);
  useEffect(() => {
    if (controller.isUnAuthorized && takeStorageUnlockedByFingerprint()) {
      unlockedByFingerprint.current = true;
      appService.children.get('auth')?.send(AuthEvents.LOGIN());
    }
  }, [controller.isUnAuthorized]);

  // The lock screen is what normally leads on to Home; without it, go there from here.
  useEffect(() => {
    if (controller.isAuthorized && unlockedByFingerprint.current) {
      props.navigation.reset({index: 0, routes: [{name: 'Main'} as never]});
    }
  }, [controller.isAuthorized]);

  useEffect(() => {
    setTimeout(() => {
      if (unlockedByFingerprint.current) {
        return;
      }
      if (controller.isLanguagesetup) {
        props.navigation.navigate('Language');
      } else if (controller.isUnAuthorized) {
        props.navigation.navigate('Welcome');
      }
    }, 3000);
  }, [controller.isAuthorized || controller.isLanguagesetup]);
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
