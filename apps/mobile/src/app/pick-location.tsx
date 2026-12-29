import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '../components/ayos/button';
import { Icon } from '../components/ayos/icon';
import { PinPickerMap } from '../components/ayos/pin-picker-map';
import { ScreenHeader } from '../components/ayos/screen-header';
import { fonts, type } from '../constants/design';
import { useTheme } from '../data/theme-store';
import { PINNED_ACCURACY, placeAt, type LatLng } from '../lib/location';
import { pinPickerStart, submitPin } from '../lib/pin-picker';

/**
 * FR-04: the user moves a pin on the map to set where the problem is, instead of (or to
 * correct) the GPS fix. Opened from New report; the chosen spot goes back with submitPin.
 */
export default function PickLocationScreen() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const [start] = useState(pinPickerStart);
  const [center, setCenter] = useState<LatLng>(start);
  const [address, setAddress] = useState<{ street: string; area: string } | null>(null);
  const [looking, setLooking] = useState(true);
  const lookup = useRef(0);

  const moveTo = (next: LatLng) => {
    setLooking(true);
    setCenter(next);
  };

  // Show the street under the pin, looked up after the map stops moving.
  useEffect(() => {
    const id = ++lookup.current;
    const timer = setTimeout(() => {
      placeAt(center, PINNED_ACCURACY)
        .then(({ street, area }) => id === lookup.current && setAddress({ street, area }))
        .finally(() => id === lookup.current && setLooking(false));
    }, 350);
    return () => clearTimeout(timer);
  }, [center]);

  const confirm = () => {
    submitPin(center);
    router.back();
  };

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <ScreenHeader title="Move the pin" />
      <View style={styles.map}>
        <PinPickerMap start={start} onChange={moveTo} />
      </View>

      <View
        style={[
          styles.footer,
          {
            paddingBottom: Math.max(insets.bottom, 16),
            backgroundColor: colors.surface,
            borderTopColor: colors.borderStrong,
          },
        ]}
      >
        <Text style={[styles.hint, { color: colors.textSecondary }]}>
          Move the map so the pin sits on the problem. Use this if GPS is off or put the pin in the
          wrong place.
        </Text>
        <View style={styles.addressRow} accessibilityLiveRegion="polite">
          <Icon name="pin" size={20} color={colors.danger} />
          {looking && !address ? (
            <ActivityIndicator color={colors.primary} />
          ) : (
            <View style={styles.addressText}>
              <Text style={[styles.street, { color: colors.text }]} numberOfLines={1}>
                {address?.street ?? 'Pinned location'}
              </Text>
              <Text style={[styles.area, { color: colors.textMuted }]} numberOfLines={1}>
                {address?.area ?? ''}
              </Text>
            </View>
          )}
        </View>
        <Button label="Use this location" onPress={confirm} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  map: { flex: 1 },
  footer: {
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  hint: { ...type.meta, fontSize: 14 },
  addressRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40 },
  addressText: { flex: 1 },
  street: { fontFamily: fonts.semibold, fontSize: 16 },
  area: { ...type.meta, fontSize: 14 },
});
