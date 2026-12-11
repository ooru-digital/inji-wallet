jest.mock('react-i18next', () => ({
  initReactI18next: {type: '3rdParty', init: jest.fn()},
  useTranslation: () => ({t: (key: string) => key}),
}));
jest.mock('expo-camera', () => ({Camera: {}}));
jest.mock('../../shared/constants', () => ({
  ...jest.requireActual('../../shared/constants'),
  SNAPKYC_DEBUG_SKIP_FACE_IMAGE_ENABLED: false,
  SNAPKYC_RELAYING_PARTY_NAME_VALUE: 'test',
}));
jest.mock('../../shared/snapKyc/SnapKycLiveness', () => ({}));
jest.mock('../../shared/snapKyc/compareProbeWithVcFace', () => ({}));
jest.mock('../../shared/snapKyc/compressFaceImage', () => ({}));

import {faceFailureTexts, livenessErrorOutcome} from './SnapKycFaceScanner';

// A camera that can't be opened was reported as "We couldn't verify your face" (credflow-api#5466).
describe('livenessErrorOutcome', () => {
  it('reports a camera that could not be opened as such', () => {
    expect(livenessErrorOutcome('E_CAMERA_UNAVAILABLE')).toBe(
      'cameraUnavailable',
    );
  });

  it('sends refused camera access to the permission page', () => {
    expect(livenessErrorOutcome('E_CAMERA_PERMISSION')).toBe(
      'permissionDenied',
    );
  });

  it('keeps a cancel as a cancel', () => {
    expect(livenessErrorOutcome('E_CANCELLED')).toBe('cancelled');
  });

  it('still reports other failures as not verified', () => {
    expect(livenessErrorOutcome('E_LAUNCH_FAILED')).toBe('notVerified');
    expect(livenessErrorOutcome(undefined)).toBe('notVerified');
  });
});

describe('faceFailureTexts', () => {
  it('says the camera could not be opened, without selfie tips', () => {
    expect(faceFailureTexts('cameraUnavailable')).toEqual({
      title: 'cameraUnavailableTitle',
      message: 'cameraUnavailableMessage',
      tips: [],
    });
  });

  it('keeps the face title, message and tips for a face that was not verified', () => {
    expect(faceFailureTexts('notVerified')).toEqual({
      title: 'notMatchedTitle',
      message: 'notVerifiedMessage',
      tips: ['tipLighting', 'tipCoverings', 'tipSteady'],
    });
    expect(faceFailureTexts('mismatch').message).toBe('notMatchedMessage');
  });

  it('leaves the tips out when the photo could not be loaded', () => {
    expect(faceFailureTexts('portraitUnavailable')).toEqual({
      title: 'notMatchedTitle',
      message: 'portraitUnavailableMessage',
      tips: [],
    });
  });
});
