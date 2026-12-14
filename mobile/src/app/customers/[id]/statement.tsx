import { Stack, useLocalSearchParams } from 'expo-router';

import { stackHeader } from '@/lib/stackHeader';
import { CustomerStatementScreen } from '@/screens/CustomerStatementScreen';

export default function Route() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <>
      <Stack.Screen options={{ ...stackHeader, title: 'Statement' }} />
      <CustomerStatementScreen id={id} />
    </>
  );
}
