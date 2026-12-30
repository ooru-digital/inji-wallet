import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Camera} from 'expo-camera';
import {
  AppState,
  I18nManager,
  Linking,
  Modal as RNModal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import {useTranslation} from 'react-i18next';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import Svg, {Circle, Path} from 'react-native-svg';

import {Column, Text, Button} from '../ui';
import {Theme} from '../ui/styleUtils';
import {ScaledText} from '../revamp/ScaledText';
import {ChevronIcon} from '../revamp/Icons';
import {fonts, radii} from '../revamp/tokens';
import {useRevampTheme} from '../revamp/useRevampTheme';
import {SpinnerGlyph} from '../revamp/Page';
import testIDProps from '../../shared/commonUtil';
import {
  SNAPKYC_DEBUG_SKIP_FACE_IMAGE_ENABLED,
  SNAPKYC_RELAYING_PARTY_NAME_VALUE,
} from '../../shared/constants';
import {
  closeSdkFaceMatch,
  startSnapKycLiveness,
} from '../../shared/snapKyc/SnapKycLiveness';
import {compareProbeWithVcFace} from '../../shared/snapKyc/compareProbeWithVcFace';
import {hasJpeg2000Portrait} from '../../shared/snapKyc/imageData';
import {
  allPortraitsUsable,
  extractReferenceFaceBase64,
  hasInsecurePortraitLink,
  resolvePortraitImages,
} from '../../shared/snapKyc/compressFaceImage';

/**
 * Runs the BioChq face SDK's liveness check (Android and iOS), then matches the live probe against
 * the credential portrait with the same SDK's face match.
 * The liveness SDK shows its own camera screen; around it this shows the "Verifying your face" page.
 */
export const SnapKycFaceScanner: React.FC<SnapKycFaceScannerProps> = props => {
  const {t} = useTranslation('FaceScanner');
  const {c} = useRevampTheme();
  const hasStartedRef = useRef(false);
  const [isPermissionDenied, setIsPermissionDenied] = useState(false);
  const [isLaunching, setIsLaunching] = useState(false);

  // Only the first outcome counts: after Cancel (or the screen closing) the match still finishes
  // in the background, and its result must not reach the share flow.
  const settledRef = useRef(false);
  const settle = useCallback((done: () => void) => {
    if (settledRef.current) {
      return;
    }
    settledRef.current = true;
    done();
  }, []);
  useEffect(() => {
    settledRef.current = false;
    return () => {
      settledRef.current = true;
    };
  }, []);

  const runLiveness = useCallback(async () => {
    // Cancelled while the permission check was still pending: don't open the camera after it.
    if (settledRef.current) {
      return;
    }
    setIsLaunching(true);

    try {
      // A card whose photo is a plain http link can't be checked safely (credflow-api#5803). The
      // share stops, even if another selected card has a good photo the selfie could match.
      if (hasInsecurePortraitLink(props.vcImages)) {
        console.warn('[SnapKYC] Credential portrait is a plain http link');
        settle(() => props.onInvalid('portraitInsecure'));
        return;
      }

      // Photos given as a link are downloaded first, so they can be compared at all.
      const vcImages = await resolvePortraitImages(props.vcImages);
      // A card has a photo that can't be used (it couldn't be fetched, or it isn't an image): the
      // face can't be verified against it. This used to stop only when *no* photo was usable, so
      // with several cards the selfie could match another card's photo and the card with the
      // unusable one went out too; and a value like a relative path or an SVG passed on liveness
      // alone. A JPEG 2000 photo can't be compared either, so it counts as unusable.
      if (
        !allPortraitsUsable(props.vcImages, vcImages) ||
        hasJpeg2000Portrait(vcImages)
      ) {
        console.warn('[SnapKYC] Credential portrait could not be loaded');
        settle(() => props.onInvalid('portraitUnavailable'));
        return;
      }

      const referenceFaceBase64 = SNAPKYC_DEBUG_SKIP_FACE_IMAGE_ENABLED
        ? undefined
        : extractReferenceFaceBase64(vcImages);

      // Cancelled while the photos were loading.
      if (settledRef.current) {
        return;
      }

      const result = await startSnapKycLiveness(
        SNAPKYC_RELAYING_PARTY_NAME_VALUE,
        {
          referenceFaceBase64,
          skipFaceImage: SNAPKYC_DEBUG_SKIP_FACE_IMAGE_ENABLED,
        },
      );

      if (!result.isGenuine || result.timedOut) {
        console.warn('[SnapKYC] Liveness did not pass', {
          verdict: result.verdict,
          timedOut: result.timedOut,
          errorMessage: result.errorMessage ?? null,
        });
        settle(() => props.onInvalid('notVerified'));
        return;
      }

      if (!result.probeImageBase64) {
        console.warn('[SnapKYC] Liveness passed but probe image is missing');
        settle(() => props.onInvalid('notVerified'));
        return;
      }

      const outcome = await compareProbeWithVcFace(
        result.probeImageBase64,
        vcImages,
      );

      if (outcome === 'mismatch') {
        console.warn('[SnapKYC] Face did not match credential portrait');
        settle(() => props.onInvalid('mismatch'));
        return;
      }

      if (outcome === 'noFaceInPortrait') {
        console.warn(
          '[SnapKYC] The credential photo has no face to compare with',
        );
        settle(() => props.onInvalid('portraitHasNoFace'));
        return;
      }

      if (outcome === 'timedOut') {
        console.warn('[SnapKYC] The face match did not answer in time');
        settle(() => props.onInvalid('notVerified'));
        return;
      }

      /**
       * `unusable` — no decodable portrait to compare against. mDOCs are not required to carry
       * one, so a genuine liveness verdict is the strongest assertion available and blocking here
       * would lock out a holder whose credential simply has no photo.
       */
      if (outcome === 'unusable') {
        console.warn(
          '[SnapKYC] No comparable credential portrait — accepting liveness verdict alone',
        );
      }

      settle(props.onValid);
    } catch (error: any) {
      console.error('[SnapKYC] Liveness session error', {
        code: error?.code,
        message: error?.message,
        userInfo: error?.userInfo,
      });

      const outcome = livenessErrorOutcome(error?.code);
      if (outcome === 'cancelled') {
        settle(props.onCancel);
      } else if (outcome === 'permissionDenied') {
        setIsPermissionDenied(true);
      } else {
        settle(() => props.onInvalid(outcome));
      }
    } finally {
      // The SDK's matcher starts loading with the liveness check; free it however it ended.
      closeSdkFaceMatch();
      setIsLaunching(false);
    }
  }, [props, settle]);

  useEffect(() => {
    if (hasStartedRef.current) {
      return;
    }

    hasStartedRef.current = true;

    (async () => {
      // Camera access can't fix an http photo link: say so before asking for it.
      if (hasInsecurePortraitLink(props.vcImages)) {
        console.warn('[SnapKYC] Credential portrait is a plain http link');
        settle(() => props.onInvalid('portraitInsecure'));
        return;
      }
      const permission = await Camera.getCameraPermissionsAsync();
      if (!permission.granted) {
        const requested = await Camera.requestCameraPermissionsAsync();
        if (!requested.granted) {
          setIsPermissionDenied(true);
          return;
        }
      }

      await runLiveness();
    })();
  }, [runLiveness]);

  // On the camera permission page: when the holder comes back (from Settings, say), check again and
  // start the face check if the camera is now allowed. hasStartedRef stops the first check above
  // from running twice, so without this a permission granted in Settings was never noticed.
  useEffect(() => {
    if (!isPermissionDenied) {
      return;
    }
    const subscription = AppState.addEventListener('change', async state => {
      if (state !== 'active' || settledRef.current) {
        return;
      }
      const permission = await Camera.getCameraPermissionsAsync();
      if (permission.granted) {
        setIsPermissionDenied(false);
        await runLiveness();
      }
    });
    return () => subscription.remove();
  }, [isPermissionDenied, runLiveness]);

  // Only once the check has started: while the system's camera prompt is up, "Verifying your
  // face" would be shown behind it before anything is being verified.
  if (isLaunching) {
    return <FaceVerifyingView onCancel={() => settle(props.onCancel)} />;
  }

  if (isPermissionDenied) {
    return (
      <Column padding="24" fill align="space-between">
        <Text
          testID="missingPermissionText"
          align="center"
          color={Theme.Colors.errorMessage}>
          {t('missingPermissionText')}
        </Text>
        <Column>
          <Button
            testID="allowCameraButton"
            title={t('allowCameraButton')}
            onPress={() => Linking.openSettings()}
          />
          {/* Always a way out, also where the permission can't be changed (Screen Time, MDM) and
              on iOS, which has no back button; the share flow's header is hidden here. */}
          <Button
            testID="cameraPermissionCancel"
            type="clear"
            title={t('cancel')}
            onPress={() => settle(props.onCancel)}
          />
        </Column>
      </Column>
    );
  }

  // The camera permission check, and the moment after the check ends while the page closes.
  return <View style={[styles.fill, {backgroundColor: c.canvas}]} />;
};

/**
 * Why the face check failed, so the failure page can say what to do: `mismatch` (the face is not
 * the credential holder's), `notVerified` (liveness failed or timed out, or the check itself
 * errored or did not answer in time), `portraitUnavailable` (the credential's photo could not be
 * loaded, e.g. offline), `portraitInsecure` (the photo link is not https), `portraitHasNoFace`
 * (the credential's photo has no face in it), `cameraUnavailable` (the camera could not be
 * opened) or `checkUnavailable` (the face check's own screen could not start).
 */
export type FaceFailureReason =
  | 'mismatch'
  | 'notVerified'
  | 'portraitUnavailable'
  | 'portraitInsecure'
  | 'portraitHasNoFace'
  | 'cameraUnavailable'
  | 'checkUnavailable';

interface SnapKycFaceScannerProps {
  vcImages: string[];
  onValid: () => void;
  onInvalid: (reason: FaceFailureReason) => void;
  onCancel: () => void;
}

const BADGE_SIZE = 120;

/** The face SDK's brand line: names, so the same in every language. */
const BIOCHQ_BRAND_LINE = 'BioChq · powered by Ooru Digital';

/** "Verifying your face": shown before the camera opens and while the face is matched. */
const FaceVerifyingView: React.FC<{onCancel: () => void}> = ({onCancel}) => {
  const {t} = useTranslation('FaceScanner');
  const {c} = useRevampTheme();

  return (
    <FaceVerificationLayout
      testID="faceVerifying"
      onBack={onCancel}
      actions={
        <TextAction
          testID="faceVerifyingCancel"
          label={t('cancel')}
          onPress={onCancel}
        />
      }>
      <SpinnerBadge />
      <ScaledText
        accessibilityLiveRegion="polite"
        style={[styles.heading, {color: c.ink}]}>
        {t('verifyingTitle')}
      </ScaledText>
      <ScaledText style={[styles.message, {color: c.inkMuted}]}>
        {t('verifyingMessage')}
      </ScaledText>
    </FaceVerificationLayout>
  );
};

/**
 * What a failed liveness check means for the holder. Camera problems are said as such
 * (credflow-api#5466): they were all shown as "We couldn't verify your face", with selfie tips that
 * can't help when the camera never opened. Access refused goes to the page that sends the holder
 * to Settings.
 */
export function livenessErrorOutcome(
  code: string | undefined,
): 'cancelled' | 'permissionDenied' | FaceFailureReason {
  switch (code) {
    case 'E_CANCELLED':
      return 'cancelled';
    case 'E_CAMERA_PERMISSION':
      return 'permissionDenied';
    case 'E_CAMERA_UNAVAILABLE':
      return 'cameraUnavailable';
    // The face check's own screen couldn't start (SDK failed to load or start, no screen to show
    // it from, one already running). Not a face that couldn't be verified.
    case 'E_LAUNCH_FAILED':
    case 'E_NO_ACTIVITY':
    case 'E_IN_PROGRESS':
      return 'checkUnavailable';
    default:
      return 'notVerified';
  }
}

/**
 * The failure page's text keys (FaceScanner namespace) for a reason. The selfie tips are left out
 * when they can't help: the card's photo could not be loaded, or the camera never opened.
 */
export function faceFailureTexts(reason: FaceFailureReason): {
  title: string;
  message: string;
  tips: string[];
} {
  const selfieTips = ['tipLighting', 'tipCoverings', 'tipSteady'];
  switch (reason) {
    case 'mismatch':
      return {
        title: 'notMatchedTitle',
        message: 'notMatchedMessage',
        tips: selfieTips,
      };
    case 'portraitUnavailable':
      return {
        title: 'notMatchedTitle',
        message: 'portraitUnavailableMessage',
        tips: [],
      };
    case 'portraitInsecure':
      return {
        title: 'notMatchedTitle',
        message: 'portraitInsecureMessage',
        tips: [],
      };
    case 'portraitHasNoFace':
      return {
        title: 'notMatchedTitle',
        message: 'portraitHasNoFaceMessage',
        tips: [],
      };
    case 'cameraUnavailable':
      return {
        title: 'cameraUnavailableTitle',
        message: 'cameraUnavailableMessage',
        tips: [],
      };
    case 'checkUnavailable':
      return {
        title: 'checkUnavailableTitle',
        message: 'checkUnavailableMessage',
        tips: [],
      };
    default:
      return {
        title: 'notMatchedTitle',
        message: 'notVerifiedMessage',
        tips: selfieTips,
      };
  }
}

/** "We couldn't verify your face": tips, then a retry. Shown full screen over the share flow. */
export const FaceVerificationFailedView: React.FC<{
  isVisible: boolean;
  reason: FaceFailureReason;
  onRetry: () => void;
  onCancel: () => void;
}> = ({isVisible, reason, onRetry, onCancel}) => {
  const {t} = useTranslation('FaceScanner');
  const {c} = useRevampTheme();
  const insets = useSafeAreaInsets();
  const texts = faceFailureTexts(reason);
  const title = t(texts.title);
  const message = t(texts.message);
  const tips = texts.tips.map(tip => t(tip));
  // Another selfie can't help with an http photo link (an issuer set-up problem) or a card
  // photo with no face in it.
  const canRetry =
    reason !== 'portraitInsecure' && reason !== 'portraitHasNoFace';

  return (
    <RNModal
      visible={isVisible}
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onCancel}>
      <View
        style={[
          styles.fill,
          {backgroundColor: c.canvas, paddingBottom: insets.bottom},
        ]}>
        <FaceVerificationLayout
          testID="faceVerificationFailed"
          onBack={onCancel}
          actions={
            <>
              {canRetry && (
                <Pressable
                  {...testIDProps('faceVerificationRetry')}
                  onPress={onRetry}
                  accessibilityRole="button"
                  style={({pressed}) => [
                    styles.primary,
                    {backgroundColor: c.primary, opacity: pressed ? 0.85 : 1},
                  ]}>
                  <ScaledText
                    style={[styles.primaryLabel, {color: c.onPrimary}]}>
                    {t('tryAgain')}
                  </ScaledText>
                </Pressable>
              )}
              <TextAction
                testID="faceVerificationCancel"
                label={t('cancel')}
                onPress={onCancel}
              />
            </>
          }>
          <View
            style={[
              styles.badge,
              styles.badgeCenter,
              {backgroundColor: c.tintFail},
            ]}
            importantForAccessibility="no-hide-descendants">
            <Svg
              width={44}
              height={44}
              viewBox="0 0 24 24"
              fill="none"
              stroke={c.fail}
              strokeWidth={2}
              strokeLinecap="round">
              <Circle cx={12} cy={12} r={10} />
              <Path d="M12 7v6M12 16.5v.5" />
            </Svg>
          </View>
          <ScaledText
            accessibilityLiveRegion="polite"
            style={[styles.heading, {color: c.ink}]}>
            {title}
          </ScaledText>
          <ScaledText style={[styles.message, {color: c.inkMuted}]}>
            {message}
          </ScaledText>
          {tips.length > 0 && (
            <View
              style={[
                styles.tips,
                {backgroundColor: c.card, borderColor: c.line},
              ]}>
              {tips.map((tip, index) => (
                <View
                  key={index}
                  style={[
                    styles.tip,
                    index > 0 && {
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: c.line,
                    },
                  ]}>
                  <View
                    style={[styles.tipNumber, {backgroundColor: c.tintAzure}]}>
                    <ScaledText
                      maxFontSizeMultiplier={1.3}
                      style={[styles.tipNumberText, {color: c.ink}]}>
                      {index + 1}
                    </ScaledText>
                  </View>
                  <ScaledText style={[styles.tipText, {color: c.ink}]}>
                    {tip}
                  </ScaledText>
                </View>
              ))}
            </View>
          )}
        </FaceVerificationLayout>
      </View>
    </RNModal>
  );
};

