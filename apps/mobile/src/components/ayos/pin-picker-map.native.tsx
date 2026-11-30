import type { PinPickerMapProps } from './pin-picker-shared';
import { hasMapbox } from '../../lib/expo-go';

/**
 * Phone: the native Mapbox picker, or Mapbox GL JS in a WebView when the app has no Mapbox
 * native code (Expo Go). Loaded with require so the native module is never evaluated without it.
 */
export const PinPickerMap: (props: PinPickerMapProps) => React.JSX.Element = hasMapbox
  ? (require('./pin-picker-map-mapbox') as typeof import('./pin-picker-map-mapbox')).PinPickerMap
  : (require('./pin-picker-map-webgl') as typeof import('./pin-picker-map-webgl')).PinPickerMap;
