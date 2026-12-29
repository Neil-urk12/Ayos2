import { useState } from 'react';
import { Pressable, StyleSheet, View, type GestureResponderEvent } from 'react-native';

import { MapBackdrop } from './map-backdrop';
import type { PinPickerMapProps } from './pin-picker-shared';
import { useTheme } from '../../data/theme-store';
import { fromMapPosition, toMapPosition } from '../../lib/location';

/**
 * Web: the Mapbox native SDK doesn't run in the browser, so the picker is the drawn street map
 * (the same one the web map uses). Tapping it moves the pin there.
 */
export function PinPickerMap({ start, onChange }: PinPickerMapProps) {
  const { colors } = useTheme();
  const [spot, setSpot] = useState(() => toMapPosition(start));
  const [size, setSize] = useState({ width: 1, height: 1 });

  const move = (event: GestureResponderEvent) => {
    const { locationX, locationY } = event.nativeEvent;
    const next = {
      x: Math.min(0.98, Math.max(0.02, locationX / size.width)),
      y: Math.min(0.98, Math.max(0.02, locationY / size.height)),
    };
    setSpot(next);
    onChange(fromMapPosition(next));
  };

  return (
    <Pressable
      style={[styles.wrap, { backgroundColor: colors.map }]}
      onPress={move}
      onLayout={(e) => setSize(e.nativeEvent.layout)}
      accessibilityLabel="Map. Tap where the problem is to move the pin."
    >
      <MapBackdrop />
      <View
        style={[styles.pinWrap, { left: `${spot.x * 100}%`, top: `${spot.y * 100}%` }]}
        pointerEvents="none"
      >
        <View style={[styles.pin, { backgroundColor: colors.danger, borderColor: colors.surface }]}>
          <View style={[styles.dot, { backgroundColor: colors.surface }]} />
        </View>
      </View>
    </Pressable>
  );
}

const PIN = 34;

const styles = StyleSheet.create({
  wrap: { flex: 1, overflow: 'hidden' },
  pinWrap: { position: 'absolute', marginLeft: -PIN / 2, marginTop: -PIN * 1.2 },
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
});
