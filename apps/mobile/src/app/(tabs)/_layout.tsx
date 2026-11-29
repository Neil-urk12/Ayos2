import { Tabs } from 'expo-router/js-tabs';

import { TabBar } from '../../components/ayos/tab-bar';
import { useTheme } from '../../data/theme-store';

export default function TabLayout() {
  const { colors } = useTheme();
  return (
    <Tabs
      tabBar={(props) => <TabBar {...props} />}
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: colors.background },
      }}
    >
      <Tabs.Screen name="map" />
      <Tabs.Screen name="my-reports" />
      <Tabs.Screen name="safety-tips" />
      <Tabs.Screen name="profile" />
    </Tabs>
  );
}
