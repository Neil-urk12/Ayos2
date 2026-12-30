import { describe, expect, it } from 'vitest';

import {
  fixAnswer,
  metresBetween,
  newReportId,
  noteFor,
  questionFor,
  REOPEN_NOTE,
  type Report,
} from './reports';

describe('newReportId', () => {
  it('makes ids that the API accepts', () => {
    const ids = Array.from({ length: 1000 }, newReportId);
    // From apps/api/src/routes/reports.ts.
    for (const id of ids) expect(id).toMatch(/^AY-[A-HJ-NP-Z2-9]{8}$/);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('metresBetween', () => {
  it('measures along the ground', () => {
    const lahug = { latitude: 10.333, longitude: 123.896 };
    expect(metresBetween(lahug, lahug)).toBe(0);
    // A degree of latitude is 111 km everywhere. One of longitude is less, away from the equator.
    expect(metresBetween(lahug, { ...lahug, latitude: 10.334 })).toBeCloseTo(111.2, 1);
    expect(metresBetween(lahug, { ...lahug, longitude: 123.897 })).toBeCloseTo(109.4, 1);
  });
});

describe('questionFor', () => {
  const ask = (changes: Partial<Report>) =>
    questionFor({
      status: 'received',
      mine: true,
      awaitingConfirmation: false,
      ...changes,
    } as Report);

  it('asks the people who reported it if it’s fixed, until one of them answers', () => {
    expect(ask({ status: 'resolved', awaitingConfirmation: true })).toBe('fixed');
    // Merged reports are answered one by one.
    expect(ask({ status: 'resolved', awaitingConfirmation: true, mergedInto: 'AY-2' })).toBe(
      'fixed',
    );
    expect(ask({ status: 'resolved' })).toBe(null);
  });

  it('asks anyone else if it’s still there, as the API lets nobody else confirm the fix', () => {
    const resolved = { status: 'resolved', mine: false } as const;
    expect(ask({ ...resolved, awaitingConfirmation: true })).toBe('still_there');
    expect(ask(resolved)).toBe('still_there');
  });

  it('asks everyone if an open report is still there', () => {
    for (const status of ['received', 'verified', 'in_progress'] as const) {
      expect(ask({ status })).toBe('still_there');
      expect(ask({ status, mine: false })).toBe('still_there');
    }
  });

  it('asks nothing about a removed report, even if it was waiting for an answer', () => {
    expect(ask({ status: 'removed' })).toBe(null);
    expect(ask({ status: 'removed', awaitingConfirmation: true })).toBe(null);
  });
});

describe('noteFor', () => {
  const show = (status: Report['status'], statusNote: string | null) =>
    noteFor({ status, statusNote } as Report);

  it('shows the update from the LGU, whatever the status', () => {
    for (const status of ['received', 'verified', 'in_progress', 'resolved'] as const) {
      expect(show(status, 'Crew on\nthe way')).toEqual({
        title: 'Update from the LGU',
        text: 'Crew on\nthe way',
      });
      expect(show(status, null)).toBe(null);
    }
  });

  it('leaves out the reason for a removal, which the progress has', () => {
    expect(show('removed', 'Private road')).toBe(null);
  });

  it('doesn’t say that a resident’s answer came from the LGU', () => {
    expect(show('in_progress', REOPEN_NOTE)?.title).toBe('Reopened');
    // The API keeps the note when staff change the status after that.
    for (const status of ['received', 'verified', 'resolved'] as const) {
      expect(show(status, REOPEN_NOTE)).toBe(null);
    }
  });

  it('has the same reopening note as the API', async () => {
    const api = await import('../../../api/src/domain');
    expect(REOPEN_NOTE).toBe(api.REOPEN_NOTE);
  });
});

describe('fixAnswer', () => {
  const answer = (
    status: Report['status'],
    statusNote: string | null = null,
    awaitingConfirmation = false,
  ) => fixAnswer({ status, statusNote, awaitingConfirmation } as Report);

  it('knows what a reporter answered', () => {
    expect(answer('resolved')).toBe(true);
    expect(answer('in_progress', REOPEN_NOTE)).toBe(false);
  });

  it('is nothing while the report waits, also if it was opened again before', () => {
    expect(answer('resolved', null, true)).toBe(null);
    expect(answer('resolved', REOPEN_NOTE, true)).toBe(null);
  });

  it('doesn’t take what staff did for an answer', () => {
    expect(answer('in_progress')).toBe(null);
    expect(answer('in_progress', 'Crew on the way')).toBe(null);
    expect(answer('verified', REOPEN_NOTE)).toBe(null);
    // A removal leaves it waiting.
    expect(answer('removed', 'Private road', true)).toBe(null);
  });
});
