import { and, asc, desc, eq, gt, gte, inArray, lt, ne } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { daysHeldIn, leaveFrom, PAID_LEAVE_DAYS, paidLeaveLeft, paidLeaveYears, SICK_FILE_DAYS, SICK_LEAVE_FROM, unusedLeave, yearOf, type Stint } from '@spa/domain';
import { dtr, leavePayouts, leaveRequests, payrolls, staff } from '@spa/db';
import { auditInsert } from './audit';
import type { TermRow } from './employment';
import { nowIso } from './time';

type Db = DrizzleD1Database;
type Staff = typeof staff.$inferSelect;
export type LeaveRow = typeof leaveRequests.$inferSelect;
export type PayoutRow = typeof leavePayouts.$inferSelect;

/** Newest day first. */
export const requestsOf = (db: Db, staffId?: string) =>
  db
    .select()
    .from(leaveRequests)
    .where(staffId ? eq(leaveRequests.staffId, staffId) : undefined)
    .orderBy(desc(leaveRequests.day), desc(leaveRequests.filedAt));

export const payoutsOf = (db: Db, staffId?: string) =>
  db
    .select()
    .from(leavePayouts)
    .where(staffId ? eq(leavePayouts.staffId, staffId) : undefined)
    .orderBy(asc(leavePayouts.createdAt));

/** The Pay Weeks of this person whose Payroll is approved or released: its figures can't change. */
export async function fixedWeeks(db: Db, staffId: string): Promise<Set<string>> {
  const rows = await db
    .select({ weekStart: payrolls.weekStart })
    .from(payrolls)
    .where(and(eq(payrolls.staffId, staffId), ne(payrolls.status, 'draft')));
  return new Set(rows.map((r) => r.weekStart));
}

/** The first Pay Week from `start` on that isn't approved yet. */
export function openWeekFrom(fixed: ReadonlySet<string>, start: string): string {
  const week = new Date(`${start}T00:00:00Z`);
  while (fixed.has(week.toISOString().slice(0, 10))) week.setUTCDate(week.getUTCDate() + 7);
  return week.toISOString().slice(0, 10);
}

/** Still the Receptionist today. */
export const holdsReceptionist = (person: Staff, terms: readonly TermRow[]) => person.active && terms.at(-1)?.kind === 'receptionist';

const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The last day a sick day can still be filed: 2 days after the first time record since. Null while they are not back. */
export async function sickFileBy(db: Db, staffId: string, day: string): Promise<{ back: string; by: string } | null> {
  const back = await db.select({ day: dtr.businessDay }).from(dtr).where(and(eq(dtr.staffId, staffId), gt(dtr.businessDay, day))).orderBy(asc(dtr.businessDay)).limit(1).get();
  return back ? { back: back.day, by: shift(back.day, SICK_FILE_DAYS) } : null;
}

/** The earliest sick day that can still be filed today: after the last day worked whose 2 days are over. Null when there is none. */
export async function sickOpenFrom(db: Db, staffId: string, today: string): Promise<string | null> {
  const worked = await db.select({ day: dtr.businessDay }).from(dtr).where(and(eq(dtr.staffId, staffId), lt(dtr.businessDay, shift(today, -SICK_FILE_DAYS)))).orderBy(desc(dtr.businessDay)).limit(1).get();
  return worked ? shift(worked.day, 1) : null;
}

/** The time this person was the Receptionist with a year of service, up to their last day worked if they have left. */
function stintsOf(person: Staff, terms: readonly TermRow[]): Stint[] {
  // Someone who left before last days were recorded: there is nothing to count to.
  if (!person.active && !person.resignedOn) return [];
  // The year of service is counted from the hire date; without one there is no paid leave.
  if (!person.hireDate) return [];
  const first = leaveFrom('incentive', person.hireDate);
  return terms
    .filter((t) => t.kind === 'receptionist')
    .map((t) => ({
      from: t.startsOn > first ? t.startsOn : first,
      to: person.active ? t.endsOn : [t.endsOn, person.resignedOn].filter((d): d is string => !!d).sort()[0]!,
    }))
    .filter((s) => s.to === null || s.to >= s.from);
}

/** The days of Service Incentive Leave, and beside them those of Sick Leave, which is never paid in cash. */
export type LeaveYear = {
  year: number;
  allowance: number;
  /** Null for 2026, before Sick Leave starts. */
  sick: { approved: number; pending: number; left: number } | null;
  approved: number;
  pending: number;
  /** Days that can still be filed; none once they are no longer the Receptionist. */
  left: number;
  /** Hundredths of a day already paid in cash. */
  paidOut: number;
  /** Unused Service Incentive Leave now due in cash: the year is over, or they left or changed role. Hundredths of a day. */
  due: { reason: 'year_end' | 'left' | 'role_change'; until: string; earned: number; unused: number; dailyRate: number; amount: number } | null;
};

