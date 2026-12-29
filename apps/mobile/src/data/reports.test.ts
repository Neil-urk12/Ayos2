import { describe, expect, it } from 'vitest';

import { metresBetween, newReportId } from './reports';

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
