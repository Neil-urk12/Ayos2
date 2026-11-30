import { StyleSheet, View } from 'react-native';

import { CenterPin, PICKER_ZOOM, type PinPickerMapProps } from './pin-picker-shared';
import { colors } from '../../constants/design';
import { Mapbox, toPosition } from '../../lib/mapbox';

/** APK / dev build: the native Mapbox map; the user pans it under a pin fixed in the middle. */
export function PinPickerMap({ start, onChange }: PinPickerMapProps) {
  return (
    <View style={styles.wrap}>
      <Mapbox.MapView
        style={StyleSheet.absoluteFill}
        styleURL={Mapbox.StyleURL.Street}
        rotateEnabled={false}
        pitchEnabled={false}
        scaleBarEnabled={false}
        compassEnabled={false}
        onMapIdle={(state) => {
          const [longitude, latitude] = state.properties.center;
          if (typeof latitude === 'number' && typeof longitude === 'number') {
            onChange({ latitude, longitude });
          }
        }}
      >
        <Mapbox.Camera
          defaultSettings={{ centerCoordinate: toPosition(start), zoomLevel: PICKER_ZOOM }}
        />
        <Mapbox.LocationPuck puckBearingEnabled={false} />
      </Mapbox.MapView>
      <CenterPin />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.map },
});
