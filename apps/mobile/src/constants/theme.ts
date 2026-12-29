/**
 * Light and dark color palettes for Ayos.
 *
 * Both objects share the exact same keys as the original `colors` export so
 * every component can swap palettes without touching its prop names.
 */

export const lightColors = {
  background: '#F4F6F9',
  surface: '#FFFFFF',
  border: '#E3E7ED',
  borderStrong: '#D3D9E1',
  divider: '#E5E8EC',

  text: '#141A26',
  textSecondary: '#4B5563',
  textMuted: '#6B7280',
  placeholder: '#7A818C',

  primary: '#1D4ED8',
  primaryPressed: '#1E40AF',
  primarySoft: '#EEF4FF',
  onPrimary: '#FFFFFF',

  danger: '#C81E1E',
  success: '#047857',
  successSoft: '#ECFDF5',
  successBorder: '#A7F3D0',
  warning: '#B45309',

  photo: '#D8D4CE',
  photoAlt: '#CCD5E0',
  photoWarm: '#E2DACF',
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
  divider: '#2A2F3D',

  text: '#E8ECF4',
  textSecondary: '#9CA3AF',
  textMuted: '#6B7280',
  placeholder: '#6B7280',

  primary: '#3B6FE8',
  primaryPressed: '#4F7FF0',
  primarySoft: '#1A2850',
  onPrimary: '#FFFFFF',

  danger: '#F87171',
  success: '#34D399',
  successSoft: '#052E20',
  successBorder: '#064E32',
  warning: '#FBBF24',

  photo: '#2C2A28',
  photoAlt: '#1E2733',
  photoWarm: '#2D2520',
  photoBadge: 'rgba(0, 0, 0, 0.72)',

  map: '#1A1E2A',
  mapRoad: '#252A38',
  mapPark: '#1A2420',
} as const;

export type ColorPalette = Record<keyof typeof lightColors, string>;
export type ColorMode = 'light' | 'dark' | 'system';
