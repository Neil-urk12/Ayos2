import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';

import { darkColors, lightColors, type ColorMode, type ColorPalette } from '../constants/theme';

const STORAGE_KEY = '@ayos/color-mode';

type ThemeContextValue = {
  /** The user's chosen setting: 'light', 'dark', or 'system'. */
  colorMode: ColorMode;
  /** The resolved palette to use for styling ('light' or 'dark'). */
  colors: ColorPalette;
  /** Whether the resolved palette is dark. */
  isDark: boolean;
  /** Persist a new colour-mode preference. */
  setColorMode: (mode: ColorMode) => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const systemScheme = useColorScheme();
  const [colorMode, setColorModeState] = useState<ColorMode>('system');
  const [hydrated, setHydrated] = useState(false);

  // Rehydrate persisted preference once on mount.
  useEffect(() => {
    AsyncStorage.getItem(STORAGE_KEY)
      .then((stored) => {
        if (stored === 'light' || stored === 'dark' || stored === 'system') {
          setColorModeState(stored);
        }
      })
      .catch(() => undefined)
      .finally(() => setHydrated(true));
  }, []);

  const setColorMode = useCallback((mode: ColorMode) => {
    setColorModeState(mode);
    AsyncStorage.setItem(STORAGE_KEY, mode).catch(() => undefined);
  }, []);

  const resolvedScheme =
    colorMode === 'system' ? (systemScheme ?? 'light') : colorMode;
  const isDark = resolvedScheme === 'dark';
  const colors = isDark ? darkColors : lightColors;

  // Don't render children until we've read the stored preference so there's no
  // flash of the wrong theme on cold start.
  if (!hydrated) return null;

  return (
    <ThemeContext.Provider value={{ colorMode, colors, isDark, setColorMode }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside <ThemeProvider>');
  return ctx;
}
