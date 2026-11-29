import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from './icon';
import { fonts, type } from '../../constants/design';
import { useTheme } from '../../data/theme-store';

type ScreenHeaderProps = {
  title: string;
  right?: ReactNode;
  onBack?: () => void;
};

export function ScreenHeader({ title, right, onBack }: ScreenHeaderProps) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const handleBack =
    onBack ?? (() => (router.canGoBack() ? router.back() : router.replace('/map')));

  return (
    <View
      style={[
        styles.header,
        {
          paddingTop: insets.top + 16,
          backgroundColor: colors.surface,
          borderBottomColor: colors.borderStrong,
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Go back"
        hitSlop={12}
        onPress={handleBack}
        style={styles.back}
      >
        <Icon name="chevron-left" size={26} color={colors.text} />
      </Pressable>
      <Text style={[styles.title, { color: colors.text }]} numberOfLines={1} accessibilityRole="header">
        {title}
      </Text>
      {right ? <View>{right}</View> : null}
    </View>
  );
}

export function HeaderNote({ children }: { children: string }) {
  const { colors } = useTheme();
  return <Text style={[styles.note, { color: colors.textMuted }]}>{children}</Text>;
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 20,
    paddingBottom: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  back: { width: 28, alignItems: 'flex-start' },
  title: { ...type.heading, fontSize: 22, flex: 1 },
  note: { fontFamily: fonts.regular, fontSize: 14 },
});
