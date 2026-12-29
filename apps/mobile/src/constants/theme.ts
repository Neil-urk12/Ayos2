/** The light and dark palettes, with the same keys. Get the current one with useTheme(). */

export const lightColors = {
  background: '#F4F6F9',
  surface: '#FFFFFF',
  border: '#E3E7ED',
  borderStrong: '#D3D9E1',
  borderDashed: '#A9B1BC',
  divider: '#E5E8EC',
  chip: '#EEF0F3',

  text: '#141A26',
  textSecondary: '#4B5563',
  textMuted: '#6B7280',
  placeholder: '#7A818C',

  primary: '#1D4ED8',
  primaryPressed: '#1E40AF',
  primarySoft: '#EEF4FF',
  onPrimarySoft: '#1E3A8A',
  /** On anything filled with `primary`, `success` or `text`. */
  onPrimary: '#FFFFFF',

  danger: '#C81E1E',
  dangerSoft: '#FEF2F2',
  dangerBorder: '#FECACA',
  success: '#047857',
  successSoft: '#ECFDF5',
  successBorder: '#A7F3D0',
  onSuccessSoft: '#065F46',
  warning: '#B45309',

  photo: '#D8D4CE',
  photoIcon: '#5B6170',
  photoBadge: 'rgba(41, 45, 54, 0.88)',

  map: '#E7EAEE',
  mapRoad: '#FFFFFF',
  mapPark: '#DCE7D9',
} as const;

export const darkColors = {
  background: '#0F1117',
  surface: '#1C1F2A',
  border: '#2A2F3D',
  borderStrong: '#363C4E',
  borderDashed: '#5B6478',
  divider: '#2A2F3D',
  chip: '#2A2F3D',

  text: '#E8ECF4',
  textSecondary: '#9CA3AF',
  textMuted: '#9199A9',
  placeholder: '#9199A9',

  // Light enough to read as text on the dark surfaces, so what's on it is dark.
  primary: '#7FA5FF',
  primaryPressed: '#A3BFFF',
  primarySoft: '#1A2850',
  onPrimarySoft: '#C7D7FE',
  onPrimary: '#0F1117',

  danger: '#F87171',
  dangerSoft: '#3B1518',
  dangerBorder: '#7F1D1D',
  success: '#34D399',
  successSoft: '#052E20',
  successBorder: '#064E32',
  onSuccessSoft: '#A7F3D0',
  warning: '#FBBF24',

  photo: '#2C2A28',
  photoIcon: '#9CA3AF',
  photoBadge: 'rgba(0, 0, 0, 0.72)',

  map: '#1A1E2A',
  mapRoad: '#252A38',
  mapPark: '#1A2420',
} as const;

export type ColorPalette = Record<keyof typeof lightColors, string>;
export type ColorMode = 'light' | 'dark' | 'system';
