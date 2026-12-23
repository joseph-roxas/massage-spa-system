import { describe, expect, it } from 'vitest';
import { duplicateGroups, guestMatch, phoneKey, DEFAULT_REGULAR_RULE, maskId, visitStats } from './guests';

describe('Guest Visits', () => {
  it('counts each Business Day once and finds the last Visit', () => {
    const s = visitStats(['2026-10-01', '2026-10-01', '2026-10-15', '2026-11-04'], '2026-11-05', DEFAULT_REGULAR_RULE);
    expect(s).toMatchObject({ visits: 3, lastVisit: '2026-11-04', recentVisits: 3, isRegular: true });
    // 34 days over two gaps
    expect(s.avgDaysBetween).toBe(17);
  });

  it('is a Regular only with enough Visits inside the window', () => {
    // 2026-08-07 is exactly 90 days back: outside the window.
    const s = visitStats(['2026-08-07', '2026-09-01', '2026-11-01'], '2026-11-05', DEFAULT_REGULAR_RULE);
    expect(s).toMatchObject({ visits: 3, recentVisits: 2, isRegular: false });
    expect(visitStats(['2026-08-08', '2026-09-01', '2026-11-01'], '2026-11-05', DEFAULT_REGULAR_RULE).isRegular).toBe(true);
    expect(visitStats(['2026-11-01'], '2026-11-05', { visits: 1, days: 30 }).isRegular).toBe(true);
  });

  it('has no average with fewer than two Visits', () => {
    expect(visitStats([], '2026-11-05', DEFAULT_REGULAR_RULE)).toEqual({ visits: 0, lastVisit: null, recentVisits: 0, isRegular: false, avgDaysBetween: null });
    expect(visitStats(['2026-11-01'], '2026-11-05', DEFAULT_REGULAR_RULE).avgDaysBetween).toBeNull();
  });

  it('masks a saved ID to its last four characters', () => {
    expect(maskId('SC-2019 004821')).toBe('••••4821');
    expect(maskId(null)).toBeNull();
  });
});

describe('guestMatch', () => {
  const g = (name: string | null, phone: string | null = null) => ({ name, phone });

  it('compares names without capitals, accents or extra spaces', () => {
    expect(guestMatch(g('Ana  Peña '), g('ana pena'))).toEqual({ name: true, phone: false });
    expect(guestMatch(g('Ana'), g('Ana Cruz'))).toBeNull();
    expect(guestMatch(g(null), g(''))).toBeNull();
  });

  it('compares phones however they are written', () => {
    for (const p of ['0917 555 0101', '+63 917-555-0101', '639175550101', '9175550101']) expect(phoneKey(p)).toBe('9175550101');
    expect(guestMatch(g('Ana', '09175550101'), g('Ben', '+63 917 555 0101'))).toEqual({ name: false, phone: true });
    // Too short to tell anyone apart.
    expect(guestMatch(g('Ana', '0917'), g('Ben', '0917'))).toBeNull();
  });
});

describe('duplicateGroups', () => {
  const a = { id: 'a', name: 'Ana Cruz', phone: '0917 555 0101' };
  const b = { id: 'b', name: 'ana cruz', phone: null };
  const c = { id: 'c', name: 'A. Cruz', phone: '+639175550101' };
  const d = { id: 'd', name: 'Ben Lim', phone: null };

  it('groups the same name or phone, less those said to be different people', () => {
    expect(duplicateGroups([a, b, c, d], [])).toEqual([[a, b, c]]);
    expect(duplicateGroups([a, b, c, d], [['b', 'a'], ['b', 'c']])).toEqual([[a, c]]);
    expect(duplicateGroups([a, b, c, d], [['a', 'b'], ['c', 'a']])).toEqual([]);
  });
});
