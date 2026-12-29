import { StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';

import { Button } from './button';
import { type } from '../../constants/design';
import { feed, useFeed } from '../../data/reports-store';
import { useTheme } from '../../data/theme-store';

type NoReportsProps = {
  /** What to say if there really are none. */
  text: string;
  style?: StyleProp<TextStyle>;
};

/** In place of an empty list: whether it's empty, still loading, or couldn't be loaded. */
export function NoReports({ text, style }: NoReportsProps) {
  const { colors } = useTheme();
  const loaded = useFeed((state) => state.lists !== null);
  const error = useFeed((state) => state.error);

  const say = (message: string) => (
    <Text style={[styles.text, { color: colors.textSecondary }, style]}>{message}</Text>
  );
  if (loaded) return say(text);
  if (!error) return say('Loading reports…');
  return (
    <View style={styles.failed} accessibilityRole="alert">
      {say(`Couldn’t load reports. ${error.message}`)}
      <Button label="Try again" variant="secondary" size="md" onPress={feed.refresh} />
    </View>
  );
}

const styles = StyleSheet.create({
  text: { ...type.body },
  failed: { paddingBottom: 12 },
});
