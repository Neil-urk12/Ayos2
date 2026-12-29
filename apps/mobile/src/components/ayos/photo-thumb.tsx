import { Image } from 'expo-image';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { Icon } from './icon';
import { radius } from '../../constants/design';
import { useTheme } from '../../data/theme-store';

type PhotoThumbProps = {
  /** The photo to show. Without one, a tinted placeholder is drawn instead. */
  uri?: string | null;
  size?: number;
  showIcon?: boolean;
  style?: StyleProp<ViewStyle>;
};

/** A report photo, or a placeholder while the report has none. */
export function PhotoThumb({ uri, size = 52, showIcon = true, style }: PhotoThumbProps) {
  const { colors } = useTheme();
  return (
    <View
      style={[styles.thumb, { width: size, height: size, backgroundColor: colors.photo }, style]}
      accessibilityLabel="Report photo"
    >
      {uri ? (
        <Image
          source={{ uri }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          transition={150}
        />
      ) : (
        showIcon && <Icon name="image" size={Math.round(size * 0.36)} color={colors.photoIcon} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  thumb: {
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
});
