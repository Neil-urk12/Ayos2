import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { PhotoThumb } from './photo-thumb';
import { fonts, type } from '../../constants/design';
import { useTheme } from '../../data/theme-store';

type ReportRowProps = {
  title: string;
  meta: string;
  photoTone: string;
  photoUri?: string;
  trailing?: ReactNode;
  /** Rendered under the meta line. */
  footer?: ReactNode;
  thumbSize?: number;
  showPhotoIcon?: boolean;
  onPress?: () => void;
};

/** Thumbnail, title and meta line. Used in the map sheet and in My reports. */
export function ReportRow({
  title,
  meta,
  photoTone,
  photoUri,
  trailing,
  footer,
  thumbSize = 52,
  showPhotoIcon = true,
  onPress,
}: ReportRowProps) {
  const { colors } = useTheme();

  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <PhotoThumb uri={photoUri} tone={photoTone} size={thumbSize} showIcon={showPhotoIcon} />
      <View style={styles.body}>
        <Text style={[styles.title, { color: colors.text }]} numberOfLines={2}>
          {title}
        </Text>
        <Text style={[styles.meta, { color: colors.textMuted }]} numberOfLines={2}>
          {meta}
        </Text>
        {footer}
      </View>
      {trailing}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  pressed: { opacity: 0.7 },
  body: { flex: 1, gap: 2 },
  title: { fontFamily: fonts.semibold, fontSize: 16, lineHeight: 21 },
  meta: { ...type.meta, fontSize: 14 },
});