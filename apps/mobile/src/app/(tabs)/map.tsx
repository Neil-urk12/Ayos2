import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '../../components/ayos/icon';
import { ReportMap } from '../../components/ayos/report-map';
import { categoryIcons } from '../../components/ayos/report-map-shared';
import { ReportRow } from '../../components/ayos/report-row';
import { StatusBadge } from '../../components/ayos/status-badge';
import { categoryColors, fonts, radius, shadow, type } from '../../constants/design';
import {
  categoryLabels,
  categoryOrder,
  formatDistance,
  type Category,
  type Report,
} from '../../data/reports';
import { useReports } from '../../data/reports-store';
import { useTheme } from '../../data/theme-store';

type Filter = 'all' | Category;

const NEAR_RADIUS = 1000;
const WIDE_RADIUS = 3000;

export default function MapScreen() {
  const insets = useSafeAreaInsets();
  const { reports, userPosition } = useReports();
  const { colors } = useTheme();
  // Height of the "Near you" sheet, so the map keeps its controls and logo above it.
  const [sheetHeight, setSheetHeight] = useState(0);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  // The marker whose preview card is showing.
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const needle = query.trim().toLowerCase();
  const visible = reports.filter(
    (r) =>
      r.status !== 'resolved' &&
      r.status !== 'removed' &&
      // Merged reports are shown through the report they were merged into.
      !r.mergedInto &&
      (filter === 'all' || r.category === filter) &&
      (!needle || `${r.title} ${r.street} ${r.area}`.toLowerCase().includes(needle)),
  );

  const radiusLimit = expanded ? WIDE_RADIUS : NEAR_RADIUS;
  const nearby = visible
    .filter((r) => r.distance <= radiusLimit)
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
            accessibilityLabel={`${categoryLabels[selected.category]}, reported ${selected.reportedOn}, ${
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
                Reported {selected.reportedOn} · {selected.reportCount}{' '}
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

      <View
        style={[styles.sheet, expanded && styles.sheetExpanded, { backgroundColor: colors.surface }]}
        onLayout={(event) => setSheetHeight(event.nativeEvent.layout.height)}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={expanded ? 'Collapse list' : 'Expand list'}
          onPress={() => setExpanded((value) => !value)}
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

        <ScrollView
          scrollEnabled={expanded}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.list}
        >
          {listed.length === 0 ? (
            <Text style={[styles.empty, { color: colors.textMuted }]}>No open reports here yet.</Text>
          ) : (
            listed.map((report) => (
              <ReportRow
                key={report.id}
                title={report.title}
                meta={`${report.street} · ${formatDistance(report.distance)} · ${report.reportCount} ${
                  report.reportCount === 1 ? 'report' : 'reports'
                }`}
                photoTone={report.photoTone}
                photoUri={report.thumbnail}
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
