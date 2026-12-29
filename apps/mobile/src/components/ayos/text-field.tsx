import { useId, type Ref } from 'react';
import {
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputInstance,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';

import { fonts, radius, type } from '../../constants/design';
import { useTheme } from '../../data/theme-store';

type TextFieldProps = TextInputProps & {
  ref?: Ref<TextInputInstance>;
  label: string;
  error?: string;
  containerStyle?: StyleProp<ViewStyle>;
};

/** Labelled text input with an inline error message, styled to the Ayos design. */
export function TextField({ label, error, containerStyle, style, ...inputProps }: TextFieldProps) {
  const id = useId();
  const labelId = `${id}-label`;
  const { colors } = useTheme();

  return (
    <View style={containerStyle}>
      <Text style={[styles.label, { color: colors.text }]} nativeID={labelId}>
        {label}
      </Text>
      <TextInput
        accessibilityLabelledBy={labelId}
        accessibilityLabel={label}
        accessibilityHint={error}
        placeholderTextColor={colors.placeholder}
        style={[
          styles.input,
          {
            backgroundColor: colors.surface,
            borderColor: error ? colors.danger : colors.borderStrong,
            color: colors.text,
          },
          style,
        ]}
        {...inputProps}
      />
      {error ? (
        <Text style={[styles.error, { color: colors.danger }]} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  label: { ...type.label, fontSize: 15, marginBottom: 8 },
  input: {
    height: 50,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: 15,
    fontFamily: fonts.regular,
    fontSize: 16,
  },
  error: { ...type.meta, marginTop: 6 },
});
