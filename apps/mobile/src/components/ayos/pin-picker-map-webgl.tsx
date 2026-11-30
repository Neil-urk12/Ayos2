import { StyleSheet, View } from 'react-native';

import { MapboxWeb } from './mapbox-web';
import { CenterPin, PICKER_ZOOM, type PinPickerMapProps } from './pin-picker-shared';
import { colors } from '../../constants/design';

/** Expo Go: Mapbox GL JS in a WebView; the user pans it under a pin fixed in the middle. */
export function PinPickerMap({ start, onChange }: PinPickerMapProps) {
  return (
    <View style={styles.wrap}>
      <MapboxWeb center={start} zoom={PICKER_ZOOM} onCenterChange={onChange} />
      <CenterPin />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.map },
});
