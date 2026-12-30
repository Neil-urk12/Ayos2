import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '../../components/ayos/button';
import { FixQuestion } from '../../components/ayos/fix-question';
import { FormMessage } from '../../components/ayos/form-message';
import { Icon } from '../../components/ayos/icon';
import { PhotoThumb } from '../../components/ayos/photo-thumb';
import { ScreenHeader } from '../../components/ayos/screen-header';
import { fonts, radius, type } from '../../constants/design';
import { useAuth } from '../../data/auth-store';
import {
  categoryLabels,
  fixAnswer,
  formatDay,
  formatDayTime,
  noteFor,
  othersCount,
  questionFor,
  statusLabels,
  type Confirmation,
  type Report,
  type ReportDetail,
} from '../../data/reports';
import { feed, useAction, useFeed, useReport } from '../../data/reports-store';
import { useTheme } from '../../data/theme-store';

type StepState = 'done' | 'current' | 'pending';
type Step = { title: string; detail: string; state: StepState };

const statusOrder = ['received', 'verified', 'in_progress', 'resolved'] as const;

function buildSteps(report: Report): Step[] {
  const received = formatDayTime(new Date(report.createdAt));
  if (report.status === 'removed') {
    return [
      { title: 'Received', detail: received, state: 'done' },
      {
        title: 'Removed',
        detail: report.statusNote
          ? `LGU staff removed this report · ${report.statusNote}`
          : 'LGU staff removed this report. It no longer shows on the map.',
        state: 'done',
      },
    ];
  }
  const reached = statusOrder.indexOf(report.status);
  const stateFor = (index: number): StepState => {
    if (index < reached) return 'done';
    if (index > reached) return 'pending';
    return report.status === 'in_progress' ? 'current' : 'done';
  };
  const grouped = report.reportCount > 1;
  const assignee = report.assignedTo ?? 'the city';

  return [
    { title: 'Received', detail: received, state: 'done' },
    {
      title: grouped ? 'Verified and grouped' : 'Verified',
      detail: report.verifiedAt
        ? `${grouped ? 'LGU staff confirmed it matches an existing issue' : 'LGU staff confirmed the report'} · ${formatDayTime(new Date(report.verifiedAt))}`
        : 'LGU staff will check your report',
      state: stateFor(1),
    },
    {
      title: 'In progress',
      detail: report.assignedTo
        ? `Assigned to ${assignee} · repair scheduled`
        : 'We will tell you who is assigned',
      state: stateFor(2),
    },
    {
      title: 'Resolved',
      detail: report.resolvedAt
        ? `Marked fixed ${formatDay(new Date(report.resolvedAt))}${report.awaitingConfirmation ? '' : ' · confirmed by someone who reported it. If it comes back, report it again.'}`
        : "We'll ask you to confirm it's fixed",
      state: stateFor(3),
    },
  ];
}

export default function ReportScreen() {
  const { id, sent } = useLocalSearchParams<{ id: string; sent?: string }>();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { report: detail, error } = useReport(id);
  const lists = useFeed((state) => state.lists);
  const gone = error?.status === 404;
  // What the lists know about it shows until the rest has loaded.
  const report =
    detail ??
    (gone ? undefined : [...(lists?.mine ?? []), ...(lists?.open ?? [])].find((r) => r.id === id));

  if (!report) {
    return (
      <View style={[styles.screen, { backgroundColor: colors.background }]}>
        <ScreenHeader title={gone ? 'Report not found' : `Report ${id}`} />
        <View style={styles.missing}>
          <Text
            style={[type.body, { color: colors.text }]}
            accessibilityRole={error ? 'alert' : undefined}
          >
            {gone
              ? `We couldn’t find report ${id}.`
              : error
                ? `Couldn’t load this report. ${error.message}`
                : 'Loading the report…'}
          </Text>
          {error && !gone ? (
            <Button label="Try again" variant="secondary" size="md" onPress={feed.refresh} />
          ) : null}
        </View>
      </View>
    );
  }

  const card = [styles.card, { backgroundColor: colors.surface, borderColor: colors.border }];
  const meta = [styles.summaryMeta, { color: colors.textSecondary }];
  const note = noteFor(report);
  const others = othersCount(report);
  const reporters = report.mine
    ? others > 0
      ? `You + ${others} ${others === 1 ? 'other' : 'others'} reported this`
      : 'You reported this'
    : `${report.reportCount} ${report.reportCount === 1 ? 'person' : 'people'} reported this`;

  const share = () =>
    Share.share({
      message: `${report.title} on ${report.street}, ${report.area} is now "${statusLabels[report.status]}" on AYOS (${report.id}).`,
    });

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <ScreenHeader title={`Report ${report.id}`} />

      <ScrollView contentContainerStyle={styles.content}>
        <SentBanner reportId={report.id} sent={sent} />

        <View style={[card, styles.summary]}>
          <PhotoThumb uri={report.thumbnailUrl} size={72} showIcon={false} />
          <View style={styles.summaryBody}>
            <Text style={[styles.summaryTitle, { color: colors.text }]}>{report.title}</Text>
            <Text style={meta}>
              {categoryLabels[report.category]} · {report.street}, {report.area}
            </Text>
            <Text style={meta}>{reporters}</Text>
          </View>
        </View>

        {detail && detail.photos.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.photos}
          >
            {detail.photos.map((photo) => (
              <PhotoThumb key={photo.id} uri={photo.url} style={styles.photo} />
            ))}
          </ScrollView>
        ) : !detail && error ? (
          <FormMessage tone="error" text={`Couldn’t load the photos. ${error.message}`} />
        ) : null}

        {/* Above the note, which can be long: people open this from a notification to answer. */}
        <Question report={report} />

        {note ? (
          <View style={[card, styles.panel]}>
            <Text
              style={[styles.progressTitle, styles.panelTitle, { color: colors.text }]}
              accessibilityRole="header"
            >
              {note.title}
            </Text>
            <Text style={[type.body, { color: colors.text }]}>{note.text}</Text>
          </View>
        ) : null}

        <View style={[card, styles.progress]}>
          <Text style={[styles.progressTitle, { color: colors.text }]} accessibilityRole="header">
            Progress
          </Text>
          {buildSteps(report).map((step, index, steps) => (
            <TimelineStep
              key={step.title}
              step={step}
              isLast={index === steps.length - 1}
              lineDone={steps[index + 1]?.state !== 'pending' && step.state === 'done'}
            />
          ))}
        </View>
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
        <Button
          label="Back to map"
          variant="secondary"
          onPress={() => router.dismissTo('/map')}
          style={styles.footerButton}
        />
        <Button label="Share update" onPress={share} style={styles.footerButton} />
      </View>
    </View>
  );
}

