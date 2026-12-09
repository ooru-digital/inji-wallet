import React, {useEffect, useState} from 'react';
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
  lockedUntil,
  recordFailedAttempt,
  resetFailedAttempts,
} from '../shared/passcodeLockout';
import {FieldError} from './revamp/Page';

export const MAX_PIN = 6;

export const PasscodeVerify: React.FC<PasscodeVerifyProps> = props => {
  const {t} = useTranslation('PasscodeVerify');
  const [isVerified, setIsVerified] = useState(false);
  // Setting up a passcode compares two entries; only checks that guard the wallet are limited.
  const limitAttempts = props.limitAttempts !== false;
  const [waitUntil, setWaitUntil] = useState(() =>
    limitAttempts ? lockedUntil() : 0,
  );
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (isVerified) {
      props.onSuccess();
      setIsVerified(false);
    }
  }, [isVerified]);

  // Counts the wait down, and gives the boxes back when it is over.
  useEffect(() => {
    if (!waitUntil) {
      return;
    }
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= waitUntil) {
        setWaitUntil(0);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [waitUntil]);

  if (waitUntil > now) {
    return (
      <View testID={`${props.testID}Locked`}>
        <FieldError
          testID="passcodeLockedOut"
          message={t('tooManyAttempts', {time: formatWait(waitUntil - now)})}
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
    try {
      const hashedPasscode = await hashData(value, props.salt, argon2iConfig);
      if (props.passcode === hashedPasscode) {
        if (limitAttempts) {
          resetFailedAttempts();
        }
        setIsVerified(true);
      } else if (limitAttempts) {
        const {failures, lockedUntil: until} = recordFailedAttempt();
        const left = FREE_ATTEMPTS - failures;
        if (until) {
          setNow(Date.now());
          setWaitUntil(until);
        }
        props.onError?.(
          until
            ? ''
            : left > 0 && left <= 2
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
    }
  }
};

interface PasscodeVerifyProps {
  passcode: string;
  onSuccess: () => void;
  onError?: (error: string) => void;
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
