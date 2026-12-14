import { Stack, useLocalSearchParams } from 'expo-router';

import { stackHeader } from '@/lib/stackHeader';
import { RecordPaymentScreen } from '@/screens/RecordPaymentScreen';

// /payments/new, or /payments/new?customerId=… with the shop already chosen.
export default function Route() {
  const { customerId } = useLocalSearchParams<{ customerId?: string }>();
  return (
    <>
      <Stack.Screen options={{ ...stackHeader, title: 'Collect Payment' }} />
      <RecordPaymentScreen customerId={customerId || undefined} />
    </>
  );
}
