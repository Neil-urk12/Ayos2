import { router } from 'expo-router';
import { useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '../../components/ayos/button';
import { Icon } from '../../components/ayos/icon';
import { NoReports } from '../../components/ayos/no-reports';
import { ReportMap } from '../../components/ayos/report-map';
import { categoryIcons } from '../../components/ayos/report-map-shared';
import { ReportRow } from '../../components/ayos/report-row';
import { StatusBadge } from '../../components/ayos/status-badge';
import { categoryColors, fonts, radius, shadow, type } from '../../constants/design';
import {
  categoryLabels,
  categoryOrder,
  formatDay,
  formatDistance,
  metresBetween,
  type Category,
  type Report,
} from '../../data/reports';
import { useFeed, useUserPosition } from '../../data/reports-store';
import { useTheme } from '../../data/theme-store';
import { DEFAULT_AREA_NAME, MAP_CENTER, useLocationPermission } from '../../lib/location';

type Filter = 'all' | Category;

const NONE: Report[] = [];

const NEAR_RADIUS = 1000;
const WIDE_RADIUS = 3000;

export default function MapScreen() {
  const insets = useSafeAreaInsets();
  const open = useFeed((state) => state.lists?.open) ?? NONE;
  const userPosition = useUserPosition();
  const { colors } = useTheme();
  // Height of the "Near you" sheet, so the map keeps its controls and logo above it.
  const [sheetHeight, setSheetHeight] = useState(0);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [listOpen, setListOpen] = useState(false);
  // First open (spec): ask for location and say why. If it's refused, show the list around
  // the default area instead, opened until the user collapses it.
  const permission = useLocationPermission();
  const [collapsedByUser, setCollapsedByUser] = useState(false);
  const locationOff = permission.status === 'denied';
  const expanded = listOpen || (locationOff && !collapsedByUser);
  const toggleList = () => {
    if (expanded) {
      setListOpen(false);
      setCollapsedByUser(true);
    } else {
      setListOpen(true);
    }
  };
  const turnOnLocation = () =>
    permission.canAskAgain ? permission.request() : Linking.openSettings().catch(() => undefined);
  // The marker whose preview card is showing.
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const needle = query.trim().toLowerCase();
  const visible = open.filter(
    (r) =>
      (filter === 'all' || r.category === filter) &&
      (!needle || `${r.title} ${r.street} ${r.area}`.toLowerCase().includes(needle)),
  );

  const radiusLimit = expanded ? WIDE_RADIUS : NEAR_RADIUS;
  const nearby = visible
    .map((report) => ({ report, distance: metresBetween(report, userPosition ?? MAP_CENTER) }))
    .filter(({ distance }) => distance <= radiusLimit)
    .sort((a, b) => a.distance - b.distance);
  const listed = expanded ? nearby : nearby.slice(0, 2);

  const openReport = (report: Report) => router.push(`/report/${report.id}`);
  // Tapping a marker opens a preview card first; tapping the card opens Report details.
  const selected = visible.find((r) => r.id === selectedId) ?? null;

  return (
    <View style={[styles.screen, { backgroundColor: colors.map }]}>
      <ReportMap
        reports={visible}
        userPosition={userPosition}
        onOpen={(report) => setSelectedId(report.id)}
        bottomInset={sheetHeight}
      />

      <View style={[styles.top, { paddingTop: insets.top + 12 }]}>
        <View style={styles.searchRow}>
          <View style={[styles.search, { backgroundColor: colors.surface }]}>
            <Icon name="search" size={20} color={colors.textMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search a street or barangay"
              placeholderTextColor={colors.placeholder}
              accessibilityLabel="Search a street or barangay"
              returnKeyType="search"
              style={[styles.searchInput, { color: colors.text }]}
            />
          </View>
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chips}
        >
          {(['all', ...categoryOrder] as Filter[]).map((option) => {
            const active = filter === option;
            return (
              <Pressable
                key={option}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => setFilter(option)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: active ? colors.text : colors.surface,
                    borderColor: active ? colors.text : colors.borderStrong,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.chipText,
                    { color: active ? colors.onPrimary : colors.text },
                    active && styles.chipTextActive,
                  ]}
                >
                  {option === 'all' ? 'All' : categoryLabels[option]}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {selected && !expanded ? (
        <View style={[styles.previewWrap, { bottom: sheetHeight + 12 }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${categoryLabels[selected.category]}, reported ${formatDay(new Date(selected.createdAt))}, ${
              selected.reportCount
            } ${selected.reportCount === 1 ? 'report' : 'reports'}. Opens report details.`}
            onPress={() => openReport(selected)}
            style={({ pressed }) => [
              styles.preview,
              { backgroundColor: colors.surface },
              pressed && styles.previewPressed,
            ]}
          >
            <View
              style={[styles.previewIcon, { backgroundColor: categoryColors[selected.category] }]}
            >
              <Icon name={categoryIcons[selected.category]} size={20} color="#FFFFFF" />
            </View>
            <View style={styles.previewBody}>
              <Text style={[styles.previewCategory, { color: colors.text }]}>
                {categoryLabels[selected.category]}
              </Text>
              <Text style={[styles.previewMeta, { color: colors.textSecondary }]} numberOfLines={1}>
                {selected.title} · {selected.street}
              </Text>
              <Text style={[styles.previewMeta, { color: colors.textSecondary }]}>
                Reported {formatDay(new Date(selected.createdAt))} · {selected.reportCount}{' '}
                {selected.reportCount === 1 ? 'report' : 'reports'}
              </Text>
            </View>
            <Icon name="chevron-right" size={20} color={colors.textMuted} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close preview"
            onPress={() => setSelectedId(null)}
            hitSlop={10}
            style={[styles.previewClose, { backgroundColor: colors.surface }]}
          >
            <Icon name="x" size={16} color={colors.textSecondary} />
          </Pressable>
        </View>
      ) : null}

      {permission.status === 'undetermined' ? (
        <View style={styles.promptBackdrop}>
          <View
            style={[styles.prompt, { backgroundColor: colors.surface }]}
            accessibilityRole="alert"
            accessibilityLabel="Allow location"
          >
            <View style={[styles.promptIcon, { backgroundColor: colors.primarySoft }]}>
              <Icon name="pin" size={26} color={colors.primary} />
            </View>
            <Text style={[styles.promptTitle, { color: colors.text }]}>Allow location?</Text>
            <Text style={[styles.promptBody, { color: colors.textSecondary }]}>
              Ayos uses your location to show road problems near you, sorted by distance, and to
              mark where a problem is when you report it. It isn&apos;t shared with other residents.
            </Text>
            <Button label="Allow location" onPress={permission.request} />
            <Button label="Not now" variant="secondary" onPress={permission.decline} />
            <Text style={[styles.promptNote, { color: colors.textMuted }]}>
              Without it, you&apos;ll see reports around {DEFAULT_AREA_NAME}.
            </Text>
          </View>
        </View>
      ) : null}

      <View
        style={[styles.sheet, expanded && styles.sheetExpanded, { backgroundColor: colors.surface }]}
        onLayout={(event) => setSheetHeight(event.nativeEvent.layout.height)}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={expanded ? 'Collapse list' : 'Expand list'}
          onPress={toggleList}
          style={styles.handleArea}
          hitSlop={8}
        >
          <View style={[styles.handle, { backgroundColor: colors.borderStrong }]} />
        </Pressable>

        <View style={styles.sheetHeader}>
          <Text style={[styles.sheetTitle, { color: colors.text }]} accessibilityRole="header">
            Near you
          </Text>
          <Text style={[styles.sheetNote, { color: colors.textMuted }]}>
            Within {formatDistance(radiusLimit)}
          </Text>
        </View>

        {locationOff ? (
          <View
            style={[styles.offNote, { backgroundColor: colors.background }]}
            accessibilityRole="alert"
          >
            <Icon name="pin" size={18} color={colors.textSecondary} />
            <Text style={[styles.offText, { color: colors.textSecondary }]}>
              Location is off. Showing reports around {DEFAULT_AREA_NAME}.
            </Text>
            <Pressable accessibilityRole="button" onPress={turnOnLocation} hitSlop={8}>
              <Text style={[styles.offAction, { color: colors.primary }]}>Turn on</Text>
            </Pressable>
          </View>
        ) : null}

        <ScrollView
          scrollEnabled={expanded}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.list}
        >
          {listed.length === 0 ? (
            <NoReports
              text="No open reports here yet."
              style={[styles.empty, { color: colors.textMuted }]}
            />
          ) : (
            listed.map(({ report, distance }) => (
              <ReportRow
                key={report.id}
                title={report.title}
                meta={`${report.street} · ${formatDistance(distance)} · ${report.reportCount} ${
                  report.reportCount === 1 ? 'report' : 'reports'
                }`}
                photoUri={report.thumbnailUrl}
                trailing={<StatusBadge status={report.status} />}
                onPress={() => openReport(report)}
              />
            ))
          )}
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  top: { position: 'absolute', top: 0, left: 0, right: 0, gap: 12 },
  searchRow: { flexDirection: 'row', gap: 10, paddingHorizontal: 16 },
  search: {
    flex: 1,
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 15,
    borderRadius: radius.md,
    ...shadow.card,
  },
  searchInput: {
    flex: 1,
    height: '100%',
    fontFamily: fonts.regular,
    fontSize: 16,
  },
  chips: { gap: 8, paddingHorizontal: 16 },
  chip: {
    height: 36,
    paddingHorizontal: 15,
    justifyContent: 'center',
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  chipText: { fontFamily: fonts.medium, fontSize: 14.5 },
  chipTextActive: { fontFamily: fonts.semibold },
  previewWrap: { position: 'absolute', left: 16, right: 16 },
  preview: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    paddingRight: 12,
    borderRadius: radius.lg,
    ...shadow.raised,
  },
  previewPressed: { opacity: 0.85 },
  previewIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewBody: { flex: 1, gap: 2 },
  previewCategory: { fontFamily: fonts.semibold, fontSize: 16 },
  previewMeta: { ...type.meta, fontSize: 14 },
  previewClose: {
    position: 'absolute',
    top: -10,
    right: -6,
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadow.card,
  },
  promptBackdrop: {
    ...StyleSheet.absoluteFill,
    zIndex: 10,
    justifyContent: 'center',
    padding: 20,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
  },
  prompt: {
    gap: 12,
    padding: 20,
    borderRadius: radius.xl,
    ...shadow.raised,
  },
  promptIcon: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
  },
  promptTitle: { ...type.heading, textAlign: 'center' },
  promptBody: { ...type.body, textAlign: 'center' },
  promptNote: { ...type.small, textAlign: 'center' },
  offNote: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
    borderRadius: radius.md,
    marginBottom: 12,
  },
  offText: { ...type.meta, flex: 1 },
  offAction: { fontFamily: fonts.semibold, fontSize: 14 },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: 16,
    ...shadow.raised,
  },
  sheetExpanded: { top: '30%' },
  handleArea: { alignItems: 'center', paddingTop: 10, paddingBottom: 14 },
  handle: { width: 40, height: 4, borderRadius: 2 },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  sheetTitle: { ...type.heading, fontSize: 22 },
  sheetNote: { ...type.meta, fontSize: 14 },
  list: { gap: 14, paddingBottom: 18 },
  empty: { ...type.meta, paddingVertical: 12 },
});
