import React, {useRef} from 'react';
import {ActivityIndicator, Linking, StyleSheet, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {WebView, WebViewNavigation} from 'react-native-webview';
import * as WebBrowser from 'expo-web-browser';
import {Page, PageHeader, PageModal} from '../../components/revamp/Page';
import {useRevampTheme} from '../../components/revamp/useRevampTheme';

export const PRIVACY_POLICY_URL =
  'https://credissuer.com/solutions/wallet/privacy-policy';
const PRIVACY_POLICY_HOST = new URL(PRIVACY_POLICY_URL).hostname;

/**
 * iOS opens the policy in Safari View Controller through expo-web-browser, as the eSignet sign-in
 * does: react-native-webview ships no old-architecture view manager on iOS (see
 * AuthWebViewScreen), so a <WebView> can't render there.
 */
export const openPrivacyPolicyOnIOS = async () => {
  try {
    await WebBrowser.openBrowserAsync(PRIVACY_POLICY_URL, {
      dismissButtonStyle: 'close',
    });
  } catch {
    // Only fails while the policy is already open.
  }
};

/** Android: the policy in a WebView, on a page that slides over Settings. */
export const PrivacyPolicyPage: React.FC<{
  isVisible: boolean;
  title: string;
  onDismiss: () => void;
}> = ({isVisible, title, onDismiss}) => {
  const webViewRef = useRef<WebView>(null);
  const canGoBack = useRef(false);

  // Back, from the header or the phone, steps back through pages opened from the policy, then
  // closes it.
  const onBack = () => {
    if (canGoBack.current) {
      webViewRef.current?.goBack();
    } else {
      onDismiss();
    }
  };

  // The policy's own site stays in the page; other sites, mailto: and tel: links go to the
  // phone's apps, which the WebView can't open.
  const onShouldStartLoadWithRequest = ({url}: WebViewNavigation) => {
    try {
      const {protocol, hostname} = new URL(url);
      if (
        (protocol === 'https:' || protocol === 'http:') &&
        (hostname === PRIVACY_POLICY_HOST ||
          hostname.endsWith(`.${PRIVACY_POLICY_HOST}`))
      ) {
        return true;
      }
    } catch {
      // Not a URL the page can load.
    }
    Linking.openURL(url).catch(() => undefined);
    return false;
  };

  return (
    <PageModal visible={isVisible} onRequestClose={onBack}>
      <Page
        testID="privacyPolicyPage"
        header={<PageHeader title={title} onBack={onBack} />}>
        <PolicyWebView
          webViewRef={webViewRef}
          onNavigationStateChange={state => {
            canGoBack.current = state.canGoBack;
          }}
          onShouldStartLoadWithRequest={onShouldStartLoadWithRequest}
        />
      </Page>
    </PageModal>
  );
};

// Separate so the insets are measured inside the page's own SafeAreaProvider.
const PolicyWebView: React.FC<{
  webViewRef: React.RefObject<WebView | null>;
  onNavigationStateChange: (state: WebViewNavigation) => void;
  onShouldStartLoadWithRequest: (request: WebViewNavigation) => boolean;
}> = ({webViewRef, onNavigationStateChange, onShouldStartLoadWithRequest}) => {
  const {c} = useRevampTheme();
  const insets = useSafeAreaInsets();
  return (
    // Edge to edge: the page body is padded for text, not for a web page.
    <View style={[styles.container, {paddingBottom: insets.bottom}]}>
      <WebView
        ref={webViewRef}
        testID="privacyPolicyWebView"
        source={{uri: PRIVACY_POLICY_URL}}
        onNavigationStateChange={onNavigationStateChange}
        onShouldStartLoadWithRequest={onShouldStartLoadWithRequest}
        startInLoadingState
        renderLoading={() => (
          <View style={[styles.loader, {backgroundColor: c.canvas}]}>
            <ActivityIndicator size="large" color={c.ink} />
          </View>
        )}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {flex: 1, marginHorizontal: -24},
  loader: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