/** One person's paid leave, year by year up to `lastYear`; years they were never the Receptionist are left out. */
export function leaveYears(person: Staff, terms: readonly TermRow[], requests: readonly LeaveRow[], payouts: readonly PayoutRow[], today: string, lastYear = yearOf(today)): LeaveYear[] {
  const stints = stintsOf(person, terms);
  const holding = holdsReceptionist(person, terms);
  return paidLeaveYears(lastYear)
    .filter((year) => daysHeldIn(year, stints) > 0)
    .map((year) => {
      const count = (kind: LeaveRow['kind'], status: LeaveRow['status']) => requests.filter((r) => r.staffId === person.id && r.kind === kind && r.status === status && yearOf(r.day) === year).length;
      const approved = count('incentive', 'approved');
      const pending = count('incentive', 'pending');
      const ill = { approved: count('sick', 'approved'), pending: count('sick', 'pending') };
      const paidOut = payouts.filter((p) => p.staffId === person.id && p.year === year).reduce((s, p) => s + p.unused, 0);
      let due: LeaveYear['due'] = null;
      if (year < yearOf(today) || !holding) {
        const yearEnd = `${year}-12-31`;
        const until = stints
          .filter((s) => yearOf(s.from) <= year)
          .map((s) => (s.to === null || s.to > yearEnd ? yearEnd : s.to))
          .sort()
          .at(-1)!;
        // The daily rate on the day it is turned into cash, as DOLE has it; after a role change, their last as Receptionist.
        const dailyRate = terms.filter((t) => t.kind === 'receptionist').at(-1)?.dailyRate ?? 0;
        const { earned, unused, amount } = unusedLeave({ year, stints, taken: approved, paidOut, dailyRate });
        const reason = until === yearEnd ? 'year_end' : !person.active && terms.at(-1)?.kind === 'receptionist' ? 'left' : 'role_change';
        if (unused > 0) due = { reason, until, earned, unused, dailyRate, amount };
      }
      const sick = year < yearOf(SICK_LEAVE_FROM) ? null : { ...ill, left: holding ? paidLeaveLeft({ ...ill, paidOut: 0 }) : 0 };
      return { year, allowance: PAID_LEAVE_DAYS, sick, approved, pending, left: holding ? paidLeaveLeft({ approved, pending, paidOut }) : 0, paidOut, due };
    });
}

/**
 * Leave dated `from` or later is cancelled when someone leaves or changes role; a day already on an approved
 * Payroll stays. `weeks` are the Pay Weeks whose drafts need working out again afterwards.
 */
export async function cancelLeaveFrom(db: Db, staffId: string, from: string, userId: string, note: string) {
  const [rows, fixed] = await Promise.all([
    db
      .select()
      .from(leaveRequests)
      .where(and(eq(leaveRequests.staffId, staffId), gte(leaveRequests.day, from), inArray(leaveRequests.status, ['pending', 'approved']))),
    fixedWeeks(db, staffId),
  ]);
  const going = rows.filter((r) => !(r.payWeekStart && fixed.has(r.payWeekStart)));
  const now = nowIso();
  return {
    weeks: [...new Set(going.flatMap((r) => (r.payWeekStart ? [r.payWeekStart] : [])))],
    statements: going.flatMap((r) => [
      db.update(leaveRequests).set({ status: 'cancelled', decidedAt: now, decidedBy: userId, decisionNote: note, payWeekStart: null }).where(eq(leaveRequests.id, r.id)),
      auditInsert(db, { actorUserId: userId, action: 'leave.cancel', entity: 'leave', entityId: r.id, before: { status: r.status, day: r.day }, after: { status: 'cancelled' }, reason: note }),
    ]),
  };
}

/** An unused-leave payment on a Payroll not approved yet: it must come off before what it was worked out from changes. */
export async function openPayout(db: Db, staffId: string): Promise<PayoutRow | null> {
  const [rows, fixed] = await Promise.all([payoutsOf(db, staffId), fixedWeeks(db, staffId)]);
  return rows.find((p) => !fixed.has(p.weekStart)) ?? null;
}

/** Paid leave from before a role change that waits for a Receptionist Payroll after it, where it would never be paid. */
export async function strandedLeave(db: Db, staffId: string, from: string): Promise<LeaveRow | null> {
  const [rows, fixed] = await Promise.all([
    db
      .select()
      .from(leaveRequests)
      .where(and(eq(leaveRequests.staffId, staffId), eq(leaveRequests.status, 'approved'), gte(leaveRequests.payWeekStart, from))),
    fixedWeeks(db, staffId),
  ]);
  return rows.find((r) => r.day < from && !fixed.has(r.payWeekStart!)) ?? null;
}

/** Approved paid leave that a Pay Week's Payroll pays, oldest first. */
export const leaveOnWeek = (db: Db, staffId: string, weekStart: string) =>
  db
    .select({ day: leaveRequests.day })
    .from(leaveRequests)
    .where(and(eq(leaveRequests.staffId, staffId), eq(leaveRequests.status, 'approved'), ne(leaveRequests.kind, 'unpaid'), eq(leaveRequests.payWeekStart, weekStart)))
    .orderBy(asc(leaveRequests.day));
