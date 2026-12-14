import { describe, expect, it } from 'vitest';
import { daysAs, mergedTerms, payWeekEndsFor, roleChangeProblem, termIn, termOn, type Term } from './employment';
import { weeklyPart } from './contributions';
import { weekFrom } from './payroll';

// A Therapist since 2019 who became the Receptionist on Monday 14 Dec 2026.
const changed: Term[] = [
  { kind: 'receptionist', startsOn: '2026-12-14', endsOn: null },
  { kind: 'therapist', startsOn: '2019-09-01', endsOn: '2026-12-13' },
];

describe('Employment History', () => {
  it('finds the role on a date; the first role also covers the days before it', () => {
    expect(termOn(changed, '2026-12-13')?.kind).toBe('therapist');
    expect(termOn(changed, '2026-12-14')?.kind).toBe('receptionist');
    expect(termOn(changed, '2018-01-01')?.kind).toBe('therapist');
    expect(termOn([], '2026-12-14')).toBeNull();
    expect(termOn([{ kind: 'therapist', startsOn: '2026-01-01', endsOn: '2026-03-31' }, { kind: 'therapist', startsOn: '2026-06-01', endsOn: null }], '2026-05-01')).toBeNull();
  });

  it('gives the shared Sunday to one kind only', () => {
    // Therapist week Mon 7 – Sun 13 Dec; Receptionist week Sun 13 – Sat 19 Dec.
    expect(daysAs(changed, 'therapist', weekFrom('2026-12-07'))).toHaveLength(7);
    expect(daysAs(changed, 'receptionist', weekFrom('2026-12-13'))).toEqual(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19']);
    expect(daysAs(changed, 'therapist', weekFrom('2026-12-14'))).toEqual([]);
    expect(termIn(changed, 'therapist', weekFrom('2026-12-14'))).toBeNull();
    expect(termIn(changed, 'receptionist', weekFrom('2026-12-13'))?.startsOn).toBe('2026-12-14');
  });

  it('splits a mid-week change between the two Pay Weeks', () => {
    const midWeek: Term[] = [
      { kind: 'receptionist', startsOn: '2026-03-01', endsOn: '2026-03-10' },
      { kind: 'therapist', startsOn: '2026-03-11', endsOn: null },
    ];
    expect(daysAs(midWeek, 'receptionist', weekFrom('2026-03-08'))).toEqual(['2026-03-08', '2026-03-09', '2026-03-10']);
    expect(daysAs(midWeek, 'therapist', weekFrom('2026-03-09'))).toEqual(['2026-03-11', '2026-03-12', '2026-03-13', '2026-03-14', '2026-03-15']);
  });

  it('splits a change month over the person’s own Pay Weeks of both kinds', () => {
    // Therapist weeks ending 6 and 13 Dec, Receptionist weeks ending 19 and 26 Dec.
    const ends = payWeekEndsFor(changed, '2026-12');
    expect(ends).toEqual(['2026-12-06', '2026-12-13', '2026-12-19', '2026-12-26']);
    const parts = ends!.map((e) => weeklyPart(1001, e, ends));
    expect(parts).toEqual([250, 250, 250, 251]);
    expect(parts.reduce((s, p) => s + p, 0)).toBe(1001);
    // Months with one kind keep the usual split.
    expect(payWeekEndsFor(changed, '2026-11')).toBeNull();
    expect(payWeekEndsFor(changed, '2027-01')).toBeNull();
    expect(weeklyPart(1000, '2026-11-29', payWeekEndsFor(changed, '2026-11'))).toBe(weeklyPart(1000, '2026-11-29'));
  });

  it('changes role only from today or earlier, after the current role started', () => {
    const current = { kind: 'therapist' as const, startsOn: '2019-09-01', endsOn: null };
    expect(roleChangeProblem(current, { kind: 'receptionist', from: '2026-12-14', today: '2026-12-14' })).toBeNull();
    expect(roleChangeProblem(current, { kind: 'receptionist', from: '2026-12-15', today: '2026-12-14' })).toMatch(/not in the future/);
    expect(roleChangeProblem(current, { kind: 'therapist', from: '2026-12-14', today: '2026-12-14' })).toMatch(/already their role/);
    expect(roleChangeProblem(current, { kind: 'receptionist', from: '2019-09-01', today: '2026-12-14' })).toMatch(/after the current one started/);
    expect(roleChangeProblem({ ...current, endsOn: '2026-12-01' }, { kind: 'receptionist', from: '2026-12-14', today: '2026-12-14' })).toMatch(/already ended/);
  });

  it('joins two records of one person at the date the later role started', () => {
    const older: (Term & { id: string })[] = [{ id: 'a', kind: 'therapist', startsOn: '2019-09-01', endsOn: null }];
    const newer: (Term & { id: string })[] = [{ id: 'b', kind: 'receptionist', startsOn: '2019-09-01', endsOn: null }];
    const merged = mergedTerms(older, newer, '2026-12-14');
    expect(merged).toEqual({
      keep: [
        { id: 'a', kind: 'therapist', startsOn: '2019-09-01', endsOn: '2026-12-13' },
        { id: 'b', kind: 'receptionist', startsOn: '2026-12-14', endsOn: null },
      ],
      drop: [],
    });
    expect(mergedTerms(older, newer, '2019-09-01')).toEqual({ problem: expect.stringMatching(/must start before/) });
  });
});
