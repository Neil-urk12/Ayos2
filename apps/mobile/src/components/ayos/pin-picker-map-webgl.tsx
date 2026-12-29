import { StyleSheet, View } from 'react-native';

import { MapboxWeb } from './mapbox-web';
import { CenterPin, PICKER_ZOOM, type PinPickerMapProps } from './pin-picker-shared';
import { useTheme } from '../../data/theme-store';

/** Expo Go: Mapbox GL JS in a WebView; the user pans it under a pin fixed in the middle. */
export function PinPickerMap({ start, onChange }: PinPickerMapProps) {
  const { colors } = useTheme();
  return (
    <View style={[styles.wrap, { backgroundColor: colors.map }]}>
      <MapboxWeb center={start} zoom={PICKER_ZOOM} onCenterChange={onChange} />
      <CenterPin />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
});
