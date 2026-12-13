import React, {useEffect, useRef, useState} from 'react';
import {View} from 'react-native';
import {useTranslation} from 'react-i18next';
import {PinInput} from './PinInput';
import {hashData} from '../shared/commonUtil';
import {argon2iConfig} from '../shared/constants';
import {
  getErrorEventData,
  sendErrorEvent,
} from '../shared/telemetry/TelemetryUtils';
import {TelemetryConstants} from '../shared/telemetry/TelemetryConstants';
import {
  FREE_ATTEMPTS,
  formatWait,
  recordFailedAttempt,
  remainingWait,
  resetFailedAttempts,
} from '../shared/passcodeLockout';
import {FieldError} from './revamp/Page';

export const MAX_PIN = 6;

export const PasscodeVerify: React.FC<PasscodeVerifyProps> = props => {
  const {t} = useTranslation('PasscodeVerify');
  const [isVerified, setIsVerified] = useState(false);
  // Setting up a passcode compares two entries; only checks that guard the wallet are limited.
  const limitAttempts = props.limitAttempts !== false;
  // How long the current wait still lasts. Read from the stored wait on each tick, so it can't be
  // shortened or stretched by changing the phone's clock (see shared/passcodeLockout).
  const [waitLeft, setWaitLeft] = useState(() =>
    limitAttempts ? remainingWait() : 0,
  );
  // A guess still being checked (argon2 takes a moment). Another one typed meanwhile is ignored,
  // so a queued guess can't slip past a wait that the first one starts.
  const isChecking = useRef(false);

  useEffect(() => {
    if (isVerified) {
      props.onSuccess();
      setIsVerified(false);
    }
  }, [isVerified]);

  // Counts the wait down, and gives the boxes back when it is over.
  useEffect(() => {
    if (!waitLeft) {
      return;
    }
    const timer = setInterval(() => setWaitLeft(remainingWait()), 1000);
    return () => clearInterval(timer);
  }, [waitLeft > 0]);

  if (waitLeft > 0) {
    return (
      <View testID={`${props.testID}Locked`}>
        <FieldError
          testID="passcodeLockedOut"
          message={t('tooManyAttempts', {time: formatWait(waitLeft)})}
        />
      </View>
    );
  }

  return (
    <PinInput
      testID={props.testID}
      length={MAX_PIN}
      onDone={verify}
      autosubmit={true}
      clearKey={props.clearKey}
    />
  );

  async function verify(value: string) {
    if (limitAttempts && isChecking.current) {
      return;
    }
    if (limitAttempts) {
      // A wait can start after this screen opened (a guess from a screen the holder has left);
      // show its countdown instead of silently ignoring the input.
      const pending = remainingWait();
      if (pending > 0) {
        setWaitLeft(pending);
        return;
      }
    }
    isChecking.current = true;
    try {
      const hashedPasscode = await hashData(value, props.salt, argon2iConfig);
      if (props.passcode === hashedPasscode) {
        if (limitAttempts) {
          resetFailedAttempts();
        }
        setIsVerified(true);
      } else if (limitAttempts) {
        const {failures, wait} = recordFailedAttempt();
        // Wrong guesses still free before the next one makes the holder wait.
        const left = FREE_ATTEMPTS - failures;
        if (wait) {
          setWaitLeft(wait);
        }
        props.onError?.(
          wait
            ? ''
            : left === 0
            ? t('nextWrongWaits')
            : left <= 2
            ? t('attemptsLeft', {count: left})
            : t('passcodeMismatchError'),
        );
      } else {
        props.onError?.(t('passcodeMismatchError'));
      }
    } catch (error) {
      sendErrorEvent(
        getErrorEventData(
          TelemetryConstants.FlowType.appLogin,
          TelemetryConstants.ErrorId.mismatch,
          error,
        ),
      );
      console.error('error while verifying passCode ', error);
      // Not a wrong passcode: nothing is counted, and the screen says the check didn't run.
      props.onCheckFailed?.();
    } finally {
      isChecking.current = false;
    }
  }
};

interface PasscodeVerifyProps {
  passcode: string;
  onSuccess: () => void;
  onError?: (error: string) => void;
  /** The passcode couldn't be checked at all (hashing failed); not counted as a wrong one. */
  onCheckFailed?: () => void;
  salt: string;
  testID: string;
  /** Changing it empties the boxes and puts the cursor back on the first. */
  clearKey?: number;
  /**
   * Whether wrong passcodes count towards the wait (see shared/passcodeLockout). On by default;
   * off where a new passcode is being confirmed.
   */
  limitAttempts?: boolean;
}
