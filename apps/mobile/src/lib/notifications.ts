import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';

/**
 * Status-change notifications (FR-12). The API sends them through Expo's push service when LGU staff
 * change a report's status or post an update (apps/api/src/notifications.ts). Each one carries
 * data.reportId, and tapping it opens that report.
 *
 * Android only for now: iOS needs an Apple push key in the Expo project, which takes a paid Apple
 * developer account. Push also doesn't work in Expo Go; it needs a development build
 * (`npx expo run:android`).
 */

/** Must match ANDROID_CHANNEL in apps/api/src/notifications.ts. */
export const STATUS_CHANNEL = 'status-updates';

// Show the banner even when the app is open, so status changes aren't missed.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

/**
 * Asks for permission, and returns this phone's Expo push token for the API. Null if notifications
 * aren't available or were refused.
 */
export async function getPushToken(): Promise<string | null> {
  if (Platform.OS !== 'android' || !Device.isDevice) return null;

  await Notifications.setNotificationChannelAsync(STATUS_CHANNEL, {
    name: 'Report status updates',
    description: 'When the LGU changes the status of a report you filed or joined',
    importance: Notifications.AndroidImportance.HIGH,
  });

  const current = await Notifications.getPermissionsAsync();
  const permission = current.granted ? current : await Notifications.requestPermissionsAsync();
  if (!permission.granted) return null;

  try {
    const projectId = Constants.expoConfig?.extra?.eas?.projectId;
    return (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  } catch (error) {
    // No connection, Expo Go, no Google Play services, or google-services.json missing from the build.
    console.warn('[notifications] Could not get a push token:', error);
    return null;
  }
}

function openReport(response: Notifications.NotificationResponse | null | undefined) {
  const reportId = response?.notification.request.content.data?.reportId;
  if (typeof reportId === 'string' && reportId.length > 0) {
    router.push({ pathname: '/report/[id]', params: { id: reportId } });
  }
}

/**
 * Opens the report when a notification is tapped, including one that launched the app.
 * Mount once, inside the signed-in screens. Does nothing on web, where expo-notifications
 * has no getLastNotificationResponse (and this app has no web push).
 */
export const useOpenReportFromNotification: (enabled: boolean) => void =
  // Chosen once per platform, so the hook order never changes between renders.
  Platform.OS === 'web' ? () => undefined : useOpenReportFromNotificationNative;

function useOpenReportFromNotificationNative(enabled: boolean) {
  const last = Notifications.useLastNotificationResponse();

  useEffect(() => {
    if (enabled && last && last.actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER) {
      openReport(last);
      // So the same tap doesn't reopen the report the next time this screen mounts.
      Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
    }
  }, [enabled, last]);
}
