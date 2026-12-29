import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Icon, isIconName, type IconName } from '../../components/ayos/icon';
import { fonts, radius, type } from '../../constants/design';
import defaultTipsJson from '../../data/default-tips.json';
import { useTheme } from '../../data/theme-store';
import { api } from '../../lib/api';

type UserType = 'motorists' | 'cyclists' | 'pedestrians';

/** GET /api/tips. `audience` is a tab here, or 'all' for every tab. */
type TipDoc = {
  id: string;
  audience: string;
  order: number;
  icon: string;
  category: string;
  title: string;
  body: string;
};

type SafetyTip = {
  id: string;
  icon: IconName;
  category: string;
  title: string;
  description: string;
};

/** Bundled copy of the tips; shown until the API answers, or if it has none or is unreachable. */
const defaultTips = defaultTipsJson as TipDoc[];

function toTip(doc: TipDoc): SafetyTip {
  return {
    id: doc.id,
    icon: isIconName(doc.icon) ? doc.icon : 'shield',
    category: doc.category,
    title: doc.title,
    description: doc.body,
  };
}

function groupTips(docs: TipDoc[]): Record<UserType, SafetyTip[]> {
  const sorted = [...docs].sort((a, b) => a.order - b.order);
  const forTab = (tab: UserType) =>
    sorted.filter((t) => t.audience === tab || t.audience === 'all').map(toTip);
  return {
    motorists: forTab('motorists'),
    cyclists: forTab('cyclists'),
    pedestrians: forTab('pedestrians'),
  };
}

/**
 * Tips from the API, falling back to the bundled copy. Loaded again whenever the tab is opened, as
 * LGU admins can change them; if that fails, the ones that were showing stay.
 */
function useTipsByGroup() {
  const [docs, setDocs] = useState<TipDoc[]>([]);
  useFocusEffect(
    useCallback(() => {
      api<{ tips: TipDoc[] }>('/api/tips').then(
        ({ tips }) => setDocs(tips),
        (error) => console.warn('[tips] Could not load tips:', error.message),
      );
    }, []),
  );
  return groupTips(docs.length > 0 ? docs : defaultTips);
}

const groups = [
  ['motorists', 'Motorists'],
  ['cyclists', 'Cyclists'],
  ['pedestrians', 'Pedestrians'],
] as const satisfies readonly (readonly [UserType, string])[];

export default function SafetyTipsScreen() {
  const [tab, setTab] = useState<UserType>('motorists');
  const { colors } = useTheme();
  const tipsByGroup = useTipsByGroup();
  const listed = tipsByGroup[tab];

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: colors.background }]} edges={['top']}>
      <Text style={[styles.title, { color: colors.text }]} accessibilityRole="header">
        Safety tips
      </Text>

      <View
        style={[styles.tabs, { borderBottomColor: colors.borderStrong }]}
        accessibilityRole="tablist"
      >
        {groups.map(([key, label]) => {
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

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View
          style={[
            styles.card,
            styles.banner,
            { backgroundColor: colors.surface, borderColor: colors.border },
          ]}
        >
          <View style={styles.bannerHeader}>
            <Icon name="shield" size={22} color={colors.primary} />
            <Text style={[styles.bannerTitle, { color: colors.text }]}>
              Stay safe around reported hazards
            </Text>
          </View>
          <Text style={[styles.bannerMeta, { color: colors.textSecondary }]}>
            Practical reminders while your LGU works on open road, drainage, and lighting fixes.
          </Text>
        </View>

        {listed.map((tip) => (
          <View
            key={tip.id}
            style={[
              styles.card,
              styles.tipCard,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <View style={styles.tipHeader}>
              <View
                style={[
                  styles.iconBox,
                  { backgroundColor: colors.background, borderColor: colors.border },
                ]}
              >
                <Icon name={tip.icon} size={20} color={colors.primary} />
              </View>
              <View style={styles.tipTitleGroup}>
                <Text style={[styles.tipCategory, { color: colors.primary }]}>{tip.category}</Text>
                <Text style={[styles.tipTitle, { color: colors.text }]}>{tip.title}</Text>
              </View>
            </View>
            <Text style={[styles.tipBody, { color: colors.textSecondary }]}>{tip.description}</Text>
          </View>
        ))}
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
  banner: { padding: 14, gap: 6 },
  bannerHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  bannerTitle: { flex: 1, fontFamily: fonts.semibold, fontSize: 16.5 },
  bannerMeta: { ...type.meta, fontSize: 14.5 },
  tipCard: { padding: 14, gap: 10 },
  tipHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  iconBox: {
    width: 42,
    height: 42,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tipTitleGroup: { flex: 1, gap: 2 },
  tipCategory: {
    fontFamily: fonts.semibold,
    fontSize: 12.5,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  tipTitle: { fontFamily: fonts.semibold, fontSize: 16, lineHeight: 21 },
  tipBody: { ...type.body, fontSize: 14.5, lineHeight: 21 },
});
