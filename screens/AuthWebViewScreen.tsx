import React, {useEffect, useRef, useState, useCallback} from 'react';
import psl from 'psl';
import {
  View,
  ActivityIndicator,
  Alert,
  TouchableOpacity,
  Text,
  BackHandler,
} from 'react-native';
import {WebView} from 'react-native-webview';
import * as WebBrowser from 'expo-web-browser';
// Not the package root: that exposes all 19 icon sets and bundles every one of their fonts.
import Ionicons from '@expo/vector-icons/Ionicons';
import VciClient from '../shared/vciClient/VciClient';
import {Theme} from '../components/ui/styleUtils';
import {useTranslation} from 'react-i18next';
import {isAndroid, isIOS} from '../shared/constants';

const AuthWebViewScreen: React.FC<any> = ({route, navigation}) => {
  const {authorizationURL, clientId, redirectUri, controller} = route.params;
  const webViewRef = useRef<WebView>(null);
  const [showWebView, setShowWebView] = useState(false);
  const [shouldRenderWebView, setShouldRenderWebView] = useState(false);
  const {t} = useTranslation('authWebView');
  const WEBVIEW_INIT_DELAY_MS = 300;

  const hostName = new URL(authorizationURL).hostname; // example.mosip.net
  const parsed = psl.parse(hostName);
  const rootDomain = parsed.domain || hostName;
  const ALERT_TITLE = t('title', {
    wallet: 'CredIssuer Wallet',
    domain: rootDomain || 'mosip.net',
  });
  const ALERT_MESSAGE = t('message');

  const webViewCanGoBack = useRef(false);

  // Android can call the alert's onDismiss after a button press too; leave sign-in only once.
  const signInCancelled = useRef(false);
  const cancelSignIn = useCallback(() => {
    if (signInCancelled.current) {
      return;
    }
    signInCancelled.current = true;
    controller.CANCEL();
    navigation.goBack();
  }, [controller, navigation]);

  // Back steps back inside the issuer's sign-in pages, and otherwise leaves sign-in like the
  // header's back arrow. It used to be swallowed, so back did nothing here.
  const handleBackPress = useCallback(() => {
    if (webViewCanGoBack.current) {
      webViewRef.current?.goBack();
    } else {
      cancelSignIn();
    }
    return true;
  }, [cancelSignIn]);

  // Previously startAuthSessionOnIOS only ever ran from the Alert's "Continue" tap, so it could
  // only ever fire once no matter how many times this effect itself re-ran. Now that it runs
  // directly from the effect, it needs its own guard: this effect's dependency array closes over
  // `navigation` and `controller`, and any re-render that hands in new references for those (or a
  // React 18 StrictMode dev double-invoke) re-runs the effect and would open a second concurrent
  // ASWebAuthenticationSession — which silently kills the first, dropping the prompt entirely
  // rather than showing it twice.
  //
  // Keyed by authorizationURL, not a plain one-shot boolean: IssuersMachine's
  // AUTH_ENDPOINT_RECEIVED handler has no state target, so it can fire more than once per
  // download (e.g. a second auth round for some flows) — each time with a new authorizationURL,
  // routed here via the *same* navigate() call target. React Navigation reuses the already-
  // mounted screen instance for that rather than remounting it, so a plain boolean guard would
  // permanently block every auth round after the first on that instance — no error, just an
  // infinite spinner, since startAuthSessionOnIOS never even gets called again. Keying by URL
  // still blocks the original double-invoke race (same URL, same render) while still allowing a
  // genuinely new round (new URL) to open.
  const startedAuthForUrlRef = useRef<string | null>(null);

  useEffect(() => {
    if (!authorizationURL || !clientId || !redirectUri) {
      console.error('Missing required parameters for authentication');
      navigation.goBack();
      return;
    }

    navigation.setOptions({gestureEnabled: false});
    signInCancelled.current = false;

    const backHandler = BackHandler.addEventListener(
      'hardwareBackPress',
      handleBackPress,
    );

    // iOS's ASWebAuthenticationSession (opened by startAuthSessionOnIOS below) already shows its
    // own mandatory system consent dialog — "'CredIssuer Wallet' Wants to Use '<domain>' to Sign
    // In" — the moment it opens, worded almost identically to this one. Showing this custom Alert
    // first as well on iOS just duplicated that same confirmation back to back. Android has no
    // such OS-level prompt around its plain WebView, so this Alert stays its only consent step.
    if (isIOS()) {
      if (startedAuthForUrlRef.current !== authorizationURL) {
        startedAuthForUrlRef.current = authorizationURL;
        startAuthSessionOnIOS();
      }
    } else {
      Alert.alert(
        ALERT_TITLE,
        ALERT_MESSAGE,
        [
          {
            text: t('cancel'),
            style: 'cancel',
            onPress: cancelSignIn,
          },
          {
            text: t('continue'),
            style: 'default',
            onPress: () => setShowWebView(true),
          },
        ],
        {cancelable: true, onDismiss: cancelSignIn},
      );
    }

    return () => backHandler.remove();
  }, [
    authorizationURL,
    clientId,
    redirectUri,
    navigation,
    controller,
    handleBackPress,
    cancelSignIn,
  ]);

  useEffect(() => {
    let timeoutId: NodeJS.Timeout | null = null;

    if (isAndroid()) {
      setShouldRenderWebView(true);

      timeoutId = setTimeout(() => {
        setShouldRenderWebView(false);
      }, WEBVIEW_INIT_DELAY_MS);
    }

    return () => {
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, []);

  // Shared by both platforms: pull the authorization code out of the issuer's redirect and hand
  // it to the native layer. Android reaches here from inside the WebView, iOS from the system
  // auth session's result URL — the parsing and failure handling are identical either way.
  const completeWithRedirectUrl = (url: string) => {
    try {
      const code = new URL(url).searchParams.get('code');

      if (!code) {
        controller.CANCEL();
        navigation.goBack();
        return;
      }

      // Handed over: a back press from here must not cancel the sign-in that just succeeded.
      signInCancelled.current = true;
      VciClient.getInstance().sendAuthCode(code);
      navigation.goBack();
    } catch (err: any) {
      console.error('Error parsing redirect URL:', err);
      controller.CANCEL();
      navigation.goBack();
    }
  };

  const handleNavigationRequest = (request: any) => {
    const {url} = request;
    if (url.startsWith(redirectUri)) {
      completeWithRedirectUrl(url);
      return false;
    }

    return true;
  };

  /**
   * iOS only. react-native-webview 16 ships no old-architecture view manager on iOS — it exports
   * `RNCWebView` solely as a Fabric component — so on Paper (newArchEnabled: false) RCTUIManager
   * has nothing registered under that name and rendering <WebView> throws
   * "No component found for view with name RNCWebView". Android is unaffected: v16 still ships
   * RNCWebViewManager.kt there, which is why the same code works on one platform and not the other.
   *
   * ASWebAuthenticationSession needs no RN view at all, and it captures the redirect by matching
   * the custom scheme (every issuer returns io.mosip.residentapp.inji://oauthredirect, registered
   * in Info.plist's CFBundleURLTypes), so the flow completes without the broken component.
   */
  const startAuthSessionOnIOS = async () => {
    try {
      const result = await WebBrowser.openAuthSessionAsync(
        authorizationURL,
        redirectUri,
      );

      if (result.type === 'success' && result.url) {
        completeWithRedirectUrl(result.url);
        return;
      }

      // 'cancel' or 'dismiss' — the user closed the sheet before authorizing.
      controller.CANCEL();
      navigation.goBack();
    } catch (err: any) {
      console.error('Error opening auth session:', err);
      controller.CANCEL();
      navigation.goBack();
    }
  };

  const renderHeader = () => (
    <View style={Theme.AuthWebViewScreenStyle.header}>
      <TouchableOpacity onPress={cancelSignIn}>
        <Ionicons name="arrow-back" size={24} color="black" />
      </TouchableOpacity>
      <Text style={Theme.AuthWebViewScreenStyle.headerText}>Authenticate</Text>
      <View style={{width: 24}} />
    </View>
  );

  return (
    <View style={{flex: 1}}>
      {renderHeader()}
      {shouldRenderWebView && !showWebView && (
        <WebView style={{width: 0, height: 0}} source={{uri: 'about:blank'}} />
      )}
      {showWebView && (
        <WebView
          ref={webViewRef}
          originWhitelist={['*']}
          source={{uri: authorizationURL}}
          onShouldStartLoadWithRequest={handleNavigationRequest}
          onNavigationStateChange={state => {
            webViewCanGoBack.current = state.canGoBack;
          }}
          startInLoadingState
          renderLoading={() => (
            <View style={Theme.AuthWebViewScreenStyle.loader}>
              <ActivityIndicator size="large" />
            </View>
          )}
          javaScriptEnabled
          incognito
          sharedCookiesEnabled={false}
          thirdPartyCookiesEnabled={false}
        />
      )}
    </View>
  );
};

export default AuthWebViewScreen;
