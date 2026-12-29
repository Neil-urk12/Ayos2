import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '../../components/ayos/button';
import { Icon } from '../../components/ayos/icon';
import { NoReports } from '../../components/ayos/no-reports';
import { FormMessage } from '../../components/ayos/form-message';
import { ReportRow } from '../../components/ayos/report-row';
import { StatusBadge } from '../../components/ayos/status-badge';
import { fonts, radius, type } from '../../constants/design';
import { formatDay, othersCount, type Report } from '../../data/reports';
import { feed, useAction, useFeed } from '../../data/reports-store';
import { useTheme } from '../../data/theme-store';

type Tab = 'open' | 'resolved';

const dayOf = (time: string) => formatDay(new Date(time));

function metaFor(report: Report) {
  const others = othersCount(report);
  const parts = [
    report.street,
    report.resolvedAt ? `fixed ${dayOf(report.resolvedAt)}` : dayOf(report.createdAt),
  ];
  if (others > 0) parts.push(`+${others} ${others === 1 ? 'other' : 'others'}`);
  return parts.join(' · ');
}

export default function MyReportsScreen() {
  const lists = useFeed((state) => state.lists);
  const { busy, error, run } = useAction();
  const { colors } = useTheme();
  const [tab, setTab] = useState<Tab>('open');

  const mine = lists?.mine ?? [];
  const open = mine.filter((r) => r.status !== 'resolved' && r.status !== 'removed');
  // Removed reports are closed too; they keep their Removed badge.
  const resolved = mine.filter((r) => r.status === 'resolved' || r.status === 'removed');
  const toConfirm = resolved.filter((r) => r.status === 'resolved' && r.awaitingConfirmation);
  const listed = tab === 'open' ? open : resolved;

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: colors.background }]} edges={['top']}>
      <Text style={[styles.title, { color: colors.text }]} accessibilityRole="header">
        My reports
      </Text>

      <View
        style={[styles.tabs, { borderBottomColor: colors.borderStrong }]}
        accessibilityRole="tablist"
      >
        {(
          [
            ['open', lists ? `Open (${open.length})` : 'Open'],
            ['resolved', lists ? `Closed (${resolved.length})` : 'Closed'],
          ] as const
        ).map(([key, label]) => {
          const active = tab === key;
          return (
            <Pressable
              key={key}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => setTab(key)}
              style={styles.tab}
            >
              <Text
                style={[
                  styles.tabText,
                  { color: active ? colors.text : colors.textSecondary },
                  active && styles.tabTextActive,
                ]}
              >
                {label}
              </Text>
              <View
                style={[
                  styles.tabLine,
                  { backgroundColor: active ? colors.primary : 'transparent' },
                ]}
              />
            </Pressable>
          );
        })}
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {error ? <FormMessage tone="error" text={error} /> : null}
        {tab === 'open' &&
          toConfirm.map((report) => (
            <View
              key={report.id}
              style={[styles.card, styles.confirm, { backgroundColor: colors.surface, borderColor: colors.border }]}
            >
              <View style={styles.confirmHeader}>
                <Icon name="check-circle" size={22} color={colors.success} />
                <Text style={[styles.confirmTitle, { color: colors.text }]}>
                  LGU marked this fixed. Is it?
                </Text>
              </View>
              <Text style={[styles.confirmMeta, { color: colors.textSecondary }]}>
                {report.title} · {report.street} · fixed {dayOf(report.resolvedAt ?? report.createdAt)}
              </Text>
              <View style={styles.confirmActions}>
                <Button
                  label="Yes, fixed"
                  variant="success"
                  size="md"
                  onPress={() => run(() => feed.answerFix(report.id, true))}
                  disabled={busy}
                  style={styles.confirmButton}
                />
                <Button
                  label="Still broken"
                  variant="secondary"
                  size="md"
                  onPress={() => run(() => feed.answerFix(report.id, false))}
                  disabled={busy}
                  style={styles.confirmButton}
                />
              </View>
            </View>
          ))}

        {listed.length === 0 ? (
          <NoReports
            text={
              tab === 'open'
                ? 'No open reports. Tap + to report a problem.'
                : 'Nothing resolved or removed yet.'
            }
            style={styles.empty}
          />
        ) : (
          listed.map((report) => (
            <View
              key={report.id}
              style={[styles.card, styles.rowCard, { backgroundColor: colors.surface, borderColor: colors.border }]}
            >
              <ReportRow
                title={report.title}
                meta={metaFor(report)}
                photoUri={report.thumbnailUrl}
                thumbSize={56}
                showPhotoIcon={false}
                footer={
                  <View style={styles.badge}>
                    <StatusBadge status={report.status} />
                  </View>
                }
                trailing={<Icon name="chevron-right" size={20} color={colors.textMuted} />}
                onPress={() => router.push({ pathname: '/report/[id]', params: { id: report.id } })}
              />
            </View>
          ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  title: { ...type.title, fontSize: 32, lineHeight: 38, paddingHorizontal: 16, paddingTop: 28 },
  tabs: {
    flexDirection: 'row',
    gap: 22,
    paddingHorizontal: 16,
    marginTop: 18,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tab: { paddingTop: 4 },
  tabText: {
    fontFamily: fonts.medium,
    fontSize: 17,
    marginBottom: 12,
  },
  tabTextActive: { fontFamily: fonts.semibold },
  tabLine: { height: 3, borderRadius: 1.5 },
  content: { padding: 16, gap: 12 },
  card: {
    borderRadius: radius.lg,
    borderWidth: 1,
  },
  confirm: { padding: 14, gap: 10 },
  confirmHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  confirmTitle: { flex: 1, fontFamily: fonts.semibold, fontSize: 16.5 },
  confirmMeta: { ...type.meta, fontSize: 14.5 },
  confirmActions: { flexDirection: 'row', gap: 8, marginTop: 4 },
  confirmButton: { flex: 1 },
  rowCard: { padding: 12 },
  badge: { marginTop: 4 },
  empty: { textAlign: 'center', paddingVertical: 40 },
});
