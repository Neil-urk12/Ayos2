import { StyleSheet, View } from 'react-native';

import { useTheme } from '../../data/theme-store';
import type { LatLng } from '../../lib/location';

export type PinPickerMapProps = {
  /** Where the map opens: the current pin, GPS fix, or the default area. */
  start: LatLng;
  /** The spot under the pin, each time the user stops moving it. */
  onChange: (position: LatLng) => void;
};

/** About 300 m across: close enough to put the pin on the right spot of a street. */
export const PICKER_ZOOM = 17;

/**
 * The red drop pin fixed in the middle of the map; the user drags the map under it. Its tip
 * sits on the exact centre, so the centre of the map is where the report goes.
 */
export function CenterPin() {
  const { colors } = useTheme();
  return (
    <View style={styles.wrap} pointerEvents="none">
      <View style={[styles.pin, { backgroundColor: colors.danger, borderColor: colors.surface }]}>
        <View style={[styles.dot, { backgroundColor: colors.surface }]} />
      </View>
      <View style={styles.shadow} />
    </View>
  );
}

const PIN = 34;

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: PIN,
    // The tip of the rotated square is about 0.2 × its size below its box; lift it onto the centre.
    marginLeft: -PIN / 2,
    marginTop: -PIN * 1.2,
    alignItems: 'center',
  },
  pin: {
    width: PIN,
    height: PIN,
    borderRadius: PIN / 2,
    borderBottomRightRadius: 0,
    transform: [{ rotate: '45deg' }],
    borderWidth: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dot: { width: 10, height: 10, borderRadius: 5 },
  shadow: {
    marginTop: 6,
    width: 12,
    height: 5,
    borderRadius: 3,
    backgroundColor: 'rgba(0,0,0,0.25)',
  },
});
