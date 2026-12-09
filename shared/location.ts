import RNLocation from 'react-native-location';

// No RNLocation.configure() here. The wallet only checks and asks for the location permission
// (Android needs it for Bluetooth sharing); it never reads the location. configure() is only for
// location updates, and on Android it checks the phone's location settings straight away: with
// location off it opens Google's "Location Accuracy" dialog, and called while the app is still
// starting (this file is loaded at start-up), it crashes the app or leaves it on a white screen.

export function checkLocationPermissionStatus(
  onEnabled: () => void,
  onDisabled: () => void,
) {
  RNLocation.checkPermission({
    android: {
      detail: 'fine',
    },
  })
    .then(granted => {
      if (granted) {
        return onEnabled();
      } else {
        return onDisabled();
      }
    })
    .catch(err => console.error('Error getting location:', err));
}

export async function requestLocationPermission(
  onEnabled: () => void,
  onDisabled: () => void,
) {
  try {
    const granted = await RNLocation.requestPermission({
      android: {
        detail: 'fine',
      },
    });
    if (granted) {
      return onEnabled();
    } else {
      return onDisabled();
    }
  } catch (error) {
    console.error('Error while requesting location permission', error);
  }
}
