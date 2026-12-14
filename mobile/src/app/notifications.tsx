import { Stack } from 'expo-router';

import { stackHeader } from '@/lib/stackHeader';
import { NotificationsScreen } from '@/screens/NotificationsScreen';

export default function Route() {
  return (
    <>
      <Stack.Screen options={{ ...stackHeader, title: 'Notifications' }} />
      <NotificationsScreen />
    </>
  );
}
