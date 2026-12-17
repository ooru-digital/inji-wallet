import React, {useContext, useEffect, useRef, useState} from 'react';
import {Platform, Pressable, ScrollView, StyleSheet, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {NavigationProp, useNavigation} from '@react-navigation/native';
import {MessageOverlay} from '../../components/MessageOverlay';
import {useSettingsScreen} from './SettingScreenController';
import {useTranslation} from 'react-i18next';
import {LanguageSelector} from '../../components/LanguageSelector';
import {CREDENTIAL_REGISTRY_EDIT} from 'react-native-dotenv';
import {AboutInji} from './AboutInji';
import {EditableListItem} from '../../components/EditableListItem';
import {RootRouteProps} from '../../routes';
import testIDProps from '../../shared/commonUtil';
import {BannerNotificationContainer} from '../../components/BannerNotificationContainer';
import {Theme} from '../../components/ui/styleUtils';
import {SUPPORTED_LANGUAGES} from '../../i18n';
import {BOTTOM_TAB_ROUTES} from '../../routes/routesConstants';
import {ChangePin} from './ChangePin';
import {InfoPage} from './InfoPage';
import {AUTO_LOCK_OPTIONS, useAutoLockSetting} from './autoLock';
import {
  ChoiceList,
  ChoiceRow,
  Dialog,
  Page,
  PageHeader,
  PageModal,
  Snackbar,
} from '../../components/revamp/Page';
import {ScaledText} from '../../components/revamp/ScaledText';
import {CheckIcon} from '../../components/revamp/Icons';
import {
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  settingsIcons,
} from '../../components/revamp/SettingsList';
import {fonts} from '../../components/revamp/tokens';
import {TAB_BAR_SPACE} from '../../components/revamp/RevampTabBar';
import {useRevampTheme} from '../../components/revamp/useRevampTheme';
import * as LocalAuthentication from 'expo-local-authentication';
import {GlobalContext} from '../../shared/GlobalContext';
import {
  restartToMoveStorageKey,
  storageKeyMoveNeeded,
} from '../../shared/storageKeyRestart';

/** Rows for features that are designed but not built yet; switch on when they are. */
const SHOW_CONNECTED_VERIFIERS = false;
const SHOW_APPEARANCE = false;
/** Help and Privacy show placeholder text until their real content exists. */
const SHOW_HELP_AND_PRIVACY = false;

export const SettingScreen: React.FC<SettingProps & RootRouteProps> = props => {
  const {t, i18n} = useTranslation('SettingScreen');
  const aboutT = useTranslation('AboutInji').t;
  const controller = useSettingsScreen(props);
  const navigation = useNavigation<NavigationProp<Record<string, undefined>>>();
  const {c} = useRevampTheme();
  const insets = useSafeAreaInsets();

  const updateRegistry = items => {
    controller.UPDATE_CREDENTIAL_REGISTRY(items[0].value, items[1].value);
  };

  const handleBiometricToggle = (biometricToggleState: boolean) => {
    if (controller.isBiometricUnlockEnabled && !controller.isPasscodeSet()) {
      controller.CHANGE_UNLOCK_METHOD(biometricToggleState);
    } else if (
      !controller.isBiometricUnlockEnabled &&
      controller.isPasscodeSet()
    ) {
      controller.useBiometrics(biometricToggleState);
    } else {
      controller.TOGGLE_BIOMETRIC(biometricToggleState);
    }
  };

  // Biometric unlock turned on or off here: the storage key has to follow (tied to the
  // fingerprint only for biometric unlock), and it moves at start, so the app reloads once the
  // choice is saved. If it can't reload now, the next start moves it.
  const [isUpdatingSecurity, setIsUpdatingSecurity] = useState(false);
  const {appService} = useContext(GlobalContext);
  const shownBiometricUnlock = useRef(controller.isBiometricUnlockEnabled);
  useEffect(() => {
    const enabled = controller.isBiometricUnlockEnabled;
    if (enabled === shownBiometricUnlock.current) {
      return;
    }
    shownBiometricUnlock.current = enabled;
    if (!storageKeyMoveNeeded(enabled)) {
      return;
    }
    setIsUpdatingSecurity(true);
    restartToMoveStorageKey(enabled, {
      passcode: appService.children.get('auth')?.getSnapshot()?.context
        ?.passcode,
    }).then(restarting => {
      if (!restarting) {
        setIsUpdatingSecurity(false);
      }
    });
  }, [controller.isBiometricUnlockEnabled]);

  const [page, setPage] = useState<
    'changePin' | 'autoLock' | 'help' | 'privacy' | null
  >(null);
  const [autoLockMinutes, setAutoLockMinutes] = useAutoLockSetting();
  const [showPinChanged, setShowPinChanged] = useState(false);
  // Whether the PIN page was opened to set a first PIN rather than change one.
  const settingPin = useRef(false);
  // iOS drops a modal presented while another is still sliding away, so there the PIN changed
  // dialog waits until Change PIN's page has gone. Android can open it at once.
  const pinChangedPending = useRef(false);
  const [snackbar, setSnackbar] = useState({message: '', id: 0});
  // The biometric switch was pressed: once its value really changes, say so (a failure keeps its
  // alert). Turning it on or off used to give nothing but the switch (credflow-api#5469).
  // When the switch was pressed (0: not armed). Cleared when the attempt ends without a change, so a
  // later change by another path isn't reported as this one.
  const biometricToggled = useRef(0);
  useEffect(() => {
    const armedAt = biometricToggled.current;
    biometricToggled.current = 0;
    // However long the prompt took: it is the outcome that counts.
    if (!armedAt) {
      return;
    }
    setSnackbar(s => ({
      message: controller.isBiometricUnlockEnabled
        ? t('bioUnlockOn')
        : t('bioUnlockOff'),
      id: s.id + 1,
    }));
  }, [controller.isBiometricUnlockEnabled]);

  // A cancelled or failed prompt shows its alert and changes nothing: the switch is no longer armed.
  useEffect(() => {
    if (controller.alertMsg) {
      biometricToggled.current = 0;
    }
  }, [controller.alertMsg]);

  const closePinChanged = () => {
    setShowPinChanged(false);
    setSnackbar(s => ({message: t('pinChanged'), id: s.id + 1}));
  };

  // Off only when the phone has no fingerprint or face hardware, or none is enrolled.
  const [biometricsAvailable, setBiometricsAvailable] = useState(true);
  useEffect(() => {
    Promise.all([
      LocalAuthentication.hasHardwareAsync(),
      LocalAuthentication.isEnrolledAsync(),
    ])
      .then(([hardware, enrolled]) =>
        setBiometricsAvailable(hardware && enrolled),
      )
      .catch(() => setBiometricsAvailable(false));
  }, []);
  const autoLockLabel = (minutes: number) =>
    minutes === 0 ? t('autoLockNever') : t('autoLockAfter', {count: minutes});

  const languageName =
    SUPPORTED_LANGUAGES[i18n.language as keyof typeof SUPPORTED_LANGUAGES];

  return (
    <React.Fragment>
      <Pressable accessible={false} onPress={controller.TOGGLE_SETTINGS}>
        {props.triggerComponent}
      </Pressable>
      <View
        style={{flex: 1, backgroundColor: c.canvas, paddingTop: insets.top}}>
        <BannerNotificationContainer />
        <PageHeader
          title={t('header')}
          onBack={() =>
            navigation.canGoBack()
              ? navigation.goBack()
              : navigation.navigate(BOTTOM_TAB_ROUTES.home)
          }
        />
        <ScrollView
          {...testIDProps('settingsScreen')}
          contentContainerStyle={[
            styles.content,
            {paddingBottom: TAB_BAR_SPACE + insets.bottom},
          ]}
          showsVerticalScrollIndicator={false}>
          <MessageOverlay
            isVisible={controller.alertMsg != ''}
            onBackdropPress={controller.hideAlert}
            title={controller.alertMsg}
          />

          <MessageOverlay
            testID="updatingSecurity"
            isVisible={isUpdatingSecurity}
            title={t('updatingSecurity')}
            message={t('updatingSecurityMessage')}
            progress
          />

          <SettingsSection title={t('securityAndPrivacy')}>
            <SettingsRow
              testID="biometricToggle"
              icon={settingsIcons.biometrics}
              label={t('bioUnlock')}
              accessibilityRole="switch"
              disabled={!biometricsAvailable}
              accessibilityState={{
                checked: controller.isBiometricUnlockEnabled,
              }}
              onPress={() => {
                biometricToggled.current = Date.now();
                handleBiometricToggle(!controller.isBiometricUnlockEnabled);
              }}
              trailing={
                <SettingsSwitch value={controller.isBiometricUnlockEnabled} />
              }
            />
            <SettingsRow
              testID={controller.isPasscodeSet() ? 'changePin' : 'setPin'}
              icon={settingsIcons.lock}
              label={controller.isPasscodeSet() ? t('changePin') : t('setPin')}
              onPress={() => {
                settingPin.current = !controller.isPasscodeSet();
                setPage('changePin');
              }}
            />
            <SettingsRow
              testID="autoLock"
              icon={settingsIcons.clock}
              label={t('autoLock')}
              value={autoLockLabel(autoLockMinutes)}
              onPress={() => setPage('autoLock')}
            />
          </SettingsSection>

          <SettingsSection title={t('walletSection')}>
            <SettingsRow
              testID="sharingHistory"
              icon={settingsIcons.history}
              label={t('sharingHistory')}
              onPress={() =>
                navigation.navigate({
                  name: BOTTOM_TAB_ROUTES.history,
                  params: {filter: 'sharing'},
                } as never)
              }
            />
            {SHOW_CONNECTED_VERIFIERS && (
              <SettingsRow
                testID="connectedVerifiers"
                icon={settingsIcons.shield}
                label={t('connectedVerifiers')}
              />
            )}
          </SettingsSection>

          <SettingsSection title={t('appSection')}>
            <LanguageSelector
              triggerComponent={
                <SettingsRow
                  testID="language"
                  icon={settingsIcons.language}
                  label={t('language')}
                  value={languageName}
                  chevron
                />
              }
            />
            {SHOW_APPEARANCE && (
              <SettingsRow
                testID="appearance"
                icon={settingsIcons.appearance}
                label={t('appearance')}
              />
            )}
            {CREDENTIAL_REGISTRY_EDIT === 'true' && (
              <EditableListItem
                testID="credentialRegistry"
                title={t('credentialRegistry')}
                content={controller.credentialRegistry}
                items={[
                  {
                    label: t('credentialRegistry'),
                    value: controller.credentialRegistry,
                    testID: 'credentialRegistry',
                  },
                  {
                    label: t('esignethosturl'),
                    value: controller.esignetHostUrl,
                    testID: 'esignetHost',
                  },
                ]}
                response={controller.credentialRegistryResponse}
                onCancel={controller.CANCEL}
                onEdit={updateRegistry}
                Icon="star"
                errorMessage={t('errorMessage')}
                progress={controller.isResetInjiProps}
                titleColor={Theme.Colors.settingsLabel}
              />
            )}
          </SettingsSection>

          <SettingsSection title={t('support')}>
            {SHOW_HELP_AND_PRIVACY && (
              <SettingsRow
                testID="helpAndSupport"
                icon={settingsIcons.tour}
                label={t('helpAndSupport')}
                onPress={() => setPage('help')}
              />
            )}
            {SHOW_HELP_AND_PRIVACY && (
              <SettingsRow
                testID="privacyPolicy"
                icon={settingsIcons.document}
                label={t('privacyPolicy')}
                onPress={() => setPage('privacy')}
              />
            )}
            <AboutInji
              appId={controller.appId}
              renderTrigger={open => (
                <SettingsRow
                  testID="aboutInji"
                  icon={settingsIcons.about}
                  label={aboutT('aboutInji')}
                  onPress={open}
                />
              )}
            />
            <SettingsRow
              testID="injiTourGuide"
              icon={settingsIcons.compass}
              label={t('injiTourGuide')}
              onPress={() => controller.INJI_TOUR_GUIDE()}
            />
          </SettingsSection>

          <ScaledText style={[styles.footer, {color: c.inkMuted}]}>
            {t('footer')}
          </ScaledText>
        </ScrollView>
        <Snackbar
          key={snackbar.id}
          testID="settingsSnackbar"
          message={snackbar.message}
          onHide={() => setSnackbar(s => ({...s, message: ''}))}
        />
      </View>
      <ChangePin
        isVisible={page === 'changePin'}
        setting={settingPin.current}
        onDone={changed => {
          setPage(null);
          if (!changed) return;
          if (Platform.OS === 'ios') pinChangedPending.current = true;
          else setShowPinChanged(true);
        }}
        onDismissed={() => {
          if (!pinChangedPending.current) return;
          pinChangedPending.current = false;
          setShowPinChanged(true);
        }}
      />
      <Dialog
        testID="pinChangedDialog"
        isVisible={showPinChanged}
        icon={colour => (
          <CheckIcon color={colour} size={30} strokeWidth={2.5} />
        )}
        title={settingPin.current ? t('pinSet') : t('pinChanged')}
        message={
          settingPin.current ? t('pinSetMessage') : t('pinChangedMessage')
        }
        button={{
          title: t('done'),
          onPress: closePinChanged,
          testID: 'pinChangedDone',
        }}
        onRequestClose={closePinChanged}
      />
      <PageModal
        visible={page === 'autoLock'}
        onRequestClose={() => setPage(null)}>
        <Page
          testID="autoLockOptions"
          header={
            <PageHeader title={t('autoLock')} onBack={() => setPage(null)} />
          }>
          <ScrollView contentContainerStyle={styles.options}>
            <ScaledText style={[styles.optionsHint, {color: c.inkMuted}]}>
              {t('autoLockHint')}
            </ScaledText>
            <ChoiceList>
              {AUTO_LOCK_OPTIONS.map(minutes => (
                <ChoiceRow
                  key={minutes}
                  testID={'autoLock' + minutes}
                  label={autoLockLabel(minutes)}
                  mark="check"
                  selected={minutes === autoLockMinutes}
                  onPress={() => {
                    const changed = minutes !== autoLockMinutes;
                    // Not saved: the list stays open to try again.
                    if (!setAutoLockMinutes(minutes)) {
                      return;
                    }
                    setPage(null);
                    // Only for a new value: picking the current one again changes nothing.
                    if (!changed) {
                      return;
                    }
                    setSnackbar(s => ({
                      message: t('autoLockChanged', {
                        time: autoLockLabel(minutes),
                      }),
                      id: s.id + 1,
                    }));
                  }}
                />
              ))}
            </ChoiceList>
          </ScrollView>
        </Page>
      </PageModal>
      <InfoPage
        testID="helpAndSupportPage"
        isVisible={page === 'help'}
        title={t('helpAndSupport')}
        body={t('helpAndSupportBody')}
        onDismiss={() => setPage(null)}
      />
      <InfoPage
        testID="privacyPolicyPage"
        isVisible={page === 'privacy'}
        title={t('privacyPolicy')}
        body={t('privacyPolicyBody')}
        onDismiss={() => setPage(null)}
      />
    </React.Fragment>
  );
};

const styles = StyleSheet.create({
  options: {paddingTop: 12, paddingBottom: 24, gap: 12},
  optionsHint: {fontFamily: fonts.regular, fontSize: 13, paddingHorizontal: 4},
  content: {paddingTop: 8, paddingHorizontal: 24, paddingBottom: 32, gap: 24},
  footer: {
    fontFamily: fonts.regular,
    fontSize: 12,
    lineHeight: 16,
    textAlign: 'center',
  },
});

interface SettingProps {
  testID?: string;
  triggerComponent: React.ReactElement;
}
