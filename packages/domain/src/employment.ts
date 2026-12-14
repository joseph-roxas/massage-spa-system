import type { IsoDate } from './calendar';
import { payWeekEndsIn } from './contributions';
import { daysOf, weekFrom, type PayWeek, type PayWeekKind } from './payroll';

/**
 * One row of a Staff member's Employment History: a role held from one date to another (ADR 0011).
 * Terms never overlap; only the last may be open (`endsOn` null).
 */
export type Term = { kind: PayWeekKind; startsOn: IsoDate; endsOn: IsoDate | null };

function addDays(date: IsoDate, days: number): IsoDate {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const dayBefore = (date: IsoDate): IsoDate => addDays(date, -1);

/** Oldest first. */
export const byStart = <T extends Term>(terms: readonly T[]): T[] => [...terms].sort((a, b) => a.startsOn.localeCompare(b.startsOn));

/**
 * The term a date falls in. The first term also covers every date before it starts, so someone with a
 * single role is that role on any date, exactly as before Employment History. A date in a gap is in none.
 */
export function termOn<T extends Term>(terms: readonly T[], date: IsoDate): T | null {
  const sorted = byStart(terms);
  const first = sorted[0];
  if (!first) return null;
  if (date < first.startsOn) return first;
  return sorted.find((t) => t.startsOn <= date && (t.endsOn === null || date <= t.endsOn)) ?? null;
}

/** The days of a Pay Week this person held a role of this kind. */
export function daysAs(terms: readonly Term[], kind: PayWeekKind, week: PayWeek): IsoDate[] {
  return daysOf(week).filter((d) => termOn(terms, d)?.kind === kind);
}

/** The latest term of this kind that covers any day of the week: whose pay terms the week is paid on. */
export function termIn<T extends Term>(terms: readonly T[], kind: PayWeekKind, week: PayWeek): T | null {
  const covering = daysOf(week).map((d) => termOn(terms, d)).filter((t): t is T => t?.kind === kind);
  return covering.at(-1) ?? null;
}

/** Therapist Pay Weeks end on a Sunday, everyone else's on a Saturday (ADR 0007). */
const endWeekday = (kind: PayWeekKind) => (kind === 'therapist' ? 0 : 6);

/**
 * The Pay Weeks ending in a month that a month's Government Deductions are split over, for someone whose
 * role changed that month: each kind's weeks in which they held that kind, together, so the month still
 * adds up to one monthly share. Null when the month has only one kind of Pay Week for them, which keeps
 * the usual split over every Pay Week ending in the month.
 */
export function payWeekEndsFor(terms: readonly Term[], month: string): IsoDate[] | null {
  const families = new Set<number>();
  const ends: IsoDate[] = [];
  for (const weekday of [0, 6]) {
    for (const end of payWeekEndsIn(month, weekday)) {
      const week = weekFrom(addDays(end, -6));
      if (daysOf(week).some((d) => { const t = termOn(terms, d); return t !== null && endWeekday(t.kind) === weekday; })) {
        families.add(weekday);
        ends.push(end);
      }
    }
  }
  return families.size > 1 ? ends.sort() : null;
}

/** Why a role can't change on this date, or null. `current` is the latest term. */
export function roleChangeProblem(current: Term | null, change: { kind: PayWeekKind; from: IsoDate; today: IsoDate }): string | null {
  if (!current) return 'This staff member has no Employment History yet.';
  if (current.endsOn !== null) return 'The last role has already ended.';
  if (change.kind === current.kind) return 'That is already their role. Edit the record to change the pay terms.';
  if (change.from > change.today) return 'A role change takes effect today or on an earlier date, not in the future.';
  if (change.from <= current.startsOn) return `The new role must start after the current one started (${current.startsOn}).`;
  return null;
}

/**
 * Two records of one person joined (ADR 0011): the earlier record's terms end the day before `from`
 * and the later record's start on `from`. Terms wholly on the wrong side of `from` are dropped.
 */
export function mergedTerms<T extends Term>(earlier: readonly T[], later: readonly T[], from: IsoDate): { keep: T[]; drop: T[] } | { problem: string } {
  const before = dayBefore(from);
  const kept = byStart(earlier).filter((t) => t.startsOn < from);
  const after = byStart(later).filter((t) => t.endsOn === null || t.endsOn >= from);
  if (!kept.length) return { problem: `The older record’s role must start before ${from}.` };
  if (!after.length) return { problem: `The newer record’s role must last until ${from} or later.` };
  const keep = [
    ...kept.map((t, i) => (i === kept.length - 1 && (t.endsOn === null || t.endsOn > before) ? { ...t, endsOn: before } : t)),
    ...after.map((t, i) => (i === 0 && t.startsOn < from ? { ...t, startsOn: from } : t)),
  ];
  const drop = [...earlier, ...later].filter((t) => !kept.includes(t) && !after.includes(t));
  return { keep, drop };
}
