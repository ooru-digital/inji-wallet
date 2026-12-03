import {PermissionStatus} from 'expo-camera';

/**
 * Whether to show the system camera prompt. Android still lets the app ask after "Only this
 * time" runs out or one "Don't allow": the status is denied but canAskAgain is true. Settings
 * is only for when it isn't.
 */
export function shouldAskForCamera(permission: {
  status: PermissionStatus;
  canAskAgain: boolean;
}): boolean {
  return (
    permission.status === PermissionStatus.UNDETERMINED ||
    (permission.status === PermissionStatus.DENIED && permission.canAskAgain)
  );
}
