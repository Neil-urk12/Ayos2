import type { TextStyle } from 'react-native';

export const categoryColors = {
  road: '#B91C1C',
  drainage: '#1D4ED8',
  streetlight: '#A15C07',
  sidewalk: '#C2410C',
} as const;

export const fonts = {
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
  display: 'SpaceGrotesk_700Bold',
  displaySemibold: 'SpaceGrotesk_600SemiBold',
} as const;

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  pill: 999,
} as const;

export const space = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

/** Text styles without a colour, which comes from useTheme(). */
export const type = {
  hero: { fontFamily: fonts.display, fontSize: 32, lineHeight: 37 },
  title: { fontFamily: fonts.display, fontSize: 26, lineHeight: 32 },
  heading: { fontFamily: fonts.display, fontSize: 21, lineHeight: 26 },
  body: { fontFamily: fonts.regular, fontSize: 15, lineHeight: 22 },
  bodyStrong: { fontFamily: fonts.semibold, fontSize: 15, lineHeight: 21 },
  label: { fontFamily: fonts.semibold, fontSize: 14.5, lineHeight: 20 },
  meta: { fontFamily: fonts.regular, fontSize: 13.5, lineHeight: 19 },
  small: { fontFamily: fonts.regular, fontSize: 12.5, lineHeight: 18 },
} satisfies Record<string, TextStyle>;

export const shadow = {
  card: {
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 3,
  },
  raised: {
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.16,
    shadowRadius: 12,
    elevation: 8,
  },
} as const;
