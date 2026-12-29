import { useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '../../components/ayos/button';
import { Icon } from '../../components/ayos/icon';
import { fonts, radius, type } from '../../constants/design';
import type { ColorMode } from '../../constants/theme';
import { useAuth } from '../../data/auth-store';
import { useTheme } from '../../data/theme-store';

export default function ProfileScreen() {
  const { user, profile, profileLoaded, isGuest, signOut } = useAuth();
  const { colors, colorMode, setColorMode } = useTheme();
  const [signingOut, setSigningOut] = useState(false);

  // The route guard in _layout.tsx returns the user to sign in once this resolves.
  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await signOut();
    } catch {
      setSigningOut(false);
    }
  };

  const name = profile?.fullName ?? user?.displayName ?? '';
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('');

  const rows = [
    { label: 'Email', value: profile?.email ?? user?.email ?? '' },
    { label: 'LGU / City / Municipality', value: profile?.lgu ?? '' },
    {
      label: 'Member since',
      value: profile?.createdAt
        ? profile.createdAt.toDate().toLocaleDateString('en-PH', { dateStyle: 'medium' })
        : '',
    },
  ];

  const modeOptions: { mode: ColorMode; label: string; icon: 'sun' | 'moon' | 'smartphone' }[] = [
    { mode: 'light', label: 'Light', icon: 'sun' },
    { mode: 'dark', label: 'Dark', icon: 'moon' },
    { mode: 'system', label: 'System', icon: 'smartphone' },
  ];

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: colors.background }]} edges={['top']}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={[styles.title, { color: colors.text }]} accessibilityRole="header">
          Profile
        </Text>

        {isGuest ? (
          <View style={styles.identity}>
            <View style={[styles.avatar, { backgroundColor: colors.primarySoft }]}>
              <Icon name="user" size={26} color={colors.primary} />
            </View>
            <View style={styles.identityText}>
              <Text style={[styles.name, { color: colors.text }]}>Guest</Text>
              <Text style={[type.meta, { color: colors.textMuted }]}>
                You're browsing as a guest. To create an account, sign out first.
              </Text>
            </View>
          </View>
        ) : profile ? (
          <>
            <View style={styles.identity}>
              <View style={[styles.avatar, { backgroundColor: colors.primarySoft }]}>
                {initials ? (
                  <Text style={[styles.initials, { color: colors.primary }]}>{initials}</Text>
                ) : (
                  <Icon name="user" size={26} color={colors.primary} />
                )}
              </View>
              <View style={styles.identityText}>
                <Text style={[styles.name, { color: colors.text }]}>{name}</Text>
                <Text style={[type.meta, { color: colors.textMuted }]}>Resident</Text>
              </View>
            </View>

            <View
              style={[
                styles.card,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                },
              ]}
            >
              {rows.map((row, index) => (
                <View
                  key={row.label}
                  style={[
                    styles.row,
                    index > 0 && { borderTopWidth: 1, borderTopColor: colors.divider },
                  ]}
                >
                  <Text style={[type.meta, { color: colors.textMuted }]}>{row.label}</Text>
                  <Text style={[type.bodyStrong, { color: colors.text }]}>{row.value || '—'}</Text>
                </View>
              ))}
            </View>
          </>
        ) : !profileLoaded ? (
          <View style={styles.loading}>
            <ActivityIndicator color={colors.primary} />
            <Text style={[type.meta, { color: colors.textMuted }]}>Loading your profile…</Text>
          </View>
        ) : (
          // No users/{uid} doc, or the read failed (e.g. rules not deployed).
          <View style={styles.loading}>
            <Icon name="user" size={26} color={colors.primary} />
            <Text style={[type.meta, { color: colors.textMuted }]} accessibilityRole="alert">
              We couldn't load your profile. Sign out and sign in again. If it keeps happening,
              contact support.
            </Text>
          </View>
        )}

        {/* ── Appearance ───────────────────────────────────────── */}
        <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>Appearance</Text>
        <View
          style={[
            styles.card,
            styles.modeCard,
            { backgroundColor: colors.surface, borderColor: colors.border },
          ]}
        >
          {modeOptions.map(({ mode, label, icon }, index) => {
            const selected = colorMode === mode;
            return (
              <Pressable
                key={mode}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                accessibilityLabel={`${label} theme`}
                onPress={() => setColorMode(mode)}
                style={({ pressed }) => [
                  styles.modeRow,
                  index > 0 && { borderTopWidth: 1, borderTopColor: colors.divider },
                  pressed && { backgroundColor: colors.background },
                ]}
              >
                <View
                  style={[
                    styles.modeIconWrap,
                    { backgroundColor: selected ? colors.primarySoft : colors.background },
                  ]}
                >
                  <Icon
                    name={icon}
                    size={18}
                    color={selected ? colors.primary : colors.textMuted}
                  />
                </View>
                <Text
                  style={[
                    styles.modeLabel,
                    {
                      color: selected ? colors.primary : colors.text,
                      fontFamily: selected ? fonts.semibold : fonts.regular,
                    },
                  ]}
                >
                  {label}
                </Text>
                {selected && (
                  <Icon name="check" size={18} color={colors.primary} />
                )}
              </Pressable>
            );
          })}
        </View>

        <Button
          label={signingOut ? 'Signing out…' : 'Sign out'}
          variant="secondary"
          size="md"
          onPress={handleSignOut}
          disabled={signingOut}
          style={styles.signOut}
        />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  content: { paddingHorizontal: 20, paddingTop: 28, paddingBottom: 32 },
  title: { ...type.title, fontSize: 30, marginBottom: 24 },
  identity: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 20 },
  avatar: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  initials: { ...type.heading },
  identityText: { flex: 1, gap: 2 },
  name: { ...type.heading },
  card: {
    borderRadius: radius.lg,
    borderWidth: 1,
    paddingHorizontal: 16,
  },
  row: { paddingVertical: 14, gap: 4 },
  loading: { alignItems: 'center', gap: 10, paddingVertical: 40 },
  sectionLabel: {
    ...type.label,
    fontSize: 13,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    marginTop: 28,
    marginBottom: 10,
  },
  modeCard: { paddingHorizontal: 0 },
  modeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: radius.lg,
  },
  modeIconWrap: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeLabel: { flex: 1, fontSize: 15 },
  signOut: { marginTop: 24 },
});
