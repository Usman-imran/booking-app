import { Stack } from 'expo-router';

import { stackHeader } from '@/lib/stackHeader';
import { TeamScreen } from '@/screens/TeamScreen';

export default function Route() {
  return (
    <>
      <Stack.Screen options={{ ...stackHeader, title: 'My Team' }} />
      <TeamScreen />
    </>
  );
}
