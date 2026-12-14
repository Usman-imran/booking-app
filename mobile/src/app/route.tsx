import { Stack, useLocalSearchParams } from 'expo-router';

import { stackHeader } from '@/lib/stackHeader';
import { RouteScreen } from '@/screens/RouteScreen';

// /route - today's route; ?date=YYYY-MM-DD another day; ?bookerId=… (the
// owner) a team member's.
export default function Route() {
  const { date, bookerId } = useLocalSearchParams<{ date?: string; bookerId?: string }>();
  return (
    <>
      <Stack.Screen options={{ ...stackHeader, title: 'Route Plan' }} />
      <RouteScreen initialDate={date || undefined} initialBookerId={bookerId || undefined} />
    </>
  );
}