/**
 * The header with a back arrow, the page's actions at the bottom and the BioChq footer.
 *
 * Test IDs (own names, so they never match the legacy `shareWithSelfieError` sheet's):
 * - Verifying: `faceVerifying`, `faceVerifyingBack`, `faceVerifyingCancel`
 * - Failed: `faceVerificationFailed`, `faceVerificationFailedBack`, `faceVerificationRetry`,
 *   `faceVerificationCancel`
 */
const FaceVerificationLayout: React.FC<{
  testID: string;
  onBack: () => void;
  actions: React.ReactNode;
  children: React.ReactNode;
}> = ({testID, onBack, actions, children}) => {
  const {t} = useTranslation('FaceScanner');
  const {c} = useRevampTheme();
  const insets = useSafeAreaInsets();

  return (
    <View
      {...testIDProps(testID)}
      style={[
        styles.fill,
        styles.screen,
        {backgroundColor: c.canvas, paddingTop: Math.max(insets.top, 24)},
      ]}>
      <View style={styles.header}>
        <Pressable
          {...testIDProps(`${testID}Back`)}
          onPress={onBack}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel={t('back')}
          style={styles.back}>
          <ChevronIcon
            direction={I18nManager.isRTL ? 'right' : 'left'}
            color={c.ink}
            size={26}
          />
        </Pressable>
        <ScaledText
          accessibilityRole="header"
          numberOfLines={1}
          maxFontSizeMultiplier={1.3}
          style={[styles.title, {color: c.ink}]}>
          {t('faceVerificationTitle')}
        </ScaledText>
      </View>

      <ScrollView
        style={styles.fill}
        contentContainerStyle={styles.body}
        showsVerticalScrollIndicator={false}>
        {children}
      </ScrollView>

      <View style={styles.actions}>{actions}</View>
      <ScaledText
        maxFontSizeMultiplier={1.3}
        style={[styles.footer, {color: c.inkMuted}]}>
        {BIOCHQ_BRAND_LINE}
      </ScaledText>
    </View>
  );
};

