import { StyleSheet, View } from 'react-native';

import { useTheme } from '../../data/theme-store';

/** The drawn mini map with a centred pin: shown on web, and on phones until there's a GPS fix. */
export function PlaceDrawing() {
  const { colors } = useTheme();
  const road = { backgroundColor: colors.mapRoad };
  return (
    <View
      style={[styles.miniMap, { backgroundColor: colors.map }]}
      accessibilityLabel="Map preview of the pin"
    >
      <View style={[styles.miniRoadAcross, road]} />
      <View style={[styles.miniRoadDown, road]} />
      <View style={styles.pin}>
        <View style={[styles.pinHead, { backgroundColor: colors.danger }]}>
          <View style={[styles.pinDot, { backgroundColor: colors.surface }]} />
        </View>
      </View>
    </View>
  );
}

export const PREVIEW_HEIGHT = 84;

const styles = StyleSheet.create({
  miniMap: { height: PREVIEW_HEIGHT, overflow: 'hidden' },
  miniRoadAcross: {
    position: 'absolute',
    left: '-10%',
    width: '120%',
    top: 30,
    height: 14,
    transform: [{ rotate: '1.5deg' }],
  },
  miniRoadDown: {
    position: 'absolute',
    top: -20,
    height: 130,
    left: '43%',
    width: 14,
    transform: [{ rotate: '-8deg' }],
  },
  pin: { position: 'absolute', left: '45%', top: 16 },
  pinHead: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderBottomRightRadius: 0,
    alignItems: 'center',
    justifyContent: 'center',
    transform: [{ rotate: '45deg' }],
  },
  pinDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
});
