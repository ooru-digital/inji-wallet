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
 * expires soon. Also returns the wallet's credentials it looked the names up in. Which cards
 * expire soon depends on today's date, so the list is worked out again whenever `refreshKey`
 * changes.
 */
export function useNotificationList(refreshKey?: unknown) {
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
    [log, walletCredentials, expiryDates, refreshKey],
  );

  return {activities, walletCredentials};
}

/**
 * Whether any notification is unread, for the bell on Home. Pass whether the screen is
 * focused: each time it is, the list and its read state are worked out again, so a card that
 * has since come close to expiring counts, and notifications read on the Notifications screen
 * stop counting.
 */
export function useHasUnreadNotifications(isFocused: boolean): boolean {
  const {activities} = useNotificationList(isFocused);
  return useNotificationReadState(activities, isFocused).unreadCount > 0;
}
