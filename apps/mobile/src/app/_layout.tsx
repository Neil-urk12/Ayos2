import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
} from '@expo-google-fonts/inter';
import { SpaceGrotesk_600SemiBold, SpaceGrotesk_700Bold } from '@expo-google-fonts/space-grotesk';
import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';

import { AuthProvider, useAuth } from '../data/auth-store';
import { ReportsProvider } from '../data/reports-store';
import { ThemeProvider, useTheme } from '../data/theme-store';
import { useOpenReportFromNotification } from '../lib/notifications';

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <RootNavigator />
      </AuthProvider>
    </ThemeProvider>
  );
}

function RootNavigator() {
  const { signedIn, ready: sessionReady } = useAuth();
  const { colors, isDark } = useTheme();
  const [loaded, error] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    SpaceGrotesk_600SemiBold,
    SpaceGrotesk_700Bold,
  });

  // Keep the splash up until fonts load and any saved session has been read from the phone,
  // so signed-in users don't see the sign-in screen flash first.
  const ready = (loaded || error !== null) && sessionReady;

  // Tapping a status notification opens that report, once the signed-in screens exist. The session is
  // often read before the fonts load, and opening a report without any screens starts the app twice.
  useOpenReportFromNotification(signedIn && ready);

  useEffect(() => {
    if (ready) {
      SplashScreen.hideAsync();
    }
  }, [ready]);

  if (!ready) {
    return null;
  }

  // When a guard blocks the current screen, redirectTo names the one to show instead: sign-in
  // (index) after signing out, and the tabs after signing in.
  return (
    <ReportsProvider>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.background },
        }}
      >
        <Stack.Protected guard={signedIn} redirectTo="index">
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="create-report" />
          <Stack.Screen name="duplicate-check" />
          <Stack.Screen name="pick-location" />
          <Stack.Screen name="report/[id]" />
        </Stack.Protected>
        <Stack.Protected guard={!signedIn} redirectTo="(tabs)">
          <Stack.Screen name="index" />
          <Stack.Screen name="create-account" />
        </Stack.Protected>
      </Stack>
    </ReportsProvider>
  );
}