const answerLabels: Record<Confirmation, string> = {
  still_there: 'You said it’s still there.',
  fixed: 'You said it looks fixed.',
};

/** Says that the report was sent, and how its photos are doing. */
function SentBanner({ reportId, sent }: { reportId: string; sent?: string }) {
  const { user } = useAuth();
  const { colors } = useTheme();
  const uploads = useFeed((state) => state.uploads);
  // They're kept after a session ends, and a guest may look at the report next.
  const upload = user ? uploads[reportId] : undefined;
  if (upload?.error) {
    return (
      <View style={styles.failed}>
        <FormMessage
          tone="error"
          text={`Your report was sent, but not all of its photos. ${upload.error}`}
        />
        {upload.canRetry ? (
          <Button
            label="Try again"
            variant="secondary"
            size="md"
            onPress={() => feed.retryUpload(reportId)}
          />
        ) : null}
      </View>
    );
  }
  if (!sent && !upload) return null;
  return (
    <View
      style={[
        styles.banner,
        { borderColor: colors.successBorder, backgroundColor: colors.successSoft },
      ]}
      accessibilityRole="alert"
    >
      <Icon name="check-circle" size={24} color={colors.success} />
      <Text style={[styles.bannerText, { color: colors.onSuccessSoft }]}>
        {upload
          ? 'Sent. Adding your photos… Keep the app open.'
          : sent === 'earlier'
            ? 'This was sent the first time you tried, so changes you made after that aren’t in it.'
            : 'Sent. You’ll get a notification each time the status changes.'}
      </Text>
    </View>
  );
}

/**
 * The one question that fits the report. Whether the fix is confirmed is each report's own, but "Is it
 * still there?" is about the whole group.
 */
function Question({ report }: { report: Report | ReportDetail }) {
  const { busy, error, run } = useAction();
  const [said, setSaid] = useState<boolean | null>(null);
  const question = questionFor(report);
  // Goes by the report itself, because the API's answer to a saved change can get lost. "Still broken"
  // opens it again, and asking if it's still there would then be the same question twice.
  const saved = said !== null && said === fixAnswer(report);
  const answer = (fixed: boolean) => {
    setSaid(fixed);
    run(() => feed.answerFix(report.id, fixed));
  };

  return (
    <>
      {question === 'fixed' ? (
        <FixQuestion report={report} onAnswer={answer} disabled={busy} />
      ) : !question || saved ? null : report.mergedInto ? (
        <GroupConfirmCard groupId={report.mergedInto} />
      ) : (
        <ConfirmCard group={report} />
      )}
      {/* Also without the question, if someone else gave the other answer first. */}
      {error && !saved ? <FormMessage tone="error" text={error} /> : null}
    </>
  );
}

/** For a report that was merged into another one: answers count toward that one. */
function GroupConfirmCard({ groupId }: { groupId: string }) {
  const { report: group } = useReport(groupId);
  // This report's own counts and answer aren't the group's, so there's nothing to show until then.
  return group && <ConfirmCard group={group} />;
}

/**
 * "Is it still there?" (FR-11). One answer per person per issue group. Guests see the counts but
 * can't answer. The buttons wait until it's known whether the person answered before.
 */
