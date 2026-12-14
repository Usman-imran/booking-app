import { Stack, useLocalSearchParams } from 'expo-router';

import { CreateOrderScreen } from '@/screens/CreateOrderScreen';
import { stackHeader } from '@/lib/stackHeader';

// /orders/new builds a new order; /orders/new?draftId=… continues a draft;
// /orders/new?reorderFrom=… starts a new order from a previous one;
// /orders/new?customerId=… starts one for that shop.
export default function NewOrderRoute() {
  const { draftId, reorderFrom, customerId } = useLocalSearchParams<{
    draftId?: string;
    reorderFrom?: string;
    customerId?: string;
  }>();
  return (
    <>
      <Stack.Screen options={{ ...stackHeader, title: draftId ? 'Continue Draft' : reorderFrom ? 'Re-order' : 'Create Order' }} />
      <CreateOrderScreen
        draftId={draftId || undefined}
        reorderFrom={reorderFrom || undefined}
        customerId={customerId || undefined}
      />
    </>
  );
}
