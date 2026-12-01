import {useMemo} from 'react';
import {VCActivityLog} from '../../components/ActivityLogEvent';
import {
  useHistoryTab,
  useNotificationReadState,
  useWalletCredentials,
  useWalletExpiryDates,
} from './HistoryScreenController';
import {expiryNotices, withCardNames} from './historyNotifications';

/**
 * The notifications: the activity log, with card names, and a notice for each card that
 * expires soon. Also returns the wallet's credentials it looked the names up in.
 */
export function useNotificationList() {
  const {activities: log} = useHistoryTab();
  const walletCredentials = useWalletCredentials();
  const expiryDates = useWalletExpiryDates(walletCredentials);

  const activities = useMemo(
    () => [
      ...log.map(activity =>
        withCardNames(activity, walletCredentials.get(activity._vcKey)),
      ),
      ...expiryNotices(expiryDates, log).map(notice => {
        const card = walletCredentials.get(notice._vcKey);
        return VCActivityLog.getLogFromObject({
          ...notice,
          issuer: card?.issuerHost ?? '',
          ...VCActivityLog.namesFrom(card),
        });
      }),
    ],
    [log, walletCredentials, expiryDates],
  );

  return {activities, walletCredentials};
}

/**
 * Whether any notification is unread, for the bell on Home. Pass whether the screen is
 * focused: the read state is loaded again each time it is, so notifications read on the
 * Notifications screen stop counting when the holder comes back.
 */
export function useHasUnreadNotifications(isFocused: boolean): boolean {
  const {activities} = useNotificationList();
  return useNotificationReadState(activities, isFocused).unreadCount > 0;
}
