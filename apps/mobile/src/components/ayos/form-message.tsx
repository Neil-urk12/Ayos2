import { StyleSheet, Text, View } from 'react-native';

import { Icon } from './icon';
import { radius, type } from '../../constants/design';
import { useTheme } from '../../data/theme-store';

type FormMessageProps = { tone: 'error' | 'success'; text: string };

/** A banner above a form's submit button for errors or confirmations from the server. */
export function FormMessage({ tone, text }: FormMessageProps) {
  const { colors } = useTheme();
  const error = tone === 'error';
  const color = error ? colors.danger : colors.success;
  const box = error
    ? { backgroundColor: colors.dangerSoft, borderColor: colors.dangerBorder }
    : { backgroundColor: colors.successSoft, borderColor: colors.successBorder };
  return (
    <View
      style={[styles.box, box]}
      accessibilityRole={error ? 'alert' : 'summary'}
      accessibilityLiveRegion="polite"
    >
      <Icon name={error ? 'alert' : 'check-circle'} size={18} color={color} />
      <Text style={[styles.text, { color }]}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    marginTop: 16,
    padding: 12,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  text: { ...type.body, flex: 1, fontSize: 14.5, lineHeight: 20 },
});
