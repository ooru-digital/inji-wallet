import React, {useContext, useEffect, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {ScrollView, StyleSheet, View} from 'react-native';
import {useSelector} from '@xstate/react';
import {MAX_PIN, PasscodeVerify} from '../../components/PasscodeVerify';
import {isWeakPasscode} from '../../shared/passcodeStrength';
import {PinInput} from '../../components/PinInput';
import {
  FieldError,
  Page,
  PageHeader,
  PageHeading,
  PageModal,
  StepDots,
} from '../../components/revamp/Page';
import {GlobalContext} from '../../shared/GlobalContext';
import {
  AuthEvents,
  selectPasscode,
  selectPasscodeSalt,
} from '../../machines/auth';
import {hashData} from '../../shared/commonUtil';
import {argon2iConfig} from '../../shared/constants';

const STEPS = ['current', 'new', 'confirm'] as const;
type Step = (typeof STEPS)[number];
const SET_STEPS: readonly Step[] = ['new', 'confirm'];

/** Confirm the current PIN, then enter the new one twice. With `setting`, there is no PIN yet
 * (biometrics only), so it starts at the new one. */
export const ChangePin: React.FC<{
  isVisible: boolean;
  setting?: boolean;
  onDone: (changed: boolean) => void;
  /** iOS only: called once the page has finished sliding away after `onDone`. */
  onDismissed?: () => void;
}> = ({isVisible, setting, onDone, onDismissed}) => {
  const {t} = useTranslation('SettingScreen');
  const {appService} = useContext(GlobalContext);
  const authService = appService.children.get('auth')!;
  const storedPasscode = useSelector(authService, selectPasscode);
  const salt = useSelector(authService, selectPasscodeSalt);
  const steps = setting ? SET_STEPS : STEPS;
  const [step, setStep] = useState<Step>(steps[0]);
  const [newPasscode, setNewPasscode] = useState('');
  const [error, setError] = useState('');
  // One set of boxes serves every step; bumping this empties them without closing the keyboard.
  const [clearKey, setClearKey] = useState(0);
  // The PIN boxes focus themselves when they mount, so they mount once the page is up and the
  // keyboard opens with it.
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (isVisible) {
      setStep(steps[0]);
    }
  }, [isVisible]);

  const close = (changed: boolean) => {
    // A hash still running for this page must not change the PIN after it closed.
    latestEntry.current += 1;
    setStep(steps[0]);
    setNewPasscode('');
    setError('');
    setShown(false);
    onDone(changed);
  };

  const goTo = (next: Step, message = '') => {
    setStep(next);
    setError(message);
    setClearKey(k => k + 1);
  };

  // Hashing takes a moment; only the latest entry's hash may move the steps on.
  const latestEntry = useRef(0);

  const onEntered = async (value: string) => {
    const entry = ++latestEntry.current;
    if (step === 'new' && isWeakPasscode(value)) {
      goTo('new', t('weakPin'));
      return;
    }
    let hashed: string;
    try {
      hashed = await hashData(value, salt, argon2iConfig);
      if (entry !== latestEntry.current) {
        return;
      }
    } catch (e) {
      if (entry !== latestEntry.current) {
        return;
      }
      console.error('Hashing the PIN failed', e);
      goTo(step, t('pinChangeFailed'));
      return;
    }
    if (step === 'new') {
      if (hashed === storedPasscode) {
        goTo('new', t('samePin'));
      } else {
        setNewPasscode(hashed);
        goTo('confirm');
      }
    } else if (hashed === newPasscode) {
      authService.send(AuthEvents.CHANGE_PASSCODE(newPasscode));
      close(true);
    } else {
      // Back to the new PIN, so a typo in either entry can be fixed.
      setNewPasscode('');
      goTo('new', t('pinsDontMatch'));
    }
  };

  const title =
    step === 'current'
      ? t('enterCurrentPin')
      : step === 'new'
      ? t('enterNewPin')
      : t('confirmNewPin');

  return (
    <PageModal
      visible={isVisible}
      onShow={() => setShown(true)}
      onDismiss={onDismissed}
      onRequestClose={() => close(false)}>
      <Page
        testID="changePin"
        header={
          <PageHeader
            title={setting ? t('setPin') : t('changePin')}
            onBack={() => close(false)}
          />
        }>
        <ScrollView
          keyboardShouldPersistTaps="always"
          contentContainerStyle={styles.content}>
          <StepDots current={steps.indexOf(step)} count={steps.length} />
          <PageHeading testID="changePinTitle" size="medium" title={title} />
          <View style={styles.pins}>
            {/* The current PIN goes through the same wrong-passcode limit as unlocking (one count
                shared with it), so it can't be found here by guessing. */}
            {shown && step === 'current' && (
              <PasscodeVerify
                testID="currentPin"
                passcode={storedPasscode}
                salt={salt}
                clearKey={clearKey}
                onSuccess={() => goTo('new')}
                onError={message => {
                  setError(message);
                  setClearKey(k => k + 1);
                }}
                onCheckFailed={() => goTo('current', t('pinChangeFailed'))}
              />
            )}
            {shown && step !== 'current' && (
              <PinInput
                testID={step === 'new' ? 'newPin' : 'confirmNewPin'}
                length={MAX_PIN}
                autosubmit={true}
                clearKey={clearKey}
                onDone={onEntered}
              />
            )}
          </View>
          <FieldError testID="changePinError" message={error} />
        </ScrollView>
      </Page>
    </PageModal>
  );
};

const styles = StyleSheet.create({
  content: {paddingTop: 20, paddingBottom: 24, gap: 18},
  pins: {marginTop: 18, alignSelf: 'stretch', alignItems: 'center'},
});
