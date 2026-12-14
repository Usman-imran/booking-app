import { Stack } from 'expo-router';

import { stackHeader } from '@/lib/stackHeader';
import { PaymentsScreen } from '@/screens/PaymentsScreen';

export default function Route() {
  return (
    <>
      <Stack.Screen options={{ ...stackHeader, title: 'Collections' }} />
      <PaymentsScreen />
    </>
  );
}
