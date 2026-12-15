jest.mock('react-native-location', () => ({
  __esModule: true,
  default: {
    configure: jest.fn(),
    checkPermission: jest.fn(),
    requestPermission: jest.fn(),
  },
}));

import RNLocation from 'react-native-location';

// The Android file: Jest resolves './location' to location.ios.ts, which doesn't use the library.
const {
  checkLocationPermissionStatus,
  requestLocationPermission,
} = require('./location.ts');

const mocked = RNLocation as unknown as {
  configure: jest.Mock;
  checkPermission: jest.Mock;
  requestPermission: jest.Mock;
};

describe('location', () => {
  it('does not set up location updates when the app loads it', () => {
    // configure() checks the phone's location settings at once and, with location off, shows
    // Google's dialog while the app is still starting (crash or white screen, credflow-api#5460).
    expect(mocked.configure).not.toHaveBeenCalled();
  });

  it('reports the permission state without setting up location updates', async () => {
    mocked.checkPermission.mockResolvedValue(true);
    const onEnabled = jest.fn();
    const onDisabled = jest.fn();

    checkLocationPermissionStatus(onEnabled, onDisabled);
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(onEnabled).toHaveBeenCalled();
    expect(onDisabled).not.toHaveBeenCalled();
    expect(mocked.configure).not.toHaveBeenCalled();
  });

  it('asks for the permission without setting up location updates', async () => {
    mocked.requestPermission.mockResolvedValue(false);
    const onEnabled = jest.fn();
    const onDisabled = jest.fn();

    await requestLocationPermission(onEnabled, onDisabled);

    expect(onDisabled).toHaveBeenCalled();
    expect(onEnabled).not.toHaveBeenCalled();
    expect(mocked.configure).not.toHaveBeenCalled();
  });
});
