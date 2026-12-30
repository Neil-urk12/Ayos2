import { Link, Redirect } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '../components/ayos/button';
import { FormMessage } from '../components/ayos/form-message';
import { PhotoThumb } from '../components/ayos/photo-thumb';
import { ScreenHeader } from '../components/ayos/screen-header';
import { StatusBadge } from '../components/ayos/status-badge';
import { fonts, radius, type } from '../constants/design';
import {
  formatAgo,
  formatDistance,
  isStarted,
  noteFor,
  othersCount,
  statusLabels,
} from '../data/reports';
import { useAuth } from '../data/auth-store';
import { feed, useAction, useFeed } from '../data/reports-store';
import { useTheme } from '../data/theme-store';
import { showSent } from '../lib/show-sent';

export default function DuplicateCheckScreen() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const draft = useFeed((state) => state.draft);
  const similar = useFeed((state) => state.similar);
  const { isGuest } = useAuth();
  const { busy, error, run } = useAction('Couldn’t send your report');
  // Only at first: sending the draft empties it just before this screen closes.
  const [nothingToSend] = useState(() => similar.length === 0 || !isStarted(draft));

  // Opened without a draft. create-report shows guests why they can't report.
  if (nothingToSend || isGuest) {
    return <Redirect href="/create-report" />;
  }

  const [match, ...others] = similar;
  const join = (id: string) => run(async () => showSent(await feed.join(id)));
  // `differentFrom` is a hint for LGU staff: the user saw this match and said it's different.
  const submitAsNew = (differentFrom?: string) =>
    run(async () => showSent(await feed.send(differentFrom)));

  const chip = [styles.chip, { backgroundColor: colors.chip, color: colors.textSecondary }];
  const failed = error ? (
    <FormMessage tone="error" text={`${error} What you filled in is still here.`} />
  ) : null;

  // The match couldn't be joined any more, and nothing else looks like it.
  if (!match) {
    return (
      <View style={[styles.screen, { backgroundColor: colors.background }]}>
        <ScreenHeader title="Already reported?" />
        <View style={styles.gone}>
          {failed}
          <Text style={[styles.intro, { color: colors.textSecondary }]}>
            No other open report looks like yours.
          </Text>
          <Button
            label={busy ? 'Sending…' : 'Submit as new'}
            onPress={() => submitAsNew()}
            disabled={busy}
          />
        </View>
      </View>
    );
  }

  // People besides you who already reported it.
  const people = othersCount(match.report);
  // Matches are sorted open first, so this means every match is fixed. Joining a fixed report
  // hides yours from the staff queue, so a problem that came back is filed as a new report.
  const fixed = match.report.status === 'resolved';
  const note = noteFor(match.report);

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <ScreenHeader title="Already reported?" />

      <ScrollView contentContainerStyle={styles.content}>
        <Text style={[styles.intro, { color: colors.textSecondary }]}>
          {fixed
            ? 'We found a report like yours close by, but the LGU marked it fixed. If the problem is back, report it again so they see it.'
            : 'We found a report that looks like yours, close by. If it’s the same problem, add yours to it. Your photo still goes to the LGU.'}
        </Text>

        <View
          style={[
            styles.matchCard,
            { backgroundColor: colors.surface, borderColor: colors.primary },
          ]}
        >
          <View style={[styles.compare, { backgroundColor: colors.surface }]}>
            <View style={styles.compareHalf}>
              <PhotoThumb uri={draft.photos[0]?.uri} showIcon={false} style={styles.comparePhoto} />
              <Text style={[styles.photoTag, { backgroundColor: colors.photoBadge }]}>Yours</Text>
            </View>
            <View style={styles.compareHalf}>
              <PhotoThumb
                uri={match.report.thumbnailUrl}
                showIcon={false}
                style={styles.comparePhoto}
              />
              <Text style={[styles.photoTag, { backgroundColor: colors.photoBadge }]}>
                Existing
              </Text>
            </View>
          </View>

          <View style={styles.matchBody}>
            <Text style={[styles.matchTitle, { color: colors.text }]}>{match.report.title}</Text>
            <View style={styles.chips}>
              <Text style={chip}>{formatDistance(match.distance)} away</Text>
              <Text style={chip}>Reported {formatAgo(new Date(match.report.createdAt))}</Text>
              <Text style={chip}>
                {people === 0
                  ? 'You reported it'
                  : `${people} ${people === 1 ? 'person' : 'people'} reported`}
              </Text>
            </View>
            <View style={styles.statusRow}>
              <StatusBadge status={match.report.status} />
              {note ? (
                <Text style={[styles.statusNote, { color: colors.textSecondary }]}>
                  {note.text}
                </Text>
              ) : null}
            </View>
          </View>
        </View>

        {others.map(({ report, distance }) => (
          <View
            key={report.id}
            style={[
              styles.otherCard,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <PhotoThumb uri={report.thumbnailUrl} showIcon={false} size={52} />
            <View style={styles.otherBody}>
              <Text style={[styles.otherTitle, { color: colors.text }]}>{report.title}</Text>
              <Text style={[styles.otherMeta, { color: colors.textMuted }]}>
                {formatDistance(distance)} away · {formatAgo(new Date(report.createdAt))} ·{' '}
                {statusLabels[report.status]}
              </Text>
            </View>
            <Link
              href={{ pathname: '/report/[id]', params: { id: report.id } }}
              style={[styles.view, { color: colors.primary }]}
            >
              View
            </Link>
          </View>
        ))}
      </ScrollView>

      <View
        style={[
          styles.footer,
          {
            paddingBottom: Math.max(insets.bottom, 16),
            backgroundColor: colors.surface,
            borderTopColor: colors.borderStrong,
          },
        ]}
      >
        {failed}
        {fixed ? (
          <Button
            label={busy ? 'Sending…' : 'It’s back, report it again'}
            onPress={() => submitAsNew()}
            disabled={busy}
          />
        ) : (
          <Button
            label={busy ? 'Sending…' : 'Looks the same, add my report'}
            onPress={() => join(match.report.id)}
            disabled={busy}
          />
        )}
        <Button
          label="Different, submit as new"
          variant="secondary"
          onPress={() => submitAsNew(match.report.id)}
          disabled={busy}
        />
        <Text style={[styles.footerNote, { color: colors.textSecondary }]}>
          Not sure? Pick Different. LGU staff check every match.
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { padding: 16, gap: 16 },
  gone: { paddingHorizontal: 16, paddingBottom: 16, gap: 16 },
  intro: {
    ...type.body,
    fontSize: 16.5,
    lineHeight: 24,
  },
  matchCard: {
    borderRadius: radius.lg,
    borderWidth: 2,
    overflow: 'hidden',
  },
  compare: { flexDirection: 'row', gap: 2 },
  compareHalf: { flex: 1 },
  comparePhoto: { width: '100%', height: 128, borderRadius: 0 },
  photoTag: {
    position: 'absolute',
    top: 8,
    left: 8,
    overflow: 'hidden',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
    color: '#FFFFFF',
    fontFamily: fonts.semibold,
    fontSize: 13,
  },
  matchBody: { padding: 14, gap: 12 },
  matchTitle: {
    fontFamily: fonts.semibold,
    fontSize: 18,
    lineHeight: 23,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    overflow: 'hidden',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    fontFamily: fonts.medium,
    fontSize: 14,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  statusNote: { ...type.meta, fontSize: 14.5 },
  otherCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: radius.lg,
    borderWidth: 1,
  },
  otherBody: { flex: 1, gap: 2 },
  otherTitle: { fontFamily: fonts.semibold, fontSize: 16 },
  otherMeta: { ...type.meta, fontSize: 14 },
  view: {
    fontFamily: fonts.semibold,
    fontSize: 15,
    textDecorationLine: 'underline',
  },
  footer: {
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerNote: {
    ...type.small,
    fontSize: 13.5,
    textAlign: 'center',
  },
});
