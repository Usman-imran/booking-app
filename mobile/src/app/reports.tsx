import { Stack, useLocalSearchParams } from 'expo-router';

import { SalesReportsScreen } from '@/screens/SalesReportsScreen';
import { stackHeader } from '@/lib/stackHeader';

export default function Route() {
  const { bookerId } = useLocalSearchParams<{ bookerId?: string }>();
  return (
    <>
      <Stack.Screen options={{ ...stackHeader, title: 'Sales Reports' }} />
      <SalesReportsScreen bookerId={bookerId || undefined} />
    </>
  );
}