const TextAction: React.FC<{
  testID: string;
  label: string;
  onPress: () => void;
}> = ({testID, label, onPress}) => {
  const {c} = useRevampTheme();
  return (
    <Pressable
      {...testIDProps(testID)}
      onPress={onPress}
      accessibilityRole="button"
      style={({pressed}) => [styles.cancel, {opacity: pressed ? 0.6 : 1}]}>
      <ScaledText style={[styles.cancelLabel, {color: c.ink}]}>
        {label}
      </ScaledText>
    </Pressable>
  );
};

/** Face outline in the spinning ring. */
const SpinnerBadge: React.FC = () => (
  <SpinnerGlyph size={BADGE_SIZE} style={styles.badgeSpacing}>
    {colour => (
      <Svg
        width={44}
        height={44}
        viewBox="0 0 24 24"
        fill="none"
        stroke={colour}
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round">
        <Path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" />
        <Path d="M9 9v1.5M15 9v1.5M12 9v4l-1 .5M8.5 15.5a5 5 0 0 0 7 0" />
      </Svg>
    )}
  </SpinnerGlyph>
);

const styles = StyleSheet.create({
  fill: {flex: 1, alignSelf: 'stretch'},
  screen: {paddingBottom: 16},
  header: {height: 56, justifyContent: 'center', paddingHorizontal: 56},
  back: {
    position: 'absolute',
    start: 16,
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontFamily: fonts.semibold,
    fontSize: 18,
    lineHeight: 24,
    textAlign: 'center',
  },
  body: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  badge: {
    width: BADGE_SIZE,
    height: BADGE_SIZE,
    borderRadius: BADGE_SIZE / 2,
    marginBottom: 32,
  },
  badgeCenter: {alignItems: 'center', justifyContent: 'center'},
  badgeSpacing: {marginBottom: 32},
  heading: {
    fontFamily: fonts.bold,
    fontSize: 24,
    lineHeight: 32,
    textAlign: 'center',
  },
  message: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
    marginTop: 12,
    maxWidth: 320,
  },
  tips: {
    alignSelf: 'stretch',
    marginTop: 28,
    borderWidth: 1,
    borderRadius: radii.surface,
    paddingHorizontal: 16,
  },
  tip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 14,
  },
  tipNumber: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tipNumberText: {fontFamily: fonts.semibold, fontSize: 13},
  tipText: {flex: 1, fontFamily: fonts.medium, fontSize: 15, lineHeight: 21},
  actions: {paddingHorizontal: 24, gap: 4},
  primary: {
    minHeight: 52,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  primaryLabel: {fontFamily: fonts.semibold, fontSize: 16},
  cancel: {minHeight: 48, alignItems: 'center', justifyContent: 'center'},
  cancelLabel: {fontFamily: fonts.semibold, fontSize: 16},
  footer: {
    fontFamily: fonts.regular,
    fontSize: 12,
    textAlign: 'center',
    marginTop: 12,
  },
});
