import { StyleSheet, Text, View } from 'react-native';

import { Button } from './button';
import { Icon } from './icon';
import { fonts, radius, type } from '../../constants/design';
import { formatDay, type Report } from '../../data/reports';
import { useTheme } from '../../data/theme-store';

type FixQuestionProps = {
  report: Report;
  onAnswer: (fixed: boolean) => void;
  disabled: boolean;
};

/** "LGU marked this fixed. Is it?" Show it only if questionFor() says so. */
export function FixQuestion({ report, onAnswer, disabled }: FixQuestionProps) {
  const { colors } = useTheme();
  return (
    <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <View style={styles.header}>
        <Icon name="check-circle" size={22} color={colors.success} />
        <Text style={[styles.title, { color: colors.text }]}>LGU marked this fixed. Is it?</Text>
      </View>
      <Text style={[styles.meta, { color: colors.textSecondary }]}>
        {report.title} · {report.street} · fixed{' '}
        {formatDay(new Date(report.resolvedAt ?? report.createdAt))}
      </Text>
      <View style={styles.actions}>
        <Button
          label="Yes, fixed"
          variant="success"
          size="md"
          onPress={() => onAnswer(true)}
          disabled={disabled}
          style={styles.button}
        />
        <Button
          label="Still broken"
          variant="secondary"
          size="md"
          onPress={() => onAnswer(false)}
          disabled={disabled}
          style={styles.button}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.lg, borderWidth: 1, padding: 14, gap: 10 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { flex: 1, fontFamily: fonts.semibold, fontSize: 16.5 },
  meta: { ...type.meta, fontSize: 14.5 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 4 },
  button: { flex: 1 },
});
