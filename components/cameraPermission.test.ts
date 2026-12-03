import {PermissionStatus} from 'expo-camera';
import {shouldAskForCamera} from './cameraPermission';

// The shared expo-camera mock leaves out the permission statuses.
jest.mock('expo-camera', () => ({
  PermissionStatus: {
    GRANTED: 'granted',
    UNDETERMINED: 'undetermined',
    DENIED: 'denied',
  },
}));

describe('shouldAskForCamera', () => {
  it('asks the first time', () => {
    expect(
      shouldAskForCamera({
        status: PermissionStatus.UNDETERMINED,
        canAskAgain: true,
      }),
    ).toBe(true);
  });

  it('asks again while Android still allows it', () => {
    expect(
      shouldAskForCamera({status: PermissionStatus.DENIED, canAskAgain: true}),
    ).toBe(true);
  });

  it("leaves it to Settings once Android won't ask any more", () => {
    expect(
      shouldAskForCamera({status: PermissionStatus.DENIED, canAskAgain: false}),
    ).toBe(false);
  });

  it("doesn't ask when the camera is already allowed", () => {
    expect(
      shouldAskForCamera({status: PermissionStatus.GRANTED, canAskAgain: true}),
    ).toBe(false);
  });
});
