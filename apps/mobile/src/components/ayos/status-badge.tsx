import { StyleSheet, Text, View } from 'react-native';

import { fonts, radius } from '../../constants/design';
import { statusLabels, type ReportStatus } from '../../data/reports';
import { useTheme } from '../../data/theme-store';

type Tones = Record<ReportStatus, { bg: string; fg: string }>;

const lightTones: Tones = {
  received: { bg: '#EEF0F3', fg: '#374151' },
  verified: { bg: '#E3ECFF', fg: '#1E40AF' },
  in_progress: { bg: '#FEF3C7', fg: '#92400E' },
  resolved: { bg: '#DCFCE7', fg: '#166534' },
  removed: { bg: '#FEE2E2', fg: '#991B1B' },
};

const darkTones: Tones = {
  received: { bg: '#2A2F3D', fg: '#D1D5DB' },
  verified: { bg: '#1A2850', fg: '#A9C3FF' },
  in_progress: { bg: '#3A2A0A', fg: '#FCD34D' },
  resolved: { bg: '#0C3321', fg: '#6EE7B7' },
  removed: { bg: '#451A1A', fg: '#FCA5A5' },
};

export function StatusBadge({ status }: { status: ReportStatus }) {
  const { isDark } = useTheme();
  const tone = (isDark ? darkTones : lightTones)[status];
  return (
    <View style={[styles.badge, { backgroundColor: tone.bg }]}>
      <Text style={[styles.text, { color: tone.fg }]}>{statusLabels[status]}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignSelf: 'flex-start',
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  text: { fontFamily: fonts.semibold, fontSize: 13 },
});