function ConfirmCard({ group }: { group: Report | ReportDetail }) {
  const { user } = useAuth();
  const { colors } = useTheme();
  const { busy, error, run } = useAction();
  const uid = user?.id ?? null;
  const mine = 'myAnswer' in group ? group.myAnswer : undefined;
  const answer = (value: Confirmation) => run(() => feed.confirm(group.id, value));
  const counts = `${group.confirmStillThere} still there · ${group.confirmFixed} fixed`;
  const meta = [styles.summaryMeta, { color: colors.textSecondary }];

  return (
    <View
      style={[
        styles.card,
        styles.panel,
        { backgroundColor: colors.surface, borderColor: colors.border },
      ]}
    >
      <Text
        style={[styles.progressTitle, styles.panelTitle, { color: colors.text }]}
        accessibilityRole="header"
      >
        Is it still there?
      </Text>
      <Text style={meta}>{counts}</Text>
      {!uid ? (
        <Text style={meta}>Sign in with an account to answer.</Text>
      ) : mine === undefined ? null : mine ? (
        <Text style={[styles.confirmDone, { color: colors.success }]} accessibilityRole="text">
          {answerLabels[mine]} Thanks for letting the LGU know.
        </Text>
      ) : (
        <View style={styles.confirmButtons}>
          <Button
            label="Still there"
            variant="secondary"
            size="md"
            onPress={() => answer('still_there')}
            disabled={busy}
            style={styles.footerButton}
          />
          <Button
            label="Looks fixed"
            variant="secondary"
            size="md"
            onPress={() => answer('fixed')}
            disabled={busy}
            style={styles.footerButton}
          />
        </View>
      )}
      {error && !mine ? <FormMessage tone="error" text={error} /> : null}
    </View>
  );
}

function TimelineStep({
  step,
  isLast,
  lineDone,
}: {
  step: Step;
  isLast: boolean;
  lineDone: boolean;
}) {
  const { colors } = useTheme();
  const dot = {
    done: { backgroundColor: colors.success, borderColor: colors.success },
    current: { backgroundColor: colors.surface, borderColor: colors.warning, borderWidth: 3.5 },
    pending: { backgroundColor: colors.surface, borderColor: colors.borderStrong },
  }[step.state];
  const titleColor = {
    done: colors.text,
    current: colors.warning,
    pending: colors.textSecondary,
  }[step.state];
  return (
    <View style={styles.step} accessible accessibilityLabel={`${step.title}, ${step.state}`}>
      <View style={styles.rail}>
        <View style={[styles.dot, dot]}>
          {step.state === 'done' && <Icon name="check" size={16} color={colors.onPrimary} />}
        </View>
        {!isLast && (
          <View
            style={[
              styles.line,
              { backgroundColor: lineDone ? colors.success : colors.borderStrong },
            ]}
          />
        )}
      </View>
      <View style={[styles.stepBody, !isLast && styles.stepBodySpaced]}>
        <Text style={[styles.stepTitle, { color: titleColor }]}>{step.title}</Text>
        <Text style={[styles.stepDetail, { color: colors.textSecondary }]}>{step.detail}</Text>
      </View>
    </View>
  );
}

const DOT = 30;

const styles = StyleSheet.create({
  screen: { flex: 1 },
  missing: { padding: 20, gap: 16 },
  photos: { gap: 10 },
  photo: { width: 150, height: 112 },
  panel: { padding: 16, gap: 8 },
  panelTitle: { marginBottom: 0 },
  confirmButtons: { flexDirection: 'row', gap: 10, marginTop: 4 },
  confirmDone: { fontFamily: fonts.medium, fontSize: 15 },
  content: { padding: 16, gap: 16 },
  failed: { gap: 12 },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 14,
    paddingVertical: 14,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  bannerText: {
    flex: 1,
    fontFamily: fonts.medium,
    fontSize: 16,
    lineHeight: 22,
  },
  card: { borderRadius: radius.lg, borderWidth: 1 },
  summary: { flexDirection: 'row', gap: 12, padding: 12 },
  summaryBody: { flex: 1, gap: 2 },
  summaryTitle: { fontFamily: fonts.semibold, fontSize: 17, lineHeight: 22 },
  summaryMeta: { ...type.meta, fontSize: 14.5, lineHeight: 20 },
  progress: { paddingHorizontal: 16, paddingTop: 18, paddingBottom: 16 },
  progressTitle: { fontFamily: fonts.semibold, fontSize: 17, marginBottom: 14 },
  step: { flexDirection: 'row', gap: 14 },
  rail: { width: DOT, alignItems: 'center' },
  dot: {
    width: DOT,
    height: DOT,
    borderRadius: DOT / 2,
    borderWidth: 2.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  line: { flex: 1, width: 2.5 },
  stepBody: { flex: 1, paddingTop: 3 },
  stepBodySpaced: { paddingBottom: 18 },
  stepTitle: { fontFamily: fonts.semibold, fontSize: 16 },
  stepDetail: { ...type.meta, fontSize: 14, lineHeight: 19 },
  footer: {
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerButton: { flex: 1 },
});
