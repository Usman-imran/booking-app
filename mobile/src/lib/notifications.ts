import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { useEffect, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

import { getUnreadCount, registerPushToken, unregisterPushToken, type AppNotification } from './api/notifications';
import { readJson, writeJson } from './offline/storage';

// Notifications on the device: the unread badge on the Home bell, push
// registration with the backend, and where a tapped notification leads.
//
// The backend keeps every notification in an in-app feed, so the bell
// works on any phone. Push is the extra: it needs a development or store
// build (Expo Go on Android can't receive remote push since SDK 53) and,
// on Android, FCM credentials in the EAS project. Every step here fails
// quietly - a phone that can't do push still gets the feed.

const PUSH_TOKEN_KEY = 'orderBookingApp.pushToken';

// --- Unread badge -----------------------------------------------------------

let unread = 0;
const listeners = new Set<() => void>();

function setUnread(value: number) {
  if (value === unread) return;
  unread = value;
  listeners.forEach((listener) => listener());
}

export function refreshUnreadCount() {
  return getUnreadCount()
    .then((data) => setUnread(data.unread))
    .catch(() => {});
}

export function useUnreadCount() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => unread
  );
}

// --- Where a notification leads -----------------------------------------

export function openNotificationTarget(data: AppNotification['data'] | Record<string, unknown> | undefined) {
  if (!data) return;
  if (typeof data.orderId === 'string') router.push(`/orders/${data.orderId}`);
  else if (typeof data.customerId === 'string') router.push(`/customers/${data.customerId}/statement`);
  else if (typeof data.date === 'string') router.push(`/route?date=${data.date}`);
  else router.push('/notifications');
}

// --- Push registration -------------------------------------------------

if (Platform.OS !== 'web') {
  // Shown while the app is open too: a banner, and kept in the tray.
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

// Asks for permission (once - the OS remembers the answer), gets this
// device's Expo push token and gives it to the backend for the signed-in
// user. Safe to call on every start.
export async function registerForPush() {
  if (Platform.OS === 'web') return;
  try {
    // Android 13+ only shows the permission prompt once a channel exists.
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'Orders and payments',
        importance: Notifications.AndroidImportance.HIGH,
      });
    }

    const existing = await Notifications.getPermissionsAsync();
    let granted = existing.granted;
    if (!granted && existing.canAskAgain) {
      granted = (await Notifications.requestPermissionsAsync()).granted;
    }
    if (!granted) return;

    const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
    const { data: token } = await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined);
    await registerPushToken(token, Platform.OS);
    await writeJson(PUSH_TOKEN_KEY, token);
  } catch (err) {
    // Expo Go, no FCM credentials, no network: the in-app feed still works.
    console.log('[push] not registered:', err instanceof Error ? err.message : err);
  }
}

// On sign-out, so this phone stops receiving the previous user's pushes.
// Must run while the session's token is still set.
export async function unregisterPush() {
  const token = await readJson<string>(PUSH_TOKEN_KEY).catch(() => null);
  if (!token) return;
  await unregisterPushToken(token).catch(() => {});
  await writeJson(PUSH_TOKEN_KEY, null).catch(() => {});
}

// Mounted once while signed in: keeps the badge current when a push
// arrives, and opens what a tapped notification is about - including the
// tap that launched the app.
export function useNotificationRouting(signedIn: boolean) {
  useEffect(() => {
    if (!signedIn) return;
    refreshUnreadCount();
    if (Platform.OS === 'web') return;

    registerForPush();

    const received = Notifications.addNotificationReceivedListener(() => {
      refreshUnreadCount();
    });
    const tapped = Notifications.addNotificationResponseReceivedListener((response) => {
      if (response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
      refreshUnreadCount();
      openNotificationTarget(response.notification.request.content.data);
    });

    let cancelled = false;
    Notifications.getLastNotificationResponseAsync()
      .then((response) => {
        if (cancelled || !response) return;
        Notifications.clearLastNotificationResponseAsync().catch(() => {});
        openNotificationTarget(response.notification.request.content.data);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      received.remove();
      tapped.remove();
    };
  }, [signedIn]);
}
