import {NativeEventEmitter, NativeModules, Platform} from 'react-native';
import {
  LdsFiles,
  PassportReader,
  PassportReaderErrorCode,
  ReadOptions,
  ReadProgress,
  ReadResult,
} from './types';

export * from './types';

const PROGRESS_EVENT = 'CredIssuerPassportReaderProgress';

type NativeReader = {
  isSupported(): Promise<boolean>;
  isEnabled(): Promise<boolean>;
  openSettings(): void;
  read(options: ReadOptions): Promise<ReadResult>;
  cancel(): void;
  verifyPassive: PassportReader['verifyPassive'];
  describe: PassportReader['describe'];
};

const native: NativeReader | undefined = NativeModules.CredIssuerPassportReader;

const KNOWN_CODES: PassportReaderErrorCode[] = [
  'NFC_UNSUPPORTED',
  'NFC_DISABLED',
  'TAG_LOST',
  'WEAK_SIGNAL',
  'ACCESS_DENIED',
  'UNSUPPORTED_DOCUMENT',
  'TIMEOUT',
  'CANCELLED',
];

/** The error type a native failure names in brackets at the end of its message, for support. */
export function readerErrorDetail(error: unknown): string | undefined {
  const message = (error as {message?: string})?.message ?? '';
  return message.match(/\(([A-Za-z0-9_$.]+)\)$/)?.[1];
}

/** The reader's error code, or TAG_LOST for anything unexpected (which offers a retry). */
export function readerErrorCode(error: unknown): PassportReaderErrorCode {
  const code = (error as {code?: string})?.code;
  return KNOWN_CODES.includes(code as PassportReaderErrorCode)
    ? (code as PassportReaderErrorCode)
    : 'TAG_LOST';
}

const nativeReader: PassportReader = {
  async isSupported() {
    return native ? native.isSupported() : false;
  },
  async isEnabled() {
    return native ? native.isEnabled() : false;
  },
  openSettings() {
    native?.openSettings();
  },
  async read(options: ReadOptions, onProgress: (p: ReadProgress) => void) {
    if (!native) {
      throw Object.assign(new Error('Passport reading is not available'), {
        code: 'NFC_UNSUPPORTED',
      });
    }
    const emitter = new NativeEventEmitter(
      NativeModules.CredIssuerPassportReader,
    );
    const subscription = emitter.addListener(PROGRESS_EVENT, onProgress);
    try {
      return await native.read(options);
    } finally {
      subscription.remove();
    }
  },
  cancel() {
    native?.cancel();
  },
  verifyPassive(files: LdsFiles, cscas: string[]) {
    if (!native) {
      return Promise.reject(new Error('Passport reading is not available'));
    }
    return native.verifyPassive(files, cscas);
  },
  describe(files) {
    if (!native) {
      return Promise.reject(new Error('Passport reading is not available'));
    }
    return native.describe(files);
  },
};

/**
 * The passport reader for this build. Only Android has the native reader so far; iOS reports
 * unsupported until its module lands.
 */
export const passportReader: PassportReader =
  Platform.OS === 'android'
    ? nativeReader
    : {...nativeReader, isSupported: async () => false};
