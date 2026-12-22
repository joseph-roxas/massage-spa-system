import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, sql } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import {
  bonusDeduction,
  payWeekMiddle,
  bonusPeriod,
  businessDayOf,
  can,
  caRepaymentFor,
  cashAdvanceCap,
  commissionRateOn,
  daysOf,
  lastCompletedPayWeek,
  onPaidLeave,
  openingWeeks,
  weekNumber,
  weeksOwed,
  type DeferredWeek,
  payLines,
  payWeekOf,
  receptionistDay,
  reliefFromAnotherRole,
  unpaidDay,
  receptionistPayroll,
  refundSplit,
  REFUND_STEPS,
  suggestBonus,
  therapistPayroll,
  thirteenthMonth,
  weekdayOf,
  weekFrom,
  weekKindsOf,
  termIn,
  yearEndBonus,
  yearEndBonusPayable,
  type Capability,
  type PayrollTotals,
  type PayWeek,
  type ReceptionistDay,
  type ReceptionistRules,
  type TherapistDay,
} from '@spa/domain';
import {
  bonuses,
  businessDays,
  caLedger,
  unpaidDays,
  cashAdvances,
  cashOuts,
  cashTransfers,
  commissionRates,
  deductionLedger,
  deductionRefunds,
  dtr,
  holidays,
  leavePayouts,
  openingBasicPay,
  payrollAdjustments,
  payrollReleases,
  payrolls,
  PAYROLL_KINDS,
  pastPayslips,
  pastTherapistWeeks,
  payRules,
  sales,
  staff,
} from '@spa/db';
import { statementFor } from './finance';
import type { AuthedEnv } from '../env';
import { pastPayslipsOf } from './backfill';
import { isOwnPassword } from '../auth/own-password';
import { auditInsert } from '../lib/audit';
import { applyCorrection, correctionBody } from '../lib/corrections';
import { openDayFor, requireOpenDay } from '../lib/business-days';
import { fail, invalidInput } from '../lib/http';
import { contributionRates, weeklyDeductions } from '../lib/contributions';
import { asOf, kindOn, termsFor, termsOf, weekAs, type TermRow } from '../lib/employment';
import { leaveOnWeek } from '../lib/leave';
import { REFUND_PLAN_KEY, refundKinds, refundStatus } from '../lib/refund';
import { goLiveDate, takeHomeFloor } from '../lib/pay-rules';
import { currentTransferDay, salesCashNow } from '../lib/sales-cash';
import { nowIso } from '../lib/time';
import { centavos, isoDate } from '../lib/validation';
import { receptionistRules, reliefDays } from '../lib/relief';
import { requireAuth, requireCapability } from '../auth/middleware';

type Db = DrizzleD1Database;
type Staff = typeof staff.$inferSelect;
type PayrollRow = typeof payrolls.$inferSelect;
type Kind = (typeof PAYROLL_KINDS)[number];

const weekStart = isoDate.refine((d) => weekdayOf(d) <= 1, 'A Pay Week starts on a Sunday, or a Monday for Therapists.');
const weekParam = z.object({ start: weekStart });
const year = z.number().int().min(2020).max(2100);

/** Who may see and prepare each kind of Payroll, and who approves it. */
const PREPARE: Record<Kind, Capability> = { therapist: 'payroll.therapist.generate', receptionist: 'payroll.receptionist.manage', reliever: 'payroll.receptionist.manage' };
const APPROVE: Record<Kind, Capability> = { therapist: 'payroll.therapist.approve', receptionist: 'payroll.receptionist.manage', reliever: 'payroll.receptionist.manage' };
// Outside Relievers take no Cash Advances; the entry is only there to complete the map.
const ADVANCE: Record<Kind, Capability> = { therapist: 'cash_advance.therapist', receptionist: 'payroll.receptionist.manage', reliever: 'payroll.receptionist.manage' };

const kindOf = (s: Staff): Kind => s.kind;
/** Why a Receptionist's day pays nothing when they held another role that day (ADR 0011). */
const OTHER_ROLE = 'Another role on this day';
const today = () => businessDayOf(new Date());
/** The Pay Week start `n` weeks after `start`. */
const shiftWeek = (start: string, n: number) => {
  const d = new Date(`${start}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 7 * n);
  return d.toISOString().slice(0, 10);
};

/** Relief pay per day for a person's closed Relief Shifts in a Pay Week. */
async function reliefWeek(db: Db, person: Staff, week: PayWeek) {
  const entries = await db
    .select()
    .from(dtr)
    .where(and(eq(dtr.staffId, person.id), eq(dtr.isRelief, true), gte(dtr.businessDay, week.start), lte(dtr.businessDay, week.end)));
  return reliefDays(db, entries);
}

/**
 * Relief Shifts worked as a Therapist on days of a Receptionist's Pay Week (only the week of a role change has
 * such days) that the Therapist Payroll covering them left out and can no longer take in: released, or partly
 * handed over, so never generated again (ADR 0011). They are paid on this week instead. While that Therapist week
 * can still be generated, or if its Payroll paid the day, the day stays the Therapist's, so it is paid once.
 */
async function reliefLeftOut(db: Db, record: Staff, terms: readonly TermRow[], week: PayWeek, mine: readonly string[]) {
  const theirs = daysOf(week).filter((d) => !mine.includes(d) && kindOn(record, terms, d) === 'therapist');
  if (!theirs.length) return [];
  const entries = await db
    .select()
    .from(dtr)
    .where(and(eq(dtr.staffId, record.id), eq(dtr.isRelief, true), inArray(dtr.businessDay, theirs)));
  if (!entries.length) return [];
  const starts = [...new Set(entries.map((e) => payWeekOf(e.businessDay, 'therapist').start))];
  const rows = await db
    .select()
    .from(payrolls)
    .where(and(eq(payrolls.staffId, record.id), eq(payrolls.kind, 'therapist'), inArray(payrolls.weekStart, starts)));
  const handedOver = await releasesOf(db, rows.filter((r) => r.status === 'approved').map((r) => r.id));
  const fixed = rows.filter((r) => r.status === 'released' || (handedOver.get(r.id)?.length ?? 0) > 0);
  const leftOut = (day: string) => {
    const row = fixed.find((r) => r.weekStart === payWeekOf(day, 'therapist').start);
    return !!row && !(JSON.parse(row.breakdownJson) as TherapistDay[]).some((d) => d.date === day && d.reliefPay);
  };
  return reliefDays(db, entries.filter((e) => leftOut(e.businessDay)));
}

/** Σ of the ledger: opening + advances − repayments. */
async function caBalances(db: Db, staffIds?: string[]) {
  const rows = await db
    .select({ staffId: caLedger.staffId, balance: sql<number>`sum(case when ${caLedger.entry} in ('repayment', 'write_off') then -${caLedger.amount} else ${caLedger.amount} end)` })
    .from(caLedger)
    .where(staffIds ? inArray(caLedger.staffId, staffIds) : undefined)
    .groupBy(caLedger.staffId);
  return new Map(rows.map((r) => [r.staffId, Number(r.balance)]));
}

async function caBalance(db: Db, staffId: string) {
  return (await caBalances(db, [staffId])).get(staffId) ?? 0;
}

/** Each person's Adjustments for a Pay Week. */
async function adjustmentsFor(db: Db, weekStart: string, staffIds?: string[]) {
  const rows = await db
    .select()
    .from(payrollAdjustments)
    .where(and(eq(payrollAdjustments.weekStart, weekStart), staffIds ? inArray(payrollAdjustments.staffId, staffIds) : undefined))
    .orderBy(asc(payrollAdjustments.createdAt));
  const byStaff = new Map<string, typeof rows>();
  for (const r of rows) byStaff.set(r.staffId, [...(byStaff.get(r.staffId) ?? []), r]);
  return byStaff;
}

/** Default share of the year's profit for the Year-end Bonus suggestion: 30%. */
const DEFAULT_PROFIT_SHARE_BP = 3000;

const sumOf = (rows: readonly { amount: number }[] | undefined) => (rows ?? []).reduce((s, r) => s + r.amount, 0);

/** What a Therapist owes in Government Deductions: opening + deferred − collected − bonus − refund. */
async function deductionBalances(db: Db, staffIds?: string[]) {
  const rows = await db
    .select({ staffId: deductionLedger.staffId, balance: sql<number>`sum(case when ${deductionLedger.entry} in ('collected', 'bonus', 'refund') then -${deductionLedger.amount} else ${deductionLedger.amount} end)` })
    .from(deductionLedger)
    .where(staffIds ? inArray(deductionLedger.staffId, staffIds) : undefined)
    .groupBy(deductionLedger.staffId);
  return new Map(rows.map((r) => [r.staffId, Number(r.balance)]));
}

type LedgerLine = { staffId: string; entry: string; amount: number; weeksJson: string | null; weekStart: string | null; createdAt: string };

async function ledgerLines(db: Db, staffIds: string[]): Promise<LedgerLine[]> {
  if (!staffIds.length) return [];
  return db
    .select({ staffId: deductionLedger.staffId, entry: deductionLedger.entry, amount: deductionLedger.amount, weeksJson: deductionLedger.weeksJson, weekStart: payrolls.weekStart, createdAt: deductionLedger.createdAt })
    .from(deductionLedger)
    .leftJoin(payrolls, eq(payrolls.id, deductionLedger.payrollId))
    .where(inArray(deductionLedger.staffId, staffIds));
}

const openingWeeksOf = (line: LedgerLine | undefined): DeferredWeek[] => (line?.weeksJson ? (JSON.parse(line.weeksJson) as DeferredWeek[]) : []);
const numbered = (weeks: readonly DeferredWeek[]) => weeks.map((w) => ({ ...w, number: weekNumber(w.weekStart) }));

/** The weeks a Therapist still owes and their total. A draft counts as if approved, so its Payslip is right when handed out. */
function deductionsOwed(lines: readonly LedgerLine[], staffId: string, draft?: { weekStart: string; govDeferred: number; govCollected: number }) {
  const weeks: DeferredWeek[] = [];
  let paid = draft?.govCollected ?? 0;
  let unlisted = 0; // an opening balance typed in without picking its weeks
  if (draft?.govDeferred) weeks.push({ weekStart: draft.weekStart, amount: draft.govDeferred });
  for (const l of lines.filter((x) => x.staffId === staffId)) {
    if (l.entry === 'opening') {
      const listed = openingWeeksOf(l);
      const sum = sumOf(listed);
      weeks.push(...listed);
      if (l.amount > sum) unlisted += l.amount - sum;
      else paid += sum - l.amount;
    } else if (l.entry === 'deferred') weeks.push({ weekStart: l.weekStart ?? '', amount: l.amount });
    else paid += l.amount;
  }
  const left = weeksOwed(weeks, paid);
  return { total: sumOf(left) + unlisted, weeks: numbered(left.filter((w) => w.weekStart)) };
}

/**
 * The weeks a paid Year-end Bonus took, oldest first: what was owed just before it was marked paid,
 * less what was still owed after. Its ledger line is written at the moment it is paid (`paidAt`).
 */
function weeksTakenBy(lines: readonly LedgerLine[], staffId: string, paidAt: string) {
  const mine = lines.filter((l) => l.staffId === staffId);
  const before = deductionsOwed(mine.filter((l) => l.createdAt < paidAt), staffId).weeks;
  const after = deductionsOwed(mine.filter((l) => l.createdAt <= paidAt), staffId).weeks;
  return before.filter((w) => !after.some((a) => a.weekStart === w.weekStart && a.amount === w.amount));
}

/** Business Days holding a Pay Week's Payroll back; days before Go-live were never run here. */
async function unclosedDaysIn(db: Db, week: PayWeek) {
  const from = await goLiveDate(db);
  return db
    .select({ date: businessDays.date })
    .from(businessDays)
    .where(and(gte(businessDays.date, week.start > from ? week.start : from), lte(businessDays.date, week.end), isNull(businessDays.closedAt)));
}

/** A Pay Week that starts before Go-live and ends after it has Commission only the owner's records hold. */
const straddles = (week: PayWeek, goLive: string) => week.start < goLive && goLive <= week.end;

/** A Therapist's week as it stands now, from sales, DTR and CAs taken against it. */
async function therapistWeek(db: Db, record: Staff, week: PayWeek, override?: number | null) {
  // Only the days they were a Therapist count (ADR 0011): in the week of a role change the rest belong to the other role.
  const as = weekAs(record, await termsOf(db, record), 'therapist', week);
  const person = as.person;
  const mine = (day: string) => as.days.includes(day);
  const [soldAll, worked, advances, rates, commissionRows, adjustments, relief, balances, floor, before] = await Promise.all([
    db
      .select({ businessDay: sales.businessDay, amount: sales.commissionAmount, regularPrice: sales.regularPrice, setAside: sales.setAside, isHoliday: sales.isHoliday })
      .from(sales)
      .where(and(eq(sales.therapistId, person.id), eq(sales.status, 'paid'), gte(sales.businessDay, week.start), lte(sales.businessDay, week.end))),
    db
      .selectDistinct({ day: dtr.businessDay })
      .from(dtr)
      .where(and(eq(dtr.staffId, person.id), gte(dtr.businessDay, week.start), lte(dtr.businessDay, week.end))),
    db.select().from(cashAdvances).where(and(eq(cashAdvances.staffId, person.id), eq(cashAdvances.againstWeekStart, week.start))),
    contributionRates(db),
    db.select().from(commissionRates),
    adjustmentsFor(db, week.start, [person.id]),
    reliefWeek(db, person, week),
    deductionBalances(db, [person.id]),
    takeHomeFloor(db),
    db.select({ gross: pastTherapistWeeks.gross }).from(pastTherapistWeeks).where(and(eq(pastTherapistWeeks.staffId, person.id), eq(pastTherapistWeeks.weekStart, week.start))).get(),
  ]);
  const sold = soldAll.filter((s) => mine(s.businessDay));
  const taken = advances.reduce((s, a) => s + a.amount, 0);
  // What the Holiday rate added on top of the normal rate, for the Payslip.
  const commissions = sold.map((s) => {
    const rate = s.isHoliday ? commissionRateOn(commissionRows, person.therapistClass ?? 'regular', s.businessDay) : undefined;
    const normal = rate ? Math.round(((s.regularPrice - s.setAside) * rate.normalBp) / 10_000) : s.amount;
    return { businessDay: s.businessDay, amount: s.amount, holidayExtra: Math.max(0, s.amount - normal) };
  });
  const pay = therapistPayroll({
    week,
    commissions,
    daysWorked: worked.map((w) => w.day).filter(mine),
    gov: weeklyDeductions(person, rates, week.end, as.ends),
    cashAdvances: taken,
    adjustments: sumOf(adjustments.get(person.id)),
    relief: relief.filter((d) => mine(d.date)).map((d) => ({ date: d.date, pay: d.total, detail: d })),
    commissionBefore: before?.gross ?? 0,
    // Away for the whole week still owes its Government Deductions; someone who has left or not yet started doesn't.
    // A Therapist term that ended in a role change is not leaving (ADR 0011).
    deferral: {
      balance: balances.get(person.id) ?? 0,
      floor,
      override,
      owesWhenAway: as.days.length > 0 && (person.active || (as.term?.endsOn ?? null) !== null) && (!person.hireDate || person.hireDate <= week.end),
    },
  });
  return { pay, taken, advances };
}

/** The columns a Therapist's Payroll row keeps from a computed week. */
const therapistColumns = ({ days, ...pay }: Awaited<ReturnType<typeof therapistWeek>>['pay']) => ({ ...pay, breakdownJson: JSON.stringify(days) });

/** Keeps a Therapist's draft in step after a Cash Advance or Adjustment changes what room there is for deductions. */
async function refreshDraft(db: Db, row: PayrollRow) {
  if (row.kind !== 'therapist') return;
  const current = await db.select().from(payrolls).where(eq(payrolls.id, row.id)).get();
  if (current?.status !== 'draft') return;
  const person = (await db.select().from(staff).where(eq(staff.id, row.staffId)).get())!;
  const { pay } = await therapistWeek(db, person, weekFrom(row.weekStart), current.govOverride);
  await db.update(payrolls).set(therapistColumns(pay)).where(eq(payrolls.id, row.id));
}

/**
 * The Receptionist's days, or what stops them being worked out: a DTR entry with no clock-out, or paid leave on a
 * day worked or already paid. Days chosen not to be paid pay nothing; approved paid leave pays the daily rate,
 * and a leave day from an earlier week, approved before the leave was, comes first as a day of its own.
 */
async function receptionistDays(db: Db, person: Staff, week: PayWeek, rules: ReceptionistRules, mine: readonly string[], relief: readonly ReceptionistDay[] = []) {
  const [allEntries, hols, days, unpaid, leave] = await Promise.all([
    db
      .select()
      .from(dtr)
      .where(and(eq(dtr.staffId, person.id), gte(dtr.businessDay, week.start), lte(dtr.businessDay, week.end))),
    db.select().from(holidays).where(and(gte(holidays.date, week.start), lte(holidays.date, week.end))),
    db.select().from(businessDays).where(and(gte(businessDays.date, week.start), lte(businessDays.date, week.end))),
    db.select().from(unpaidDays).where(and(eq(unpaidDays.staffId, person.id), gte(unpaidDays.day, week.start), lte(unpaidDays.day, week.end))),
    leaveOnWeek(db, person.id, week.start),
  ]);
  const notPaid = new Map(unpaid.map((u) => [u.day, u.reason]));
  // A day in another role (ADR 0011) pays nothing here, and its time records belong to that role's Payroll.
  for (const date of daysOf(week)) if (!mine.includes(date) && !notPaid.has(date)) notPaid.set(date, OTHER_ROLE);
  const all = allEntries.filter((e) => mine.includes(e.businessDay));
  const entries = all.filter((e) => !notPaid.has(e.businessDay));
  const open = entries.find((e) => !e.clockOut);
  if (open) return { problem: { code: 'dtr_open', message: `${person.displayName} has no clock-out on ${open.businessDay}. Fix the DTR first.` } };
  const onLeave = new Set(leave.map((l) => l.day));
  const worked = all.find((e) => onLeave.has(e.businessDay));
  if (worked) return { problem: { code: 'leave_worked', message: `${person.displayName} has a time record on ${worked.businessDay}, a day of approved paid leave. Cancel that leave under Leave, or correct the time record.` } };
  const holiday = hols.find((h) => h.type === 'regular' && onLeave.has(h.date));
  if (holiday) return { problem: { code: 'leave_holiday', message: `${holiday.date} is a Regular Holiday, which is already paid, and also approved paid leave. Cancel that leave under Leave.` } };
  const leaveDay = (date: string) => onPaidLeave(receptionistDay({ date, holiday: hols.find((h) => h.date === date)?.type ?? null, entries: [], earlyCloseAt: null, dailyRate: person.dailyRate ?? 0, rules }));
  const result: ReceptionistDay[] = daysOf(week).map((date) => {
    const bd = days.find((d) => d.date === date);
    // Approved leave is paid even past the last working day picked for Final pay.
    if (onLeave.has(date)) return leaveDay(date);
    const reason = notPaid.get(date);
    const fromOtherRole = reason === OTHER_ROLE ? relief.find((r) => r.date === date) : undefined;
    if (fromOtherRole) return reliefFromAnotherRole(receptionistDay({ date, holiday: hols.find((h) => h.date === date)?.type ?? null, entries: [], earlyCloseAt: null, dailyRate: person.dailyRate ?? 0, rules }), fromOtherRole);
    if (reason !== undefined) return unpaidDay(receptionistDay({ date, holiday: hols.find((h) => h.date === date)?.type ?? null, entries: [], earlyCloseAt: null, dailyRate: person.dailyRate ?? 0, rules }), reason);
    return receptionistDay({
      date,
      holiday: hols.find((h) => h.date === date)?.type ?? null,
      entries: entries.filter((e) => e.businessDay === date).map((e) => ({ clockIn: new Date(e.clockIn), clockOut: new Date(e.clockOut!) })),
      earlyCloseAt: bd?.earlyCloseStatus === 'recorded' && bd.earlyCloseAt ? new Date(bd.earlyCloseAt) : null,
      dailyRate: person.dailyRate ?? 0,
      rules,
    });
  });
  return { days: [...leave.filter((l) => l.day < week.start).map((l) => leaveDay(l.day)), ...result] };
}

/**
 * A Receptionist's Payroll row for the week as it stands now. A draft being redone keeps its chosen CA
 * Repayment; a new one takes the standing amount. `skip` when someone who has left worked no paid day.
 */
async function receptionistRow(db: Db, record: Staff, week: PayWeek, draft: PayrollRow | undefined, userId: string, keep = false) {
  const terms = await termsOf(db, record);
  const as = weekAs(record, terms, 'receptionist', week);
  const person = as.person;
  const [rules, balances, rates, adjustments, relief] = await Promise.all([
    receptionistRules(db),
    caBalances(db, [person.id]),
    contributionRates(db),
    adjustmentsFor(db, week.start, [person.id]),
    reliefLeftOut(db, record, terms, week, as.days),
  ]);
  const result = await receptionistDays(db, person, week, rules, as.days, relief);
  if (!result.days) return { status: 'problem' as const, ...result.problem };
  if (!keep && !person.active && !result.days.some((d) => d.worked || d.leavePay || d.reliefPay)) {
    // Someone who has left still gets a Payroll for unused leave put on this week.
    const payout = await db.select({ id: leavePayouts.id }).from(leavePayouts).where(and(eq(leavePayouts.staffId, person.id), eq(leavePayouts.weekStart, week.start))).get();
    if (!payout) return { status: 'skip' as const };
  }
  const balance = balances.get(person.id) ?? 0;
  // Cash Advances taken against this week come off in full, as a Therapist's do. Only a balance from before
  // that rule (an opening or older advance) is still repaid by the standing CA Repayment.
  const taken = await advancesAgainst(db, person.id, week.start);
  const older = Math.max(0, balance - taken);
  const olderPart = older > 0 ? (draft ? Math.min(Math.max(0, draft.caDeduction - taken), older) : caRepaymentFor(person.caRepayment, older)) : 0;
  const repayment = Math.min(taken + olderPart, balance);
  const { basic, ...pay } = receptionistPayroll({
    days: result.days,
    gov: weeklyDeductions(person, rates, week.end, as.ends),
    caRepayment: repayment,
    adjustments: sumOf(adjustments.get(person.id)),
  });
  return {
    status: 'ok' as const,
    row: { id: crypto.randomUUID(), weekStart: week.start, staffId: person.id, kind: 'receptionist' as const, ...pay, basic, breakdownJson: JSON.stringify(result.days), generatedAt: nowIso(), generatedBy: userId },
  };
}

/**
 * Works out one person's draft for a Pay Week again, after leave or unused leave on it changed. Returns why it
 * couldn't, or null; with no draft there is nothing to do, since generating the week takes the change in.
 */
export async function refreshDraftFor(db: Db, staffId: string, weekStart: string, userId: string): Promise<{ code: string; message: string } | null> {
  const row = await db.select().from(payrolls).where(and(eq(payrolls.staffId, staffId), eq(payrolls.weekStart, weekStart))).get();
  if (row?.status !== 'draft') return null;
  if (row.kind !== 'receptionist') {
    await refreshDraft(db, row);
    return null;
  }
  const person = (await db.select().from(staff).where(eq(staff.id, staffId)).get())!;
  const result = await receptionistRow(db, person, weekFrom(weekStart), row, userId, true);
  if (result.status === 'problem') return { code: result.code, message: result.message };
  if (result.status === 'ok') {
    const { id: _, generatedAt: _g, generatedBy: _b, ...fields } = result.row;
    await db.update(payrolls).set(fields).where(eq(payrolls.id, row.id));
  }
  return null;
}

/**
 * A Therapist's approved Payroll not yet fully released: while one exists, money for them goes out as a
 * Release on it, not a Cash Advance, which would land on a later week.
 */
async function unreleasedPayroll(db: Db, staffId: string, kind: 'therapist' | 'receptionist' = 'therapist') {
  const row = await db
    .select()
    .from(payrolls)
    .where(and(eq(payrolls.staffId, staffId), eq(payrolls.kind, kind), eq(payrolls.status, 'approved')))
    .orderBy(asc(payrolls.weekStart))
    .get();
  if (!row) return null;
  return { payrollId: row.id, weekStart: row.weekStart, left: Math.max(0, row.net - sumOf((await releasesOf(db, [row.id])).get(row.id))) };
}

/**
 * What a Therapist may take as a Cash Advance: only what they have earned, out of a computed Payroll,
 * i.e. last week's Payroll once it is generated and while it is still a draft, up to its net pay.
 * Before it is generated, or once it is approved, there is nothing to advance from: `open` is false
 * and `reason` says why. The next chance is the following week's Payroll, generated after it ends.
 */
async function therapistCap(db: Db, person: Staff) {
  const week = lastCompletedPayWeek(today(), 'therapist');
  const row = await db.select({ status: payrolls.status }).from(payrolls).where(and(eq(payrolls.staffId, person.id), eq(payrolls.weekStart, week.start))).get();
  if (!row || row.status !== 'draft') {
    const next = payWeekOf(today(), 'therapist');
    return { week, net: 0, taken: 0, cap: 0, open: false, reason: row ? ('approved' as const) : ('not_generated' as const), nextWeek: next.start, nextFrom: shiftWeek(next.start, 1) };
  }
  const { pay, taken } = await therapistWeek(db, person, week);
  const netBefore = pay.net + taken;
  return { week, net: netBefore, taken, cap: cashAdvanceCap(netBefore, taken), open: true, reason: null, nextWeek: null, nextFrom: null };
}

/** The Cash Advances taken against one Pay Week's Payroll. */
async function advancesAgainst(db: Db, staffId: string, weekStart: string) {
  const rows = await db.select({ amount: cashAdvances.amount }).from(cashAdvances).where(and(eq(cashAdvances.staffId, staffId), eq(cashAdvances.againstWeekStart, weekStart)));
  return rows.reduce((s, a) => s + a.amount, 0);
}

/**
 * What a Receptionist may take as a Cash Advance: the same rule as a Therapist's, so no balance runs on.
 * Only out of last week's (Sunday to Saturday) Payroll once it is generated and while it is still a draft,
 * up to its net pay before advances; that Payroll then takes it back in full.
 */
async function receptionistCap(db: Db, person: Staff) {
  const week = lastCompletedPayWeek(today(), 'receptionist');
  const row = await db
    .select({ status: payrolls.status, net: payrolls.net })
    .from(payrolls)
    .where(and(eq(payrolls.staffId, person.id), eq(payrolls.weekStart, week.start), eq(payrolls.kind, 'receptionist')))
    .get();
  if (!row || row.status !== 'draft') {
    const next = payWeekOf(today(), 'receptionist');
    return { week, net: 0, taken: 0, cap: 0, open: false, reason: row ? ('approved' as const) : ('not_generated' as const), nextWeek: next.start, nextFrom: shiftWeek(next.start, 1) };
  }
  const taken = await advancesAgainst(db, person.id, week.start);
  const netBefore = row.net + taken;
  return { week, net: netBefore, taken, cap: cashAdvanceCap(netBefore, taken), open: true, reason: null, nextWeek: null, nextFrom: null };
}

/** A Cash Advance's limit for either kind that takes one. */
const advanceCap = (db: Db, person: Staff, kind: Kind) => (kind === 'receptionist' ? receptionistCap(db, person) : therapistCap(db, person));

function canSee(c: Context<AuthedEnv>, kind: Kind) {
  return can(c.var.user.role, PREPARE[kind]);
}

/** Each Payroll's releases so far, oldest first. */
async function releasesOf(db: Db, payrollIds: string[]) {
  const rows = payrollIds.length
    ? await db
        .select({ id: payrollReleases.id, payrollId: payrollReleases.payrollId, amount: payrollReleases.amount, businessDay: payrollReleases.businessDay, fromShopCash: sql<number>`${payrollReleases.cashTransferId} is not null`, createdAt: payrollReleases.createdAt })
        .from(payrollReleases)
        .where(inArray(payrollReleases.payrollId, payrollIds))
        .orderBy(asc(payrollReleases.createdAt))
    : [];
  const byPayroll = new Map<string, { id: string; amount: number; businessDay: string; fromShopCash: boolean; createdAt: string }[]>();
  for (const { payrollId, ...r } of rows) byPayroll.set(payrollId, [...(byPayroll.get(payrollId) ?? []), { ...r, fromShopCash: !!r.fromShopCash }]);
  return byPayroll;
}

/** Refuses pay from the shop's cash that is more than the Sales Cash the shop should hold, as a Cash Handover is. */
async function shopCashShort(c: Context<AuthedEnv>, amount: number, fromShopCash: boolean, hint = 'If you paid it another way, untick “Paid from shop cash”.') {
  if (!fromShopCash || amount <= 0) return null;
  const now = await salesCashNow(c.var.db);
  if (amount <= now.amount) return null;
  const inShop = `₱${(Math.max(0, now.amount) / 100).toLocaleString('en-PH', { minimumFractionDigits: 2 })}`;
  return fail(c, 409, 'more_than_in_shop', `Only ${inShop} of sales cash should be in the shop. ${hint}`);
}

/**
 * Hands over part or the rest of an approved Payroll's net pay. From the shop's cash it leaves Sales
 * Cash today; once the releases reach net pay the Payroll is Released and its CA deduction repaid.
 */
async function releaseStatements(db: Db, row: PayrollRow, amount: number, fromShopCash: boolean, userId: string) {
  const paid = sumOf((await releasesOf(db, [row.id])).get(row.id));
  const now = nowIso();
  const transferId = fromShopCash && amount > 0 ? crypto.randomUUID() : null;
  const day = transferId ? await currentTransferDay(db) : today();
  const full = paid + amount >= row.net;
  return {
    full,
    statements: [
      auditInsert(db, { actorUserId: userId, action: full ? 'payroll.release' : 'payroll.release_part', entity: 'payroll', entityId: row.id, after: { amount, paidBefore: paid, net: row.net, fromShopCash } }),
      ...(transferId ? [db.insert(cashTransfers).values({ id: transferId, kind: 'payroll', amount, businessDay: day, payrollId: row.id, createdAt: now, createdBy: userId })] : []),
      ...(amount > 0 ? [db.insert(payrollReleases).values({ id: crypto.randomUUID(), payrollId: row.id, amount, businessDay: day, cashTransferId: transferId, createdAt: now, createdBy: userId })] : []),
      ...(full
        ? [
            db.update(payrolls).set({ status: 'released', releasedAt: now, releasedBy: userId }).where(and(eq(payrolls.id, row.id), eq(payrolls.status, 'approved'))),
            ...(row.caDeduction > 0 ? [db.insert(caLedger).values({ id: crypto.randomUUID(), staffId: row.staffId, entry: 'repayment', amount: row.caDeduction, payrollId: row.id, createdAt: now, createdBy: userId })] : []),
          ]
        : []),
    ] as const,
  };
}

type ReleaseRow = typeof payrollReleases.$inferSelect;
/** Takes back a payment that never happened: its cash is in the shop again, and a fully released Payroll is owed again. */
function undoReleaseStatements(db: Db, row: PayrollRow, release: ReleaseRow) {
  return [
    db.delete(payrollReleases).where(eq(payrollReleases.id, release.id)),
    ...(release.cashTransferId ? [db.delete(cashTransfers).where(eq(cashTransfers.id, release.cashTransferId))] : []),
    ...(row.status === 'released'
      ? [
          db.update(payrolls).set({ status: 'approved', releasedAt: null, releasedBy: null }).where(eq(payrolls.id, row.id)),
          db.delete(caLedger).where(and(eq(caLedger.payrollId, row.id), eq(caLedger.entry, 'repayment'))),
        ]
      : []),
  ];
}

type RefundRow = typeof deductionRefunds.$inferSelect;
const refundOut = (r: RefundRow) => ({ weekStart: r.weekStart, bonusYear: r.bonusYear, note: r.note, sss: r.sss, phic: r.phic, pagibig: r.pagibig, total: r.sss + r.phic + r.pagibig, applied: r.applied, cash: r.cash, adjustmentId: r.adjustmentId });

/** The label a Government Deduction Refund's cash carries on the Payslip. */
const REFUND_LABEL = 'Government Deduction Refund';
const pesoText = (n: number) => `${n < 0 ? '-' : ''}₱${(Math.abs(n) / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Refunds cover both kinds of staff, so only someone who approves both sets them: the Super Admin. */
const canRefund = (c: Context<AuthedEnv>) => can(c.var.user.role, 'payroll.therapist.approve') && can(c.var.user.role, 'payroll.receptionist.manage');
const agencyAmount = z.number().int().min(-10_000_000).max(10_000_000);
const refundPlanBody = z.object({
  payoutDate: isoDate,
  ticked: z.array(z.enum(REFUND_STEPS.filter((s) => s.manual).map((s) => s.key) as [string, ...string[]])).max(10),
});
const refundBody = z.object({ staffId: z.string().min(1), weekStart: isoDate.optional(), sss: agencyAmount, phic: agencyAmount, pagibig: agencyAmount, note: z.string().trim().max(300).optional() });
/** Surname first, as the owner reads lists and printouts: "Reyes, Ana Lisa". */
const surnameFirst = (p: { firstName: string; lastName: string }) => `${p.lastName}, ${p.firstName}`;
const bySurname = (a: { firstName: string; lastName: string }, b: { firstName: string; lastName: string }) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName);
/** The year a Therapist's refund is paid with: this year's Year-end Bonus. */
const refundBonusYear = () => Number(today().slice(0, 4));
/** Each Therapist's refund paid with year `y`'s Year-end Bonus, by staff id. */
async function bonusRefunds(db: Db, y: number): Promise<Map<string, number>> {
  const rows = await db.select().from(deductionRefunds).where(eq(deductionRefunds.bonusYear, y));
  return new Map(rows.map((r) => [r.staffId, r.sss + r.phic + r.pagibig]));
}

/** Payrolls with names, days, Adjustments and Payslip lines. Adjustment reasons only `withReasons`. */
const withNames = async (db: Db, rows: PayrollRow[], withReasons = false) => {
  const ids = [...new Set(rows.map((r) => r.staffId))];
  const weeks = [...new Set(rows.map((r) => r.weekStart))];
  const people = ids.length ? await db.select().from(staff).where(inArray(staff.id, ids)) : [];
  const terms = await termsFor(db, people);
  // Deferred Deductions stay owed after a change from Therapist, so they show on the later role's Payslips too (ADR 0011).
  const owing = (staffId: string) => terms.get(staffId)!.some((t) => t.kind === 'therapist');
  const [adjustments, ledger, refunds, releases, payouts] = await Promise.all([
    Promise.all(weeks.map(async (w) => [w, await adjustmentsFor(db, w, ids)] as const)).then((xs) => new Map(xs)),
    ledgerLines(db, ids.filter(owing)),
    ids.length ? db.select().from(deductionRefunds).where(inArray(deductionRefunds.staffId, ids)) : Promise.resolve([]),
    releasesOf(db, rows.filter((r) => r.status !== 'draft').map((r) => r.id)),
    ids.length ? db.select({ adjustmentId: leavePayouts.adjustmentId }).from(leavePayouts).where(inArray(leavePayouts.staffId, ids)) : Promise.resolve([]),
  ]);
  return rows.map(({ breakdownJson, ...r }) => {
    const refund = refunds.find((x) => x.staffId === r.staffId && x.weekStart === r.weekStart);
    const p = people.find((x) => x.id === r.staffId)!;
    const days = JSON.parse(breakdownJson) as (TherapistDay | ReceptionistDay)[];
    const adj = (adjustments.get(r.weekStart)?.get(r.staffId) ?? []).map((a) => ({ id: a.id, label: a.label, amount: a.amount, ...(withReasons ? { reason: a.reason, unusedLeave: payouts.some((p) => p.adjustmentId === a.id) } : {}) }));
    const lines = payLines({ ...(r as unknown as PayrollTotals), govDeferred: r.govDeferred, govCollected: r.govCollected, commissionBefore: r.commissionBefore, kind: r.kind, days, adjustments: sumOf(adj) } as Parameters<typeof payLines>[0]);
    const deferredOwed = r.kind === 'therapist' ? deductionsOwed(ledger, r.staffId, r.status === 'draft' ? r : undefined) : owing(r.staffId) ? deductionsOwed(ledger, r.staffId) : null;
    return {
      ...r,
      displayName: p.displayName,
      fullName: `${p.firstName} ${p.lastName}`,
      // The class they held that week, not today's role.
      therapistClass: asOf(p, termIn(terms.get(p.id)!, r.kind, weekFrom(r.weekStart))).therapistClass,
      days,
      adjustments: adj,
      lines,
      deferredOwed,
      refund: refund ? refundOut(refund) : null,
      // Handed over so far; a Payroll released before part payments existed counts as paid in full.
      releases: releases.get(r.id) ?? [],
      paid: r.status === 'released' && !releases.get(r.id) ? r.net : sumOf(releases.get(r.id)),
    };
  });
};

const adjustmentBody = z.object({
  label: z.string().trim().min(2).max(60),
  /** Signed centavos: negative takes pay off. */
  amount: z
    .number()
    .int()
    .min(-10_000_000)
    .max(10_000_000)
    .refine((n) => n !== 0, 'Enter an amount.'),
  reason: z.string().trim().min(3).max(300),
});

const generateBody = z.object({ kind: z.enum(PAYROLL_KINDS) });
const advanceBody = z.object({
  staffId: z.string().min(1),
  amount: z.number().int().min(100).max(10_000_000),
  fromDrawer: z.boolean().default(true),
  note: z.string().trim().max(200).optional(),
  /** Super Admin only: allow more than the cap. */
  override: z.boolean().default(false),
});

/** Marks a day of a Receptionist's draft as not paid (`reason`) or paid again (null), and recomputes the draft in place. */
async function setUnpaidDay(c: Context<AuthedEnv>, reason: string | null) {
  const db = c.var.db;
  const row = await db.select().from(payrolls).where(eq(payrolls.id, c.req.param('id')!)).get();
  if (!row || !canSee(c, row.kind)) return fail(c, 404, 'not_found', 'Payroll not found.');
  if (row.kind !== 'receptionist') return fail(c, 409, 'not_receptionist', 'Only a Receptionist’s days can be left unpaid.');
  if (!can(c.var.user.role, APPROVE.receptionist)) return fail(c, 403, 'forbidden', 'Only the Super Admin changes which days are paid.');
  if (row.status !== 'draft') return fail(c, 409, 'not_draft', 'Only a draft Payroll can change.');
  const week = weekFrom(row.weekStart);
  const day = c.req.param('day')!;
  if (!daysOf(week).includes(day)) return fail(c, 422, 'invalid_day', 'That day is not in this Pay Week.');
  const person = (await db.select().from(staff).where(eq(staff.id, row.staffId)).get())!;
  if (kindOn(person, await termsOf(db, person), day) !== 'receptionist') return fail(c, 409, 'other_role', `${person.displayName} held another role on ${day}; it is paid on that role’s Payroll.`);
  if ((await leaveOnWeek(db, person.id, week.start)).some((l) => l.day === day)) return fail(c, 409, 'on_leave', `${day} is approved paid leave. To stop paying it, cancel it under Leave.`);
  const before = await db.select().from(unpaidDays).where(and(eq(unpaidDays.staffId, person.id), eq(unpaidDays.day, day))).get();
  await db.batch([
    reason === null
      ? db.delete(unpaidDays).where(and(eq(unpaidDays.staffId, person.id), eq(unpaidDays.day, day)))
      : db
          .insert(unpaidDays)
          .values({ id: crypto.randomUUID(), staffId: person.id, day, reason, createdAt: nowIso(), createdBy: c.var.user.id })
          .onConflictDoUpdate({ target: [unpaidDays.staffId, unpaidDays.day], set: { reason } }),
    auditInsert(db, { actorUserId: c.var.user.id, action: reason === null ? 'payroll.day_paid' : 'payroll.day_unpaid', entity: 'payroll', entityId: row.id, before: before ?? null, after: { day, reason } }),
  ]);
  const problem = await refreshDraftFor(db, person.id, week.start, c.var.user.id);
  if (problem) return fail(c, 409, problem.code, problem.message);
  return c.json({ ok: true });
}

export const payrollRoutes = new Hono<AuthedEnv>()
  .use('/payroll/*', requireAuth)
  .use('/payrolls/*', requireAuth)
  .use('/payroll-releases/*', requireAuth)
  .use('/cash-advances', requireAuth)
  .use('/cash-advances/*', requireAuth)
  .use('/bonuses', requireAuth)
  .use('/bonuses/*', requireAuth)
  .use('/me/*', requireAuth, requireCapability('payroll.view_own'))

  // ------------------------------------------------------------------ My Pay

  /** The logged-in staff member's approved and released Payslips, paid December pay and Cash Advance history. */
  .get('/me/pay', async (c) => {
    const db = c.var.db;
    const person = await db.select().from(staff).where(eq(staff.userId, c.var.user.id)).get();
    if (!person) return c.json({ staff: null, payslips: [], pastPayslips: [], ca: null, bonuses: [] });
    const [slips, ledger, advances, balance, past, paidYears] = await Promise.all([
      db
        // Every role's Payslips: one record per person (ADR 0011).
        .select({ id: payrolls.id, weekStart: payrolls.weekStart, kind: payrolls.kind, status: payrolls.status, net: payrolls.net, releasedAt: payrolls.releasedAt })
        .from(payrolls)
        .where(and(eq(payrolls.staffId, person.id), ne(payrolls.status, 'draft')))
        .orderBy(desc(payrolls.weekStart)),
      db.select().from(caLedger).where(eq(caLedger.staffId, person.id)).orderBy(asc(caLedger.createdAt)),
      db.select().from(cashAdvances).where(eq(cashAdvances.staffId, person.id)),
      caBalance(db, person.id),
      pastPayslipsOf(db, person.id),
      db
        .selectDistinct({ year: bonuses.year })
        .from(bonuses)
        .where(and(eq(bonuses.staffId, person.id), isNotNull(bonuses.paidAt)))
        .orderBy(desc(bonuses.year)),
    ]);
    // Paid December pay only, newest year first, as it was printed: every role's, like the Payslips (ADR 0011).
    const paid = await Promise.all(
      paidYears.map(async ({ year: y }) => {
        const b = await bonusBreakdown(db, y, { yearEnd: true, thirteenth: true, staffId: person.id });
        return { year: y, period: b.yearEnd.period, yearEnd: b.yearEnd.people.filter((p) => p.paidAt), thirteenthMonth: b.thirteenthMonth.people.filter((p) => p.paidAt) };
      }),
    );
    const handed = await releasesOf(db, slips.map((p) => p.id));
    const weekOf = new Map(slips.map((p) => [p.id, p.weekStart]));
    // Oldest first, as she would read a passbook.
    const entries = ledger.map((l) => ({
      id: l.id,
      entry: l.entry,
      amount: l.amount,
      date: advances.find((a) => a.id === l.cashAdvanceId)?.businessDay ?? l.createdAt.slice(0, 10),
      weekStart: l.payrollId ? (weekOf.get(l.payrollId) ?? null) : null,
      note: l.note,
    }));
    const owed = entries.filter((e) => e.entry === 'opening' || e.entry === 'advance').reduce((s, e) => s + e.amount, 0);
    const writtenOff = entries.filter((e) => e.entry === 'write_off').reduce((s, e) => s + e.amount, 0);
    return c.json({
      staff: { displayName: person.displayName, kind: person.kind, dailyRate: person.dailyRate, caRepayment: person.caRepayment },
      // One released before part payments existed has no parts and was paid in full.
      payslips: slips.map((p) => ({ ...p, paid: p.status === 'released' && !handed.get(p.id) ? p.net : sumOf(handed.get(p.id)) })),
      pastPayslips: past,
      ca: { entries, totalTaken: owed, totalRepaid: owed - writtenOff - balance, writtenOff, balance },
      bonuses: paid,
    });
  })

  .get('/me/payslips/:id', async (c) => {
    const db = c.var.db;
    const person = await db.select({ id: staff.id }).from(staff).where(eq(staff.userId, c.var.user.id)).get();
    const row = person
      ? await db
          .select()
          .from(payrolls)
          .where(and(eq(payrolls.id, c.req.param('id')), eq(payrolls.staffId, person.id), ne(payrolls.status, 'draft')))
          .get()
      : undefined;
    if (!row) return fail(c, 404, 'not_found', 'Payslip not found.');
    const [payroll] = await withNames(db, [row]);
    // What they recorded themselves and can still take back: their own payments, until the day is closed.
    const mine = await db
      .select({ id: payrollReleases.id })
      .from(payrollReleases)
      .leftJoin(businessDays, eq(businessDays.date, payrollReleases.businessDay))
      .where(and(eq(payrollReleases.payrollId, row.id), eq(payrollReleases.createdBy, c.var.user.id), isNotNull(payrollReleases.cashTransferId), isNull(businessDays.closedAt)));
    return c.json({ payroll, week: weekFrom(row.weekStart), removable: mine.map((r) => r.id) });
  })

  /**
   * The Receptionist takes their own approved pay from Sales Cash, in full or in part, so it never waits on the
   * owner. Their password again, since the Front Desk screen is often left open.
   */
  .post('/me/payslips/:id/take', zValidator('json', z.object({ amount: z.number().int().min(1).max(10_000_000), password: z.string().min(1).max(200) }), invalidInput), async (c) => {
    const db = c.var.db;
    const { amount, password } = c.req.valid('json');
    const person = await db.select({ id: staff.id }).from(staff).where(eq(staff.userId, c.var.user.id)).get();
    const row = person ? await db.select().from(payrolls).where(and(eq(payrolls.id, c.req.param('id')), eq(payrolls.staffId, person.id), ne(payrolls.status, 'draft'))).get() : undefined;
    if (!row) return fail(c, 404, 'not_found', 'Payslip not found.');
    if (row.status !== 'approved') return fail(c, 409, 'not_approved', 'This pay is already fully released.');
    if (!(await isOwnPassword(db, c.var.user.id, password))) {
      await auditInsert(db, { actorUserId: c.var.user.id, action: 'payroll.take_wrong_password', entity: 'payroll', entityId: row.id });
      return fail(c, 400, 'wrong_password', 'That is not your login password.');
    }
    const left = row.net - sumOf((await releasesOf(db, [row.id])).get(row.id));
    if (amount > left) return fail(c, 409, 'too_much', `Only ${pesoText(left)} of your pay is left.`);
    const short = await shopCashShort(c, amount, true, 'Take part of your pay now and the rest later.');
    if (short) return short;
    const { statements, full } = await releaseStatements(db, row, amount, true, c.var.user.id);
    await db.batch(statements);
    return c.json({ ok: true, released: full, left: left - amount }, 201);
  })

  /** Their own payment recorded by mistake, while its day is open. After that only the Super Admin removes it. */
  .delete('/me/pay-releases/:id', async (c) => {
    const db = c.var.db;
    const person = await db.select({ id: staff.id }).from(staff).where(eq(staff.userId, c.var.user.id)).get();
    const found = person
      ? await db
          .select({ release: payrollReleases, row: payrolls })
          .from(payrollReleases)
          .innerJoin(payrolls, eq(payrolls.id, payrollReleases.payrollId))
          .where(and(eq(payrollReleases.id, c.req.param('id')), eq(payrolls.staffId, person.id)))
          .get()
      : undefined;
    if (!found) return fail(c, 404, 'not_found', 'Payment not found.');
    const { release, row } = found;
    if (release.createdBy !== c.var.user.id || !release.cashTransferId) return fail(c, 403, 'forbidden', 'The owner recorded this payment. Ask them to remove it.');
    const closed = await db.select({ closedAt: businessDays.closedAt }).from(businessDays).where(eq(businessDays.date, release.businessDay)).get();
    if (closed?.closedAt) return fail(c, 409, 'day_closed', 'That day is closed. Ask the owner to remove it.');
    await db.batch([
      auditInsert(db, { actorUserId: c.var.user.id, action: 'payroll.release_undo', entity: 'payroll', entityId: row.id, before: { release } }),
      ...undoReleaseStatements(db, row, release),
    ]);
    return c.json({ ok: true });
  })

  /** A Pay Week: whether it can be generated yet and the Payrolls this user may see. */
  .get('/payroll/weeks/:start', zValidator('param', weekParam, invalidInput), async (c) => {
    const { start } = c.req.valid('param');
    const kinds = weekKindsOf(start).filter((k) => canSee(c, k));
    if (!kinds.length && !PAYROLL_KINDS.some((k) => canSee(c, k))) return fail(c, 403, 'forbidden', 'You do not have access to this.');
    const db = c.var.db;
    const week = weekFrom(start);
    const [rows, unclosed, goLive] = await Promise.all([
      kinds.length ? db.select().from(payrolls).where(and(eq(payrolls.weekStart, week.start), inArray(payrolls.kind, kinds))).orderBy(asc(payrolls.kind)) : Promise.resolve([]),
      unclosedDaysIn(db, week),
      goLiveDate(db),
    ]);
    // Everyone's Commission for the days before Go-live, entered by hand.
    const needsBefore = kinds.includes('therapist') && straddles(week, goLive);
    const beforeGoLive = needsBefore
      ? (
          await db
            .select({ staffId: staff.id, displayName: staff.displayName, amount: pastTherapistWeeks.gross })
            .from(staff)
            .leftJoin(pastTherapistWeeks, and(eq(pastTherapistWeeks.staffId, staff.id), eq(pastTherapistWeeks.weekStart, week.start)))
            .where(and(eq(staff.kind, 'therapist'), eq(staff.isOnCall, false), eq(staff.active, true)))
            .orderBy(asc(staff.displayName))
        ).map((p) => ({ ...p, amount: p.amount ?? null }))
      : null;
    const list = await withNames(db, rows, can(c.var.user.role, 'payroll.therapist.approve'));
    list.sort((a, b) => a.kind.localeCompare(b.kind) || a.displayName.localeCompare(b.displayName));
    // A Pay Week from before Go-live exists only in the owner's records.
    const fromRecords =
      kinds.includes('therapist') && !rows.length && week.start < payWeekOf(goLive, 'therapist').start
        ? await db
            .select({ staffId: staff.id, displayName: staff.displayName, gross: pastTherapistWeeks.gross, daysWorked: pastTherapistWeeks.daysWorked, net: pastTherapistWeeks.net })
            .from(pastTherapistWeeks)
            .innerJoin(staff, eq(staff.id, pastTherapistWeeks.staffId))
            .where(eq(pastTherapistWeeks.weekStart, week.start))
            .orderBy(asc(staff.displayName))
        : [];
    // Final pay: a Receptionist who has left and clocked in this week, before the week is over. Super Admin only.
    const finalPay =
      kinds.includes('receptionist') && can(c.var.user.role, APPROVE.receptionist) && today() <= week.end
        ? (
            await db
              .select({ staffId: staff.id, displayName: staff.displayName, lastWorked: sql<string>`max(${dtr.businessDay})` })
              .from(staff)
              .innerJoin(dtr, and(eq(dtr.staffId, staff.id), gte(dtr.businessDay, week.start), lte(dtr.businessDay, week.end)))
              .where(and(eq(staff.kind, 'receptionist'), eq(staff.active, false)))
              .groupBy(staff.id, staff.displayName)
          ).filter((p) => !rows.some((r) => r.staffId === p.staffId && r.status !== 'draft'))
        : [];
    return c.json({ week, ended: today() > week.end, unclosedDays: unclosed.map((d) => d.date), kinds, beforeGoLive, fromRecords, finalPay, payrolls: list.map(({ days: _, ...r }) => r) });
  })

  /** A Therapist's Commission for the Pay Week's days before Go-live, from the owner's report. */
  .put(
    '/payroll/weeks/:start/before-go-live',
    zValidator('param', weekParam, invalidInput),
    zValidator('json', z.object({ staffId: z.string().min(1), amount: centavos, daysWorked: z.number().int().min(0).max(7).default(0) }), invalidInput),
    async (c) => {
      if (!canSee(c, 'therapist')) return fail(c, 403, 'forbidden', 'You do not have access to this.');
      const db = c.var.db;
      const week = weekFrom(c.req.valid('param').start);
      if (!straddles(week, await goLiveDate(db))) return fail(c, 409, 'not_first_week', 'Only the week of go-live has Commission from before it.');
      const { staffId, amount, daysWorked } = c.req.valid('json');
      const fixed = await db.select({ status: payrolls.status }).from(payrolls).where(and(eq(payrolls.staffId, staffId), eq(payrolls.weekStart, week.start))).get();
      if (fixed && fixed.status !== 'draft') return fail(c, 409, 'not_draft', 'This Payroll is already approved.');
      await db.batch([
        auditInsert(db, { actorUserId: c.var.user.id, action: 'payroll.before_go_live', entity: 'staff', entityId: staffId, after: { week: week.start, amount } }),
        db
          .insert(pastTherapistWeeks)
          .values({ id: crypto.randomUUID(), weekStart: week.start, staffId, gross: amount, daysWorked, net: amount, createdAt: nowIso() })
          .onConflictDoUpdate({ target: [pastTherapistWeeks.weekStart, pastTherapistWeeks.staffId], set: { gross: amount, daysWorked, net: amount } }),
      ]);
      return c.json({ ok: true });
    },
  )

  /**
   * Final pay: a Receptionist who has left is paid before the Pay Week is over. The days after her last
   * working day are recorded as not paid, so they stay unpaid when the week is generated again.
   */
  .post(
    '/payroll/weeks/:start/final-pay',
    zValidator('param', weekParam, invalidInput),
    zValidator('json', z.object({ staffId: z.string().min(1), lastDay: isoDate }), invalidInput),
    async (c) => {
      if (!can(c.var.user.role, APPROVE.receptionist)) return fail(c, 403, 'forbidden', 'Only the Super Admin prepares Final pay.');
      const db = c.var.db;
      const week = weekFrom(c.req.valid('param').start);
      const { staffId, lastDay } = c.req.valid('json');
      if (!weekKindsOf(week.start).includes('receptionist')) return fail(c, 409, 'wrong_week', 'The Receptionist’s Pay Week starts on a Sunday.');
      if (today() > week.end) return fail(c, 409, 'week_over', 'This Pay Week is over: use Generate payroll.');
      const person = await db.select().from(staff).where(eq(staff.id, staffId)).get();
      if (!person || person.kind !== 'receptionist') return fail(c, 404, 'not_found', 'Receptionist not found.');
      if (person.active) return fail(c, 409, 'still_active', `Deactivate ${person.displayName} in Settings → Staff first: Final pay is for someone who has left.`);
      if (lastDay < week.start || lastDay > week.end || lastDay > today()) return fail(c, 422, 'invalid_day', 'The last working day must be in this Pay Week, and not after today.');
      const unclosed = (await unclosedDaysIn(db, week)).filter((d) => d.date <= lastDay);
      if (unclosed[0]) return fail(c, 409, 'day_open', `The Business Day of ${unclosed[0].date} is not closed yet. Close it first.`);
      const current = await db.select().from(payrolls).where(and(eq(payrolls.weekStart, week.start), eq(payrolls.staffId, person.id))).get();
      if (current && current.status !== 'draft') return fail(c, 409, 'not_draft', 'This week’s Payroll is already approved.');

      const now = nowIso();
      const after = daysOf(week).filter((d) => d > lastDay);
      for (const day of after) {
        await db
          .insert(unpaidDays)
          .values({ id: crypto.randomUUID(), staffId: person.id, day, reason: 'After the last working day', createdAt: now, createdBy: c.var.user.id })
          .onConflictDoNothing();
      }
      const result = await receptionistRow(db, person, week, current, c.var.user.id);
      if (result.status === 'problem') return fail(c, 409, result.code, result.message);
      if (result.status !== 'ok') return fail(c, 409, 'nothing_to_pay', `${person.displayName} has no paid day this week.`);
      await db.batch([
        auditInsert(db, { actorUserId: c.var.user.id, action: 'payroll.final_pay', entity: 'payroll', entityId: result.row.id, after: { staffId: person.id, week: week.start, lastDay, net: result.row.net } }),
        ...(current ? [db.delete(payrolls).where(eq(payrolls.id, current.id))] : []),
        db.insert(payrolls).values(result.row),
      ]);
      return c.json({ id: result.row.id }, 201);
    },
  )

  /** Don't pay this day / pay it again, on a Receptionist's draft. The Super Admin only. */
  .put(
    '/payrolls/:id/unpaid-days/:day',
    zValidator('json', z.object({ reason: z.string().trim().min(3, 'Give a short reason.').max(200) }), invalidInput),
    async (c) => setUnpaidDay(c, c.req.valid('json').reason),
  )
  .delete('/payrolls/:id/unpaid-days/:day', async (c) => setUnpaidDay(c, null))

  /** (Re)computes the week's drafts. Approved and released Payrolls are left alone. */
  .post('/payroll/weeks/:start/generate', zValidator('param', weekParam, invalidInput), zValidator('json', generateBody, invalidInput), async (c) => {
    const { kind } = c.req.valid('json');
    if (!canSee(c, kind)) return fail(c, 403, 'forbidden', 'You do not have access to this.');
    const db = c.var.db;
    const week = weekFrom(c.req.valid('param').start);
    if (!weekKindsOf(week.start).includes(kind)) return fail(c, 409, 'wrong_week', kind === 'therapist' ? 'A Therapist’s Pay Week starts on a Monday.' : 'This Pay Week starts on a Sunday.');
    if (today() <= week.end) return fail(c, 409, 'week_not_over', 'This Pay Week has not ended yet.');
    const [unclosed] = await unclosedDaysIn(db, week);
    if (unclosed) return fail(c, 409, 'day_open', `The Business Day of ${unclosed.date} is not closed yet. Close it first.`);

    const [everyone, existing] = await Promise.all([
      db.select().from(staff),
      db.select().from(payrolls).where(and(eq(payrolls.weekStart, week.start), eq(payrolls.kind, kind))),
    ]);
    // Whoever held this role on a day of the week, on that role's pay terms (ADR 0011).
    const terms = await termsFor(db, everyone);
    const people = everyone
      .map((p) => weekAs(p, terms.get(p.id)!, kind, week))
      .filter((a) => a.term && (kind === 'therapist' ? !a.person.isOnCall : kind === 'reliever' ? a.person.reliefPay === 'weekly' : true))
      .map((a) => a.person);
    const fixed = new Set(existing.filter((p) => p.status !== 'draft').map((p) => p.staffId));
    const now = nowIso();
    const rows: (typeof payrolls.$inferInsert)[] = [];

    if (kind === 'reliever') {
      // Outside Relievers on long cover: Relief pay only, no Government Deductions or CAs.
      const adjustments = await adjustmentsFor(db, week.start);
      for (const person of people.filter((p) => !fixed.has(p.id))) {
        const days = await reliefWeek(db, person, week);
        if (!days.length) continue;
        const { basic, ...pay } = receptionistPayroll({ days, gov: { sss: 0, phic: 0, pagibig: 0 }, caRepayment: 0, adjustments: sumOf(adjustments.get(person.id)) });
        rows.push({ id: crypto.randomUUID(), weekStart: week.start, staffId: person.id, kind, ...pay, basic, breakdownJson: JSON.stringify(days), generatedAt: now, generatedBy: c.var.user.id });
      }
    } else if (kind === 'therapist') {
      for (const person of people.filter((p) => !fixed.has(p.id))) {
        // A draft keeps the Super Admin's own deduction figure.
        const draft = existing.find((p) => p.staffId === person.id);
        const { pay, taken } = await therapistWeek(db, person, week, draft?.govOverride);
        if (!pay.gross && !taken && pay.govSss === 0) continue; // nothing happened this week
        rows.push({ id: crypto.randomUUID(), weekStart: week.start, staffId: person.id, kind, ...therapistColumns(pay), govAgreed: draft?.govAgreed ?? false, generatedAt: now, generatedBy: c.var.user.id });
      }
    } else {
      for (const person of people.filter((p) => !fixed.has(p.id))) {
        const result = await receptionistRow(db, person, week, existing.find((p) => p.staffId === person.id), c.var.user.id);
        if (result.status === 'problem') return fail(c, 409, result.code, result.message);
        if (result.status === 'ok') rows.push({ ...result.row, generatedAt: now });
      }
    }

    await db.batch([
      auditInsert(db, { actorUserId: c.var.user.id, action: 'payroll.generate', entity: 'pay_week', entityId: `${week.start}:${kind}`, after: { count: rows.length } }),
      db.delete(payrolls).where(and(eq(payrolls.weekStart, week.start), eq(payrolls.kind, kind), eq(payrolls.status, 'draft'))),
      ...rows.map((r) => db.insert(payrolls).values(r)),
    ]);
    return c.json({ generated: rows.length });
  })

  .get('/payrolls/:id', async (c) => {
    const db = c.var.db;
    const row = await db.select().from(payrolls).where(eq(payrolls.id, c.req.param('id'))).get();
    if (!row || !canSee(c, row.kind)) return fail(c, 404, 'not_found', 'Payroll not found.');
    const [payroll] = await withNames(db, [row], can(c.var.user.role, APPROVE[row.kind]));
    const advances =
      row.kind === 'therapist' || row.kind === 'receptionist'
        ? await db.select().from(cashAdvances).where(and(eq(cashAdvances.staffId, row.staffId), eq(cashAdvances.againstWeekStart, row.weekStart))).orderBy(asc(cashAdvances.createdAt))
        : [];
    const deferred = row.kind === 'therapist' ? ((await deductionBalances(db, [row.staffId])).get(row.staffId) ?? 0) : 0;
    return c.json({ payroll, advances, caBalance: await caBalance(db, row.staffId), deductionBalance: deferred, week: weekFrom(row.weekStart) });
  })

  /** The Receptionist's CA repayment for this week, chosen by the Super Admin. */
  .put('/payrolls/:id/ca-repayment', zValidator('json', z.object({ amount: centavos }), invalidInput), async (c) => {
    const db = c.var.db;
    const row = await db.select().from(payrolls).where(eq(payrolls.id, c.req.param('id'))).get();
    if (!row || !canSee(c, row.kind)) return fail(c, 404, 'not_found', 'Payroll not found.');
    if (row.kind !== 'receptionist') return fail(c, 409, 'not_receptionist', 'Therapist CAs are deducted in full.');
    if (row.status !== 'draft') return fail(c, 409, 'not_draft', 'Only a draft Payroll can change.');
    const { amount } = c.req.valid('json');
    const balance = await caBalance(db, row.staffId);
    if (amount > balance) return fail(c, 400, 'above_balance', 'That is more than the CA balance.');
    const taken = await advancesAgainst(db, row.staffId, row.weekStart);
    if (amount < taken) return fail(c, 400, 'below_advances', `This week’s Cash Advances (₱${(taken / 100).toFixed(2)}) come off in full.`);
    const net = row.net + row.caDeduction - amount;
    await db.batch([
      db.update(payrolls).set({ caDeduction: amount, net }).where(eq(payrolls.id, row.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'payroll.ca_repayment', entity: 'payroll', entityId: row.id, before: { caDeduction: row.caDeduction }, after: { caDeduction: amount } }),
    ]);
    return c.json({ ok: true, net });
  })

  /** The Super Admin's own figure for this Payroll's Government Deductions; null goes back to the Take-home Floor. `agreed`: the Therapist agreed to it. */
  .put('/payrolls/:id/deductions', zValidator('json', z.object({ amount: centavos.nullable(), agreed: z.boolean().default(false) }), invalidInput), async (c) => {
    const db = c.var.db;
    const row = await db.select().from(payrolls).where(eq(payrolls.id, c.req.param('id'))).get();
    if (!row || !canSee(c, row.kind)) return fail(c, 404, 'not_found', 'Payroll not found.');
    if (!can(c.var.user.role, APPROVE[row.kind])) return fail(c, 403, 'forbidden', 'Only the Super Admin can change this.');
    if (row.kind !== 'therapist') return fail(c, 409, 'not_therapist', 'Only a Therapist’s Payroll has Deferred Deductions.');
    if (row.status !== 'draft') return fail(c, 409, 'not_draft', 'Only a draft Payroll can change.');
    const person = (await db.select().from(staff).where(eq(staff.id, row.staffId)).get())!;
    const { amount, agreed } = c.req.valid('json');
    const govAgreed = agreed && amount !== null;
    const { pay } = await therapistWeek(db, person, weekFrom(row.weekStart), amount);
    await db.batch([
      db.update(payrolls).set({ ...therapistColumns(pay), govAgreed }).where(eq(payrolls.id, row.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'payroll.deductions', entity: 'payroll', entityId: row.id, before: { govOverride: row.govOverride }, after: { govOverride: amount, govAgreed } }),
    ]);
    return c.json({ ok: true, net: pay.net });
  })

  /** Adds an Adjustment to a draft; the Super Admin only. */
  .post('/payrolls/:id/adjustments', zValidator('json', adjustmentBody, invalidInput), async (c) => {
    const db = c.var.db;
    const row = await db.select().from(payrolls).where(eq(payrolls.id, c.req.param('id'))).get();
    if (!row || !canSee(c, row.kind)) return fail(c, 404, 'not_found', 'Payroll not found.');
    if (!can(c.var.user.role, APPROVE[row.kind])) return fail(c, 403, 'forbidden', 'Only the Super Admin adds Adjustments.');
    if (row.status !== 'draft') return fail(c, 409, 'not_draft', 'Only a draft Payroll can change.');
    const input = c.req.valid('json');
    const id = crypto.randomUUID();
    const adjustment = { id, weekStart: row.weekStart, staffId: row.staffId, ...input, createdAt: nowIso(), createdBy: c.var.user.id };
    await db.batch([
      db.insert(payrollAdjustments).values(adjustment),
      db.update(payrolls).set({ gross: row.gross + input.amount, net: row.net + input.amount }).where(eq(payrolls.id, row.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'payroll.adjustment.add', entity: 'payroll', entityId: row.id, after: adjustment, reason: input.reason }),
    ]);
    await refreshDraft(db, row);
    return c.json({ id }, 201);
  })

  .delete('/payrolls/:id/adjustments/:adjustmentId', async (c) => {
    const db = c.var.db;
    const row = await db.select().from(payrolls).where(eq(payrolls.id, c.req.param('id'))).get();
    if (!row || !canSee(c, row.kind)) return fail(c, 404, 'not_found', 'Payroll not found.');
    if (!can(c.var.user.role, APPROVE[row.kind])) return fail(c, 403, 'forbidden', 'Only the Super Admin removes Adjustments.');
    if (row.status !== 'draft') return fail(c, 409, 'not_draft', 'Only a draft Payroll can change.');
    const adj = await db
      .select()
      .from(payrollAdjustments)
      .where(and(eq(payrollAdjustments.id, c.req.param('adjustmentId')), eq(payrollAdjustments.weekStart, row.weekStart), eq(payrollAdjustments.staffId, row.staffId)))
      .get();
    if (!adj) return fail(c, 404, 'not_found', 'Adjustment not found.');
    const refund = await db.select({ id: deductionRefunds.id }).from(deductionRefunds).where(eq(deductionRefunds.adjustmentId, adj.id)).get();
    if (refund) return fail(c, 409, 'refund', 'This is a Government Deduction Refund. Remove it on the Deferred Deductions page.');
    const payout = await db.select({ id: leavePayouts.id }).from(leavePayouts).where(eq(leavePayouts.adjustmentId, adj.id)).get();
    if (payout) return fail(c, 409, 'leave_payout', 'This is unused Service Incentive Leave. Take it off on the Leave page.');
    await db.batch([
      db.delete(payrollAdjustments).where(eq(payrollAdjustments.id, adj.id)),
      db.update(payrolls).set({ gross: row.gross - adj.amount, net: row.net - adj.amount }).where(eq(payrolls.id, row.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'payroll.adjustment.remove', entity: 'payroll', entityId: row.id, before: adj }),
    ]);
    await refreshDraft(db, row);
    return c.json({ ok: true });
  })

  .post('/payrolls/:id/approve', async (c) => {
    const db = c.var.db;
    const row = await db.select().from(payrolls).where(eq(payrolls.id, c.req.param('id'))).get();
    if (!row || !canSee(c, row.kind)) return fail(c, 404, 'not_found', 'Payroll not found.');
    if (!can(c.var.user.role, APPROVE[row.kind])) return fail(c, 403, 'forbidden', 'Only the Super Admin approves Payroll.');
    if (row.status !== 'draft') return fail(c, 409, 'not_draft', 'This Payroll is already approved.');
    const set = { status: 'approved' as const, approvedAt: nowIso(), approvedBy: c.var.user.id };
    const ledger: (typeof deductionLedger.$inferInsert)[] = [];
    if (row.kind === 'receptionist') {
      // Leave approved or cancelled since: the draft must pay exactly the leave on this week.
      const onSlip = (JSON.parse(row.breakdownJson) as ReceptionistDay[]).filter((d) => d.leavePay !== undefined).map((d) => d.date);
      const leave = (await leaveOnWeek(db, row.staffId, row.weekStart)).map((l) => l.day);
      if (onSlip.join() !== leave.join()) return fail(c, 409, 'stale', 'Paid leave on this week has changed. Generate the payroll again first.');
    }
    if (row.kind === 'therapist') {
      const person = (await db.select().from(staff).where(eq(staff.id, row.staffId)).get())!;
      const week = weekFrom(row.weekStart);
      if (straddles(week, await goLiveDate(db))) {
        const entered = await db.select({ id: pastTherapistWeeks.id }).from(pastTherapistWeeks).where(and(eq(pastTherapistWeeks.staffId, row.staffId), eq(pastTherapistWeeks.weekStart, week.start))).get();
        if (!entered) return fail(c, 409, 'before_go_live_missing', `Enter ${person.displayName}’s Commission from before go-live first.`);
      }
      // Another week approved since, or a late change: the figures must be current before they count.
      const { pay } = await therapistWeek(db, person, week, row.govOverride);
      if (pay.net !== row.net) return fail(c, 409, 'stale', `${person.displayName}’s figures have changed. Recompute the drafts first.`);
      const entry = (kind: 'deferred' | 'collected', amount: number) => ledger.push({ id: crypto.randomUUID(), staffId: row.staffId, entry: kind, amount, payrollId: row.id, createdAt: set.approvedAt, createdBy: c.var.user.id });
      if (row.govDeferred) entry('deferred', row.govDeferred);
      if (row.govCollected) entry('collected', row.govCollected);
    }
    await db.batch([
      db.update(payrolls).set(set).where(eq(payrolls.id, row.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'payroll.approve', entity: 'payroll', entityId: row.id, after: { net: row.net } }),
      ...ledger.map((l) => db.insert(deductionLedger).values(l)),
    ]);
    return c.json({ ok: true });
  })

  /** Back to draft, e.g. to regenerate after a correction. */
  .post('/payrolls/:id/unapprove', zValidator('json', z.object({ reason: z.string().trim().min(3).max(300) }), invalidInput), async (c) => {
    const db = c.var.db;
    const row = await db.select().from(payrolls).where(eq(payrolls.id, c.req.param('id'))).get();
    if (!row || !canSee(c, row.kind)) return fail(c, 404, 'not_found', 'Payroll not found.');
    if (!can(c.var.user.role, APPROVE[row.kind])) return fail(c, 403, 'forbidden', 'Only the Super Admin approves Payroll.');
    if (row.status !== 'approved') return fail(c, 409, 'not_approved', 'Only an approved, unreleased Payroll can go back to draft.');
    if ((await releasesOf(db, [row.id])).get(row.id)) return fail(c, 409, 'part_paid', 'Part of this pay was already handed over, so it can’t go back to draft.');
    await db.batch([
      db.update(payrolls).set({ status: 'draft', approvedAt: null, approvedBy: null }).where(eq(payrolls.id, row.id)),
      db.delete(deductionLedger).where(eq(deductionLedger.payrollId, row.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'payroll.unapprove', entity: 'payroll', entityId: row.id, reason: c.req.valid('json').reason }),
    ]);
    return c.json({ ok: true });
  })

  /** Paid in full: hands over whatever is left of net pay, by default from Sales Cash at the shop. The CA deduction is now repaid. */
  .post('/payrolls/:id/release', zValidator('json', z.object({ fromShopCash: z.boolean().default(true) }).default({ fromShopCash: true }), invalidInput), async (c) => {
    const db = c.var.db;
    const { fromShopCash } = c.req.valid('json');
    const row = await db.select().from(payrolls).where(eq(payrolls.id, c.req.param('id'))).get();
    if (!row || !canSee(c, row.kind)) return fail(c, 404, 'not_found', 'Payroll not found.');
    if (row.status !== 'approved') return fail(c, 409, 'not_approved', row.status === 'draft' ? 'The Super Admin must approve this Payroll first.' : 'Already released.');
    const paid = sumOf((await releasesOf(db, [row.id])).get(row.id));
    const short = await shopCashShort(c, row.net - paid, fromShopCash);
    if (short) return short;
    const { statements } = await releaseStatements(db, row, Math.max(0, row.net - paid), fromShopCash, c.var.user.id);
    await db.batch(statements);
    return c.json({ ok: true });
  })

  /** Part of the pay handed over now, the rest later; the last part releases the Payroll. */
  .post(
    '/payrolls/:id/releases',
    zValidator('json', z.object({ amount: z.number().int().min(1).max(10_000_000), fromShopCash: z.boolean().default(true) }), invalidInput),
    async (c) => {
      const db = c.var.db;
      const { amount, fromShopCash } = c.req.valid('json');
      const row = await db.select().from(payrolls).where(eq(payrolls.id, c.req.param('id'))).get();
      if (!row || !canSee(c, row.kind)) return fail(c, 404, 'not_found', 'Payroll not found.');
      if (row.status !== 'approved') return fail(c, 409, 'not_approved', row.status === 'draft' ? 'The Super Admin must approve this Payroll first.' : 'Already released.');
      const left = row.net - sumOf((await releasesOf(db, [row.id])).get(row.id));
      if (amount > left) return fail(c, 409, 'too_much', `Only ₱${(left / 100).toLocaleString('en-PH', { minimumFractionDigits: 2 })} is left to hand over.`);
      const short = await shopCashShort(c, amount, fromShopCash);
      if (short) return short;
      const { statements, full } = await releaseStatements(db, row, amount, fromShopCash, c.var.user.id);
      await db.batch(statements);
      return c.json({ ok: true, released: full, left: left - amount }, 201);
    },
  )

  /**
   * Super Admin: a release recorded as paid from the shop's cash was really paid another way. Sales Cash
   * gets it back; on a closed day the expected cash and variance follow, and the count stays.
   */
  .post(
    '/payroll-releases/:id/not-from-shop',
    requireCapability('day.reopen'),
    zValidator('json', correctionBody({}), invalidInput),
    async (c) => {
      const db = c.var.db;
      const release = await db.select().from(payrollReleases).where(eq(payrollReleases.id, c.req.param('id'))).get();
      if (!release) return fail(c, 404, 'not_found', 'Release not found.');
      if (!release.cashTransferId) return fail(c, 409, 'not_from_shop', 'This release is already recorded as not from the shop’s cash.');
      const transfer = await db.select().from(cashTransfers).where(eq(cashTransfers.id, release.cashTransferId)).get();
      return applyCorrection(c, c.req.valid('json'), {
        businessDay: transfer?.businessDay ?? release.businessDay,
        move: { cash: transfer ? release.amount : 0, gcash: 0 },
        statements: [
          db.update(payrollReleases).set({ cashTransferId: null }).where(eq(payrollReleases.id, release.id)),
          ...(transfer ? [db.delete(cashTransfers).where(eq(cashTransfers.id, transfer.id))] : []),
        ],
        audit: { action: 'payroll.release_not_from_shop', entity: 'payroll', entityId: release.payrollId, before: { release, transfer }, after: { cashTransferId: null } },
      });
    },
  )

  /** Super Admin: takes out a payment that never happened or had the wrong amount, on a closed day too; that pay is owed again. */
  .post('/payroll-releases/:id/remove', requireCapability('day.reopen'), zValidator('json', correctionBody({}), invalidInput), async (c) => {
    const db = c.var.db;
    const found = await db
      .select({ release: payrollReleases, row: payrolls, transfer: cashTransfers })
      .from(payrollReleases)
      .innerJoin(payrolls, eq(payrolls.id, payrollReleases.payrollId))
      .leftJoin(cashTransfers, eq(cashTransfers.id, payrollReleases.cashTransferId))
      .where(eq(payrollReleases.id, c.req.param('id')))
      .get();
    if (!found) return fail(c, 404, 'not_found', 'Release not found.');
    const { release, row, transfer } = found;
    return applyCorrection(c, c.req.valid('json'), {
      businessDay: transfer?.businessDay ?? release.businessDay,
      move: { cash: transfer ? release.amount : 0, gcash: 0 },
      statements: undoReleaseStatements(db, row, release),
      audit: { action: 'payroll.release_remove', entity: 'payroll', entityId: row.id, before: { release, transfer } },
    });
  })

  // ------------------------------------------------------------ Cash Advances

  /** What everyone this user handles owes, and for Therapists how much more they may take. */
  .get('/cash-advances/balances', async (c) => {
    const kinds = PAYROLL_KINDS.filter((k) => can(c.var.user.role, ADVANCE[k]));
    if (!kinds.length) return fail(c, 403, 'forbidden', 'You do not have access to this.');
    const db = c.var.db;
    const people = (await db.select().from(staff).where(eq(staff.isOnCall, false)).orderBy(asc(staff.displayName))).filter((p) => p.kind !== 'reliever' && kinds.includes(kindOf(p)));
    const balances = await caBalances(db);
    const recorded = await db.select().from(pastPayslips).where(isNotNull(pastPayslips.caBalance)).orderBy(desc(pastPayslips.weekStart));
    const out = [];
    for (const p of people) {
      const balance = balances.get(p.id) ?? 0;
      if (!p.active && !balance) continue;
      out.push({
        staffId: p.id,
        displayName: p.displayName,
        kind: kindOf(p),
        balance,
        active: p.active,
        ...(kindOf(p) === 'therapist'
          ? { cap: await therapistCap(db, p), unreleased: await unreleasedPayroll(db, p.id) }
          : {
              cap: await receptionistCap(db, p),
              unreleased: await unreleasedPayroll(db, p.id, 'receptionist'),
              caRepayment: p.caRepayment,
              suggestedOpening: recorded.find((r) => r.staffId === p.id)?.caBalance ?? null,
            }),
      });
    }
    return c.json({ balances: out });
  })

  .get('/cash-advances', zValidator('query', z.object({ staffId: z.string().min(1) }), invalidInput), async (c) => {
    const db = c.var.db;
    const person = await db.select().from(staff).where(eq(staff.id, c.req.valid('query').staffId)).get();
    if (!person || !can(c.var.user.role, ADVANCE[kindOf(person)])) return fail(c, 404, 'not_found', 'Staff not found.');
    const ledger = await db.select().from(caLedger).where(eq(caLedger.staffId, person.id)).orderBy(desc(caLedger.createdAt)).limit(100);
    const advances = await db.select().from(cashAdvances).where(eq(cashAdvances.staffId, person.id)).orderBy(desc(cashAdvances.createdAt)).limit(100);
    return c.json({ ledger, advances, balance: await caBalance(db, person.id) });
  })

  .post('/cash-advances', zValidator('json', advanceBody, invalidInput), async (c) => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const person = await db.select().from(staff).where(eq(staff.id, input.staffId)).get();
    if (!person?.active) return fail(c, 404, 'not_found', 'Staff not found.');
    const kind = kindOf(person);
    if (!can(c.var.user.role, ADVANCE[kind])) return fail(c, 403, 'forbidden', 'You do not have access to this.');
    if (person.isOnCall) return fail(c, 409, 'on_call', 'On-call Therapists are paid daily and cannot take a Cash Advance.');
    if (person.kind === 'reliever') return fail(c, 409, 'reliever', 'Outside Relievers cannot take a Cash Advance.');

    let against: string | null = null;
    let overrideBy: string | null = null;
    if (kind === 'therapist' || kind === 'receptionist') {
      const held = await unreleasedPayroll(db, person.id, kind);
      if (held) {
        return fail(
          c,
          409,
          'payroll_unreleased',
          `${person.displayName}’s payroll for the week of ${held.weekStart} is approved but not fully released (₱${(held.left / 100).toLocaleString('en-PH', { minimumFractionDigits: 2 })} to go). Use Hand over part on that payroll; Cash Advances open again once it is fully released.`,
        );
      }
      const cap = await advanceCap(db, person, kind);
      if (!cap.open) {
        return fail(
          c,
          409,
          'no_payroll',
          cap.reason === 'not_generated'
            ? `Generate the payroll for the week of ${cap.week.start} first: a Cash Advance only comes out of what ${person.displayName} has earned on a computed payroll.`
            : `${person.displayName}’s payroll for the week of ${cap.week.start} is already approved. The next Cash Advance comes out of the payroll for the week of ${cap.nextWeek}, once it is generated (from ${cap.nextFrom}).`,
        );
      }
      against = cap.week.start;
      if (input.amount > cap.cap) {
        if (!input.override || !can(c.var.user.role, 'cash_advance.override')) {
          return fail(c, 409, 'above_cap', `${person.displayName} can take at most ₱${(cap.cap / 100).toFixed(2)} now.`);
        }
        overrideBy = c.var.user.id;
      }
    }

    const day = today();
    if (input.fromDrawer) {
      const blocked = await openDayFor(c, day);
      if (blocked) return blocked;
    }
    const id = crypto.randomUUID();
    const cashOutId = input.fromDrawer ? crypto.randomUUID() : null;
    const now = nowIso();
    const draft = against
      ? await db.select().from(payrolls).where(and(eq(payrolls.staffId, person.id), eq(payrolls.weekStart, against), eq(payrolls.status, 'draft'))).get()
      : undefined;
    const row = { id, staffId: person.id, amount: input.amount, businessDay: day, againstWeekStart: against, cashOutId, overrideBy, note: input.note || null, createdAt: now, createdBy: c.var.user.id };
    await db.batch([
      auditInsert(db, { actorUserId: c.var.user.id, action: 'cash_advance.create', entity: 'cash_advance', entityId: id, after: row }),
      ...(cashOutId
        ? [db.insert(cashOuts).values({ id: cashOutId, businessDay: day, category: 'cash_advance', amount: input.amount, purpose: `Cash Advance: ${person.displayName}`, staffId: person.id, createdAt: now, createdBy: c.var.user.id })]
        : []),
      db.insert(cashAdvances).values(row),
      db.insert(caLedger).values({ id: crypto.randomUUID(), staffId: person.id, entry: 'advance', amount: input.amount, cashAdvanceId: id, createdAt: now, createdBy: c.var.user.id }),
      // A draft for that week already exists: keep it in step.
      ...(draft
        ? [db.update(payrolls).set({ caDeduction: draft.caDeduction + input.amount, net: draft.net - input.amount }).where(eq(payrolls.id, draft.id))]
        : []),
    ]);
    if (draft) await refreshDraft(db, draft);
    return c.json({ id, againstWeekStart: against }, 201);
  })

  /** A mistaken CA can be removed while its day is open and its Payroll is not approved. */
  .delete('/cash-advances/:id', async (c) => {
    const db = c.var.db;
    const row = await db.select().from(cashAdvances).where(eq(cashAdvances.id, c.req.param('id'))).get();
    if (!row) return fail(c, 404, 'not_found', 'Cash Advance not found.');
    const person = (await db.select().from(staff).where(eq(staff.id, row.staffId)).get())!;
    if (!can(c.var.user.role, ADVANCE[kindOf(person)])) return fail(c, 403, 'forbidden', 'You do not have access to this.');
    const blocked = await requireOpenDay(c, row.businessDay);
    if (blocked) return blocked;
    const payroll = row.againstWeekStart
      ? await db.select().from(payrolls).where(and(eq(payrolls.staffId, row.staffId), eq(payrolls.weekStart, row.againstWeekStart))).get()
      : undefined;
    if (payroll && payroll.status !== 'draft') return fail(c, 409, 'payroll_approved', 'Its Payroll is already approved.');
    await db.batch([
      auditInsert(db, { actorUserId: c.var.user.id, action: 'cash_advance.delete', entity: 'cash_advance', entityId: row.id, before: row }),
      db.delete(caLedger).where(eq(caLedger.cashAdvanceId, row.id)),
      db.delete(cashAdvances).where(eq(cashAdvances.id, row.id)),
      ...(row.cashOutId ? [db.delete(cashOuts).where(eq(cashOuts.id, row.cashOutId))] : []),
      ...(payroll ? [db.update(payrolls).set({ caDeduction: payroll.caDeduction - row.amount, net: payroll.net + row.amount }).where(eq(payrolls.id, payroll.id))] : []),
    ]);
    if (payroll) await refreshDraft(db, payroll);
    return c.json({ ok: true });
  })

  /**
   * A Cash Advance whose money did not come out of the shop's cash now (say, cash already missing at a
   * Day Close, charged to the person): its Cash-out goes, so Sales Cash is not taken twice. The advance
   * and the balance stay. A closed day's expected cash and variance move with it.
   */
  .post(
    '/cash-advances/:id/not-from-shop',
    requireCapability('day.reopen'),
    zValidator('json', correctionBody({}), invalidInput),
    async (c) => {
      const db = c.var.db;
      const row = await db.select().from(cashAdvances).where(eq(cashAdvances.id, c.req.param('id'))).get();
      if (!row) return fail(c, 404, 'not_found', 'Cash Advance not found.');
      if (!row.cashOutId) return fail(c, 409, 'not_from_shop', 'This Cash Advance is already recorded as not from the shop’s cash.');
      const out = await db.select().from(cashOuts).where(eq(cashOuts.id, row.cashOutId)).get();
      return applyCorrection(c, c.req.valid('json'), {
        businessDay: out?.businessDay ?? row.businessDay,
        move: { cash: out?.amount ?? 0, gcash: 0 },
        statements: [
          db.update(cashAdvances).set({ cashOutId: null }).where(eq(cashAdvances.id, row.id)),
          ...(out ? [db.delete(cashOuts).where(eq(cashOuts.id, out.id))] : []),
        ],
        audit: { action: 'cash_advance.not_from_shop', entity: 'cash_advance', entityId: row.id, before: { advance: row, cashOut: out }, after: { cashOutId: null } },
      });
    },
  )

  /** The Super Admin forgives part or all of what someone owes, with the reason. Works for staff who have left. */
  .post(
    '/cash-advances/write-off',
    zValidator('json', z.object({ staffId: z.string().min(1), amount: z.number().int().min(1), reason: z.string().trim().min(3, 'Give a short reason.').max(300) }), invalidInput),
    async (c) => {
      if (!can(c.var.user.role, 'cash_advance.override')) return fail(c, 403, 'forbidden', 'Only the Super Admin writes off a balance.');
      const db = c.var.db;
      const { staffId, amount, reason } = c.req.valid('json');
      const person = await db.select().from(staff).where(eq(staff.id, staffId)).get();
      if (!person) return fail(c, 404, 'not_found', 'Staff not found.');
      const balance = await caBalance(db, staffId);
      if (amount > balance) return fail(c, 409, 'more_than_owed', `${person.displayName} owes ₱${(balance / 100).toLocaleString('en-PH', { minimumFractionDigits: 2 })}.`);
      const id = crypto.randomUUID();
      await db.batch([
        db.insert(caLedger).values({ id, staffId, entry: 'write_off', amount, note: reason, createdAt: nowIso(), createdBy: c.var.user.id }),
        auditInsert(db, { actorUserId: c.var.user.id, action: 'cash_advance.write_off', entity: 'staff', entityId: staffId, before: balance, after: balance - amount, reason }),
      ]);
      return c.json({ ok: true, balance: balance - amount }, 201);
    },
  )

  /** Go-live: what someone already owed before the system. Replaces any earlier opening balance. */
  .put('/cash-advances/opening', zValidator('json', z.object({ staffId: z.string().min(1), amount: centavos }), invalidInput), async (c) => {
    if (!can(c.var.user.role, 'cash_advance.override')) return fail(c, 403, 'forbidden', 'Only the Super Admin sets opening balances.');
    const db = c.var.db;
    const { staffId, amount } = c.req.valid('json');
    const person = await db.select().from(staff).where(eq(staff.id, staffId)).get();
    if (!person) return fail(c, 404, 'not_found', 'Staff not found.');
    const before = await db.select().from(caLedger).where(and(eq(caLedger.staffId, staffId), eq(caLedger.entry, 'opening'))).get();
    await db.batch([
      auditInsert(db, { actorUserId: c.var.user.id, action: 'cash_advance.opening', entity: 'staff', entityId: staffId, before: before?.amount ?? 0, after: amount }),
      db.delete(caLedger).where(and(eq(caLedger.staffId, staffId), eq(caLedger.entry, 'opening'))),
      ...(amount > 0 ? [db.insert(caLedger).values({ id: crypto.randomUUID(), staffId, entry: 'opening', amount, createdAt: nowIso(), createdBy: c.var.user.id })] : []),
    ]);
    return c.json({ ok: true, balance: await caBalance(db, staffId) });
  })

  // ------------------------------------------------- Deferred Deductions

  /** What each Therapist owes, with what the 2026 record suggests they owed at Go-live. */
  .get('/deferred-deductions', async (c) => {
    if (!can(c.var.user.role, 'payroll.therapist.approve')) return fail(c, 403, 'forbidden', 'You do not have access to this.');
    const db = c.var.db;
    const [everyone, balances, weeks, goLive] = await Promise.all([
      db.select().from(staff).where(eq(staff.isOnCall, false)).orderBy(asc(staff.lastName), asc(staff.firstName)),
      deductionBalances(db),
      db.select().from(pastTherapistWeeks),
      goLiveDate(db),
    ]);
    // Everyone who has been a Therapist: what they owe stays with them after a role change (ADR 0011).
    const terms = await termsFor(db, everyone);
    const people = everyone.filter((p) => terms.get(p.id)!.some((t) => t.kind === 'therapist' && !t.isOnCall));
    const ledger = await ledgerLines(db, people.map((p) => p.id));
    const firstWeek = payWeekOf(goLive, 'therapist').start;
    const years = await bonusYears(db);
    return c.json({
      takeHomeFloor: await takeHomeFloor(db),
      ...years,
      /** The bonus year of Go-live: the opening balances and the one-time refund belong to it, and stay read-only once its bonus is paid. */
      firstYear: Number(goLive.slice(0, 4)),
      people: people
        .filter((p) => p.active || balances.get(p.id))
        .map((p) => {
          const opening = ledger.find((l) => l.staffId === p.id && l.entry === 'opening');
          // Weeks before they started were never owed.
          const record = weeks.filter((w) => w.staffId === p.id && w.weekStart < firstWeek && (!p.hireDate || weekFrom(w.weekStart).end >= p.hireDate));
          const suggestedWeeks = numbered(p.notEnrolled ? [] : openingWeeks(record));
          return {
            staffId: p.id,
            displayName: p.displayName,
            fullName: surnameFirst(p),
            notEnrolled: p.notEnrolled,
            balance: balances.get(p.id) ?? 0,
            opening: opening?.amount ?? null,
            openingWeeks: opening ? numbered(openingWeeksOf(opening)) : null,
            suggested: sumOf(suggestedWeeks),
            suggestedWeeks,
            owedWeeks: deductionsOwed(ledger, p.id).weeks,
          };
        }),
    });
  })

  /**
   * A bonus year already paid, person by person: what was owed when the Year-end Bonus was paid, what weekly
   * pay took back during the year, what the bonus took (and which weeks), the refund it carried, and what was left.
   */
  .get('/deferred-deductions/years/:year', zValidator('param', z.object({ year: z.coerce.number().pipe(year) }), invalidInput), async (c) => {
    if (!can(c.var.user.role, 'payroll.therapist.approve')) return fail(c, 403, 'forbidden', 'You do not have access to this.');
    const db = c.var.db;
    const y = c.req.valid('param').year;
    const paid = await db
      .select({ bonus: bonuses, displayName: staff.displayName, firstName: staff.firstName, lastName: staff.lastName })
      .from(bonuses)
      .innerJoin(staff, eq(staff.id, bonuses.staffId))
      .where(and(eq(bonuses.year, y), eq(bonuses.kind, 'year_end_bonus'), isNotNull(bonuses.paidAt)));
    if (!paid.length) return fail(c, 404, 'not_found', 'No Year-end Bonus was paid for that year.');
    const period = paid.find((r) => r.bonus.periodStart && r.bonus.periodEnd)?.bonus;
    const lines = await ledgerLines(db, paid.map((r) => r.bonus.staffId));
    return c.json({
      year: y,
      period: period ? { start: period.periodStart!, end: period.periodEnd! } : null,
      people: paid.sort(bySurname).map(({ bonus: b, displayName, firstName, lastName }) => {
        const mine = lines.filter((l) => l.staffId === b.staffId);
        const inYear = (l: LedgerLine) => !!period && !!l.weekStart && l.weekStart >= period.periodStart! && l.weekStart <= period.periodEnd!;
        return {
          staffId: b.staffId,
          displayName,
          fullName: surnameFirst({ firstName, lastName }),
          /** Owed just before the bonus was paid. */
          owedAtBonus: deductionsOwed(mine.filter((l) => l.createdAt < b.paidAt!), b.staffId).total,
          /** Taken back on weekly Payrolls in the bonus year. */
          fromPay: sumOf(mine.filter((l) => l.entry === 'collected' && inYear(l))),
          deferredInYear: sumOf(mine.filter((l) => l.entry === 'deferred' && inYear(l))),
          byBonus: b.deduction,
          weeksTaken: b.deduction ? weeksTakenBy(lines, b.staffId, b.paidAt!) : [],
          refund: b.refund,
          /** Still owed right after the bonus, carried into the next bonus year. */
          leftAfter: deductionsOwed(mine.filter((l) => l.createdAt <= b.paidAt!), b.staffId).total,
          paidAt: b.paidAt,
        };
      }),
    });
  })

  /** What a Therapist already owed at Go-live. Replaces any earlier opening balance. */
  .put('/deferred-deductions/opening', zValidator('json', z.object({ staffId: z.string().min(1), amount: centavos, weeks: z.array(z.object({ weekStart: isoDate, amount: centavos })).max(60).default([]) }), invalidInput), async (c) => {
    if (!can(c.var.user.role, 'payroll.therapist.approve')) return fail(c, 403, 'forbidden', 'Only the Super Admin sets opening balances.');
    const db = c.var.db;
    const { staffId, amount, weeks } = c.req.valid('json');
    const person = await db.select().from(staff).where(eq(staff.id, staffId)).get();
    if (!person || !(await termsOf(db, person)).some((t) => t.kind === 'therapist')) return fail(c, 404, 'not_found', 'Therapist not found.');
    const before = await db.select().from(deductionLedger).where(and(eq(deductionLedger.staffId, staffId), eq(deductionLedger.entry, 'opening'))).get();
    await db.batch([
      auditInsert(db, { actorUserId: c.var.user.id, action: 'deferred_deductions.opening', entity: 'staff', entityId: staffId, before: before?.amount ?? 0, after: amount }),
      db.delete(deductionLedger).where(and(eq(deductionLedger.staffId, staffId), eq(deductionLedger.entry, 'opening'))),
      ...(amount > 0 ? [db.insert(deductionLedger).values({ id: crypto.randomUUID(), staffId, entry: 'opening', amount, weeksJson: weeks.length ? JSON.stringify(weeks) : null, createdAt: nowIso(), createdBy: c.var.user.id })] : []),
    ]);
    return c.json({ ok: true });
  })

  // ------------------------------------------- Government Deduction Refund (ADR 0010)

  /** Everyone with Government Deductions, what they owe now, and any refund already set. */
  .get('/deduction-refunds', async (c) => {
    if (!canRefund(c)) return fail(c, 403, 'forbidden', 'Only the Super Admin sets refunds.');
    const db = c.var.db;
    const [everyone, balances, refunds] = await Promise.all([
      db.select().from(staff).where(eq(staff.isOnCall, false)).orderBy(asc(staff.lastName), asc(staff.firstName)),
      deductionBalances(db),
      db.select().from(deductionRefunds),
    ]);
    const kinds = await refundKinds(db, everyone);
    const people = everyone.filter((p) => ['therapist', 'receptionist'].includes(kinds.get(p.id)!));
    const yebs = await db.select().from(bonuses).where(and(eq(bonuses.year, refundBonusYear()), eq(bonuses.kind, 'year_end_bonus')));
    const shown = people.filter((p) => refunds.some((r) => r.staffId === p.id) || (p.active && !p.notEnrolled));
    const ledger = await ledgerLines(db, shown.filter((p) => kinds.get(p.id) === 'therapist').map((p) => p.id));
    const rows = shown.length
      ? await db
          .select({ staffId: payrolls.staffId, weekStart: payrolls.weekStart, status: payrolls.status })
          .from(payrolls)
          .where(inArray(payrolls.staffId, shown.map((p) => p.id)))
      : [];
    const statusOf = (staffId: string, start: string) => rows.find((r) => r.staffId === staffId && r.weekStart === start)?.status ?? null;
    return c.json({
      plan: await refundStatus(db, today()),
      people: shown.map((p) => {
        const kind = kinds.get(p.id) as 'therapist' | 'receptionist';
        const refund = refunds.find((r) => r.staffId === p.id);
        // The last finished Pay Week and the four after it.
        const first = lastCompletedPayWeek(today(), kind).start;
        const yeb = yebs.find((b) => b.staffId === p.id);
        return {
          staffId: p.id,
          displayName: p.displayName,
          fullName: surnameFirst(p),
          kind,
          owed: kind === 'therapist' ? (balances.get(p.id) ?? 0) : 0,
          /** A Therapist's refund goes on this Year-end Bonus: null until it is computed. */
          bonus: kind === 'therapist' ? (yeb ? { id: yeb.id, refund: yeb.refund, paidAt: yeb.paidAt } : null) : undefined,
          owedWeeks: kind === 'therapist' ? deductionsOwed(ledger, p.id).weeks : [],
          weeks: [0, 1, 2, 3, 4].map((i) => {
            const start = shiftWeek(first, i);
            return { weekStart: start, number: weekNumber(start), status: statusOf(p.id, start) };
          }),
          refund: refund ? { ...refundOut(refund), status: refund.weekStart ? statusOf(p.id, refund.weekStart) : null } : null,
        };
      }),
    });
  })

  /** The payout date and the to-do steps the Super Admin has ticked. */
  .put('/deduction-refunds/plan', zValidator('json', refundPlanBody, invalidInput), async (c) => {
    if (!canRefund(c)) return fail(c, 403, 'forbidden', 'Only the Super Admin sets refunds.');
    const db = c.var.db;
    const value = c.req.valid('json');
    const now = nowIso();
    await db.batch([
      db
        .insert(payRules)
        .values({ key: REFUND_PLAN_KEY, valueJson: JSON.stringify(value), updatedAt: now, updatedBy: c.var.user.id })
        .onConflictDoUpdate({ target: payRules.key, set: { valueJson: JSON.stringify(value), updatedAt: now, updatedBy: c.var.user.id } }),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'deduction_refund.plan', entity: 'pay_rule', entityId: REFUND_PLAN_KEY, after: value }),
    ]);
    return c.json(await refundStatus(db, today()));
  })

  /** Sets a staff member's refund: it clears what they owe first, and the rest is added to the chosen Payroll. */
  .post('/deduction-refunds', zValidator('json', refundBody, invalidInput), async (c) => {
    if (!canRefund(c)) return fail(c, 403, 'forbidden', 'Only the Super Admin sets refunds.');
    const db = c.var.db;
    const input = c.req.valid('json');
    const person = await db.select().from(staff).where(eq(staff.id, input.staffId)).get();
    const kind = person ? (await refundKinds(db, [person])).get(person.id)! : null;
    if (!person || (kind !== 'therapist' && kind !== 'receptionist') || person.isOnCall) return fail(c, 404, 'not_found', 'Staff member not found.');
    const total = input.sss + input.phic + input.pagibig;
    if (total <= 0) return fail(c, 422, 'nothing_to_refund', 'The refund must be more than zero. Someone who was not over-deducted gets nothing.');
    if (await db.select({ id: deductionRefunds.id }).from(deductionRefunds).where(eq(deductionRefunds.staffId, person.id)).get())
      return fail(c, 409, 'already_set', `${person.displayName} already has a refund. Remove it first to change it.`);
    if (kind === 'therapist') {
      // Paid with the Year-end Bonus, beside the Deferred Deductions it takes; nothing on a weekly Payroll (owner, 2026-12-12).
      const y = refundBonusYear();
      const yeb = await db.select().from(bonuses).where(and(eq(bonuses.year, y), eq(bonuses.kind, 'year_end_bonus'), eq(bonuses.staffId, person.id))).get();
      if (yeb?.paidAt) return fail(c, 409, 'bonus_paid', `${person.displayName}’s Year-end Bonus is already paid.`);
      const refund = { id: crypto.randomUUID(), staffId: person.id, weekStart: null, bonusYear: y, note: input.note || null, sss: input.sss, phic: input.phic, pagibig: input.pagibig, applied: 0, cash: 0, adjustmentId: null, createdAt: nowIso(), createdBy: c.var.user.id };
      await db.batch([
        auditInsert(db, { actorUserId: c.var.user.id, action: 'deduction_refund.set', entity: 'staff', entityId: person.id, after: refund }),
        db.insert(deductionRefunds).values(refund),
        ...(yeb ? [db.update(bonuses).set({ refund: total }).where(eq(bonuses.id, yeb.id))] : []),
      ]);
      return c.json(refundOut(refund), 201);
    }
    if (!input.weekStart) return fail(c, 400, 'invalid_input', 'Pick the Pay Week whose Payroll carries the refund.');
    if (payWeekOf(input.weekStart, kind).start !== input.weekStart)
      return fail(c, 422, 'invalid_week', 'The Receptionist’s Pay Week starts on a Sunday.');
    const row = await db
      .select()
      .from(payrolls)
      .where(and(eq(payrolls.staffId, person.id), eq(payrolls.weekStart, input.weekStart)))
      .get();
    if (row && row.status !== 'draft') return fail(c, 409, 'not_draft', 'That week’s Payroll is already approved. Pick a later week, or send the Payroll back to draft first.');
    // The Receptionist owes no Deferred Deductions, so all of it is cash on the Payroll.
    const { applied, cash } = refundSplit(total, 0);
    const now = nowIso();
    const adjustment =
      cash > 0
        ? {
            id: crypto.randomUUID(),
            weekStart: input.weekStart,
            staffId: person.id,
            label: REFUND_LABEL,
            amount: cash,
            reason: `SSS ${pesoText(input.sss)}, PhilHealth ${pesoText(input.phic)}, Pag-IBIG ${pesoText(input.pagibig)}; ${pesoText(applied)} applied to Deferred Deductions (ADR 0010).`,
            createdAt: now,
            createdBy: c.var.user.id,
          }
        : null;
    const refund = {
      id: crypto.randomUUID(),
      staffId: person.id,
      weekStart: input.weekStart,
      bonusYear: null,
      note: input.note || null,
      sss: input.sss,
      phic: input.phic,
      pagibig: input.pagibig,
      applied,
      cash,
      adjustmentId: adjustment?.id ?? null,
      createdAt: now,
      createdBy: c.var.user.id,
    };
    await db.batch([
      auditInsert(db, { actorUserId: c.var.user.id, action: 'deduction_refund.set', entity: 'staff', entityId: person.id, after: refund }),
      ...(adjustment ? [db.insert(payrollAdjustments).values(adjustment)] : []),
      db.insert(deductionRefunds).values(refund),
      ...(applied > 0 ? [db.insert(deductionLedger).values({ id: crypto.randomUUID(), staffId: person.id, entry: 'refund', amount: applied, createdAt: now, createdBy: c.var.user.id })] : []),
      ...(row && adjustment ? [db.update(payrolls).set({ gross: row.gross + cash, net: row.net + cash }).where(eq(payrolls.id, row.id))] : []),
    ]);
    if (row) await refreshDraft(db, row);
    return c.json(refundOut(refund), 201);
  })

  /** Takes a refund back while its Payroll is still a draft. */
  .delete('/deduction-refunds/:staffId', async (c) => {
    if (!canRefund(c)) return fail(c, 403, 'forbidden', 'Only the Super Admin sets refunds.');
    const db = c.var.db;
    const refund = await db.select().from(deductionRefunds).where(eq(deductionRefunds.staffId, c.req.param('staffId'))).get();
    if (!refund) return fail(c, 404, 'not_found', 'No refund to remove.');
    if (refund.bonusYear !== null) {
      const yeb = await db.select().from(bonuses).where(and(eq(bonuses.year, refund.bonusYear), eq(bonuses.kind, 'year_end_bonus'), eq(bonuses.staffId, refund.staffId))).get();
      if (yeb?.paidAt) return fail(c, 409, 'bonus_paid', 'The Year-end Bonus carrying it is already paid.');
      await db.batch([
        db.delete(deductionRefunds).where(eq(deductionRefunds.id, refund.id)),
        ...(yeb ? [db.update(bonuses).set({ refund: 0 }).where(eq(bonuses.id, yeb.id))] : []),
        auditInsert(db, { actorUserId: c.var.user.id, action: 'deduction_refund.remove', entity: 'staff', entityId: refund.staffId, before: refund }),
      ]);
      return c.json({ ok: true });
    }
    const row = await db
      .select()
      .from(payrolls)
      .where(and(eq(payrolls.staffId, refund.staffId), eq(payrolls.weekStart, refund.weekStart!)))
      .get();
    if (row && row.status !== 'draft') return fail(c, 409, 'not_draft', 'That week’s Payroll is already approved. Send it back to draft first.');
    await db.batch([
      db.delete(deductionRefunds).where(eq(deductionRefunds.id, refund.id)),
      ...(refund.adjustmentId ? [db.delete(payrollAdjustments).where(eq(payrollAdjustments.id, refund.adjustmentId))] : []),
      db.delete(deductionLedger).where(and(eq(deductionLedger.staffId, refund.staffId), eq(deductionLedger.entry, 'refund'))),
      ...(row && refund.cash ? [db.update(payrolls).set({ gross: row.gross - refund.cash, net: row.net - refund.cash }).where(eq(payrolls.id, row.id))] : []),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'deduction_refund.remove', entity: 'staff', entityId: refund.staffId, before: refund }),
    ]);
    if (row) await refreshDraft(db, row);
    return c.json({ ok: true });
  })

  // ------------------------------------------------------------------ Bonuses

  .get('/bonuses', zValidator('query', z.object({ year: z.coerce.number().pipe(year) }), invalidInput), async (c) => {
    const kinds = (['year_end_bonus', 'thirteenth_month'] as const).filter((k) => can(c.var.user.role, APPROVE[k === 'year_end_bonus' ? 'therapist' : 'receptionist']));
    if (!kinds.length) return fail(c, 403, 'forbidden', 'You do not have access to this.');
    const db = c.var.db;
    const rows = await db
      .select({ bonus: bonuses, displayName: staff.displayName })
      .from(bonuses)
      .innerJoin(staff, eq(staff.id, bonuses.staffId))
      .where(and(eq(bonuses.year, c.req.valid('query').year), inArray(bonuses.kind, kinds)))
      .orderBy(asc(bonuses.kind), asc(staff.displayName));
    return c.json({ bonuses: rows.map((r) => ({ ...r.bonus, displayName: r.displayName })) });
  })

  /** The years with any December pay already paid, newest first, for the Bonuses report's year picker. */
  .get('/bonuses/years', async (c) => {
    if (!can(c.var.user.role, 'reports.all')) return fail(c, 403, 'forbidden', 'You do not have access to this.');
    const rows = await c.var.db.selectDistinct({ year: bonuses.year }).from(bonuses).where(isNotNull(bonuses.paidAt)).orderBy(desc(bonuses.year));
    return c.json({ years: rows.map((r) => r.year) });
  })

  /** The percentage that shares the chosen part of the profit, what each choice costs, and who it goes to. */
  .get(
    '/bonuses/year-end/suggestion',
    zValidator('query', z.object({ year: z.coerce.number().pipe(year), share: z.coerce.number().int().min(0).max(10_000).default(DEFAULT_PROFIT_SHARE_BP) }), invalidInput),
    async (c) => {
      if (!can(c.var.user.role, 'payroll.therapist.approve')) return fail(c, 403, 'forbidden', 'Only the Super Admin sets bonuses.');
      const { year: y, share } = c.req.valid('query');
      const db = c.var.db;
      const period = await bonusWindow(db, y);
      const [totals, balances, statement, thirteenth] = await Promise.all([
        commissionByTherapist(db, period),
        deductionBalances(db),
        statementFor(db, period.start, period.end),
        thirteenthFor(db, y),
      ]);
      const names = new Map((await db.select({ id: staff.id, displayName: staff.displayName }).from(staff)).map((p) => [p.id, p.displayName]));
      const commission = [...totals.values()].reduce((s, t) => s + t, 0);
      // Bonuses already paid are what is being decided, so they don't count against the profit.
      const paidOut = statement.costs.filter((l) => l.label === 'Year-end bonus' || l.label === '13th month pay').reduce((s, l) => s + l.amount, 0);
      const before = statement.net + paidOut;
      const profit = before - thirteenth;
      return c.json({
        period,
        shareBp: share,
        commission,
        profitBefore: before,
        thirteenthMonth: thirteenth,
        profit,
        ...suggestBonus({ profit, commission, shareBp: share }),
        lines: [...totals]
          .map(([staffId, total]) => ({ staffId, displayName: names.get(staffId) ?? '', commission: total, deferred: Math.max(0, balances.get(staffId) ?? 0) }))
          .sort((a, b) => a.displayName.localeCompare(b.displayName)),
      });
    },
  )

  /** Year-end Bonus for every Therapist: Commission since the last cut-off × the chosen percentage, less Deferred Deductions. */
  .post('/bonuses/year-end', zValidator('json', z.object({ year, bp: z.number().int().min(1).max(10_000) }), invalidInput), async (c) => {
    if (!can(c.var.user.role, 'payroll.therapist.approve')) return fail(c, 403, 'forbidden', 'Only the Super Admin sets bonuses.');
    const { year: y, bp } = c.req.valid('json');
    const db = c.var.db;
    const period = await bonusWindow(db, y);
    if (period.end < period.start) return fail(c, 409, 'no_finished_weeks', 'No Pay Week has finished since the last cut-off.');
    const [totals, balances, refunds] = await Promise.all([commissionByTherapist(db, period), deductionBalances(db), bonusRefunds(db, y)]);
    return saveBonuses(c, y, 'year_end_bonus', [...totals].map(([staffId, basis]) => {
      const amount = yearEndBonus(basis, bp);
      return { staffId, basis, bp, amount, deduction: bonusDeduction(amount, balances.get(staffId) ?? 0), refund: refunds.get(staffId) ?? 0, periodStart: period.start, periodEnd: period.end };
    }));
  })

  /** 13th Month Pay for the Receptionist: the year's basic pay ÷ 12, opening figure included. */
  .post('/bonuses/thirteenth-month', zValidator('json', z.object({ year }), invalidInput), async (c) => {
    if (!can(c.var.user.role, 'payroll.receptionist.manage')) return fail(c, 403, 'forbidden', 'Only the Super Admin sets bonuses.');
    const { year: y } = c.req.valid('json');
    const db = c.var.db;
    const [basis, kept] = await Promise.all([
      basicPayFor(db, y),
      // A Cash Advance deduction already entered stays through a recompute, never above the new amount.
      db.select({ staffId: bonuses.staffId, deduction: bonuses.deduction }).from(bonuses).where(and(eq(bonuses.year, y), eq(bonuses.kind, 'thirteenth_month'), isNull(bonuses.paidAt))),
    ]);
    return saveBonuses(
      c,
      y,
      'thirteenth_month',
      [...basis].map(([staffId, b]) => {
        const amount = thirteenthMonth(b);
        return { staffId, basis: b, bp: null, amount, deduction: Math.min(kept.find((k) => k.staffId === staffId)?.deduction ?? 0, amount) };
      }),
    );
  })

  /** Basic pay earned before Go-live, with what the Past Payslips add up to. */
  .get('/bonuses/opening-basic', zValidator('query', z.object({ year: z.coerce.number().pipe(year) }), invalidInput), async (c) => {
    if (!can(c.var.user.role, 'payroll.receptionist.manage')) return fail(c, 403, 'forbidden', 'You do not have access to this.');
    const y = c.req.valid('query').year;
    const db = c.var.db;
    const [people, openings, past] = await Promise.all([
      db.select().from(staff).where(eq(staff.kind, 'receptionist')).orderBy(asc(staff.displayName)),
      db.select().from(openingBasicPay).where(eq(openingBasicPay.year, y)),
      db
        .select({ staffId: pastPayslips.staffId, total: sql<number>`sum(${pastPayslips.basic} - ${pastPayslips.lateUndertime})` })
        .from(pastPayslips)
        .where(and(gte(pastPayslips.weekStart, `${y}-01-01`), lte(pastPayslips.weekStart, `${y}-12-31`)))
        .groupBy(pastPayslips.staffId),
    ]);
    return c.json({
      people: people
        .filter((p) => p.active || openings.some((o) => o.staffId === p.id) || past.some((r) => r.staffId === p.id))
        .map((p) => ({
          staffId: p.id,
          displayName: p.displayName,
          amount: openings.find((o) => o.staffId === p.id)?.amount ?? null,
          suggested: Number(past.find((r) => r.staffId === p.id)?.total ?? 0),
        })),
    });
  })

  .put('/bonuses/opening-basic', zValidator('json', z.object({ year, staffId: z.string().min(1), amount: centavos }), invalidInput), async (c) => {
    if (!can(c.var.user.role, 'payroll.receptionist.manage')) return fail(c, 403, 'forbidden', 'Only the Super Admin sets opening figures.');
    const { year: y, staffId, amount } = c.req.valid('json');
    const db = c.var.db;
    const person = await db.select().from(staff).where(eq(staff.id, staffId)).get();
    if (!person || person.kind !== 'receptionist') return fail(c, 404, 'not_found', 'Receptionist not found.');
    const scope = and(eq(openingBasicPay.year, y), eq(openingBasicPay.staffId, staffId));
    const before = await db.select().from(openingBasicPay).where(scope).get();
    await db.batch([
      auditInsert(db, { actorUserId: c.var.user.id, action: 'bonus.opening_basic', entity: 'staff', entityId: staffId, before: before?.amount ?? 0, after: { year: y, amount } }),
      db.delete(openingBasicPay).where(scope),
      db.insert(openingBasicPay).values({ id: crypto.randomUUID(), year: y, staffId, amount, updatedAt: nowIso(), updatedBy: c.var.user.id }),
    ]);
    return c.json({ ok: true });
  })

  /** December pay, person by person and month by month, for the screen and the printed pages. */
  .get('/bonuses/breakdown', zValidator('query', z.object({ year: z.coerce.number().pipe(year) }), invalidInput), async (c) => {
    const role = c.var.user.role;
    return c.json(await bonusBreakdown(c.var.db, c.req.valid('query').year, { yearEnd: can(role, 'payroll.therapist.approve'), thirteenth: can(role, 'payroll.receptionist.manage') }));
  })

  /** The Cash Advance taken off a Receptionist's 13th Month Pay; repaid when it is marked paid. */
  .put('/bonuses/:id/deduction', zValidator('json', z.object({ amount: centavos }), invalidInput), async (c) => {
    if (!can(c.var.user.role, 'payroll.receptionist.manage')) return fail(c, 403, 'forbidden', 'Only the Super Admin sets bonuses.');
    const db = c.var.db;
    const row = await db.select().from(bonuses).where(eq(bonuses.id, c.req.param('id'))).get();
    if (!row || row.kind !== 'thirteenth_month') return fail(c, 404, 'not_found', '13th Month Pay not found.');
    if (row.paidAt) return fail(c, 409, 'already_paid', 'Already marked paid.');
    const { amount } = c.req.valid('json');
    const balance = await caBalance(db, row.staffId);
    if (amount > balance) return fail(c, 400, 'more_than_owed', `Only ${(Math.max(0, balance) / 100).toFixed(2)} of Cash Advance is still owed.`);
    if (amount > row.amount) return fail(c, 400, 'more_than_pay', 'The deduction can’t be more than the 13th Month Pay.');
    await db.batch([
      db.update(bonuses).set({ deduction: amount }).where(eq(bonuses.id, row.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'bonus.ca_deduction', entity: 'bonus', entityId: row.id, before: row.deduction, after: amount }),
    ]);
    return c.json({ ok: true });
  })

  .post('/bonuses/:id/paid', async (c) => {
    const db = c.var.db;
    const row = await db.select().from(bonuses).where(eq(bonuses.id, c.req.param('id'))).get();
    if (!row) return fail(c, 404, 'not_found', 'Bonus not found.');
    if (!can(c.var.user.role, APPROVE[row.kind === 'year_end_bonus' ? 'therapist' : 'receptionist'])) return fail(c, 403, 'forbidden', 'You do not have access to this.');
    if (row.paidAt) return fail(c, 409, 'already_paid', 'Already marked paid.');
    if (row.kind === 'year_end_bonus') {
      if (!yearEndBonusPayable(row.year, row.periodEnd)) {
        return fail(c, 409, 'too_early', 'This is a preview: the period ends before December. Compute again after the cut-off week, then mark it paid.');
      }
      const owed = (await deductionBalances(db, [row.staffId])).get(row.staffId) ?? 0;
      if (bonusDeduction(row.amount, owed) !== row.deduction) return fail(c, 409, 'stale', 'Deferred Deductions changed since this was computed. Compute again first.');
      if (((await bonusRefunds(db, row.year)).get(row.staffId) ?? 0) !== row.refund) return fail(c, 409, 'stale', 'The Government Deduction Refund changed since this was computed. Compute again first.');
    } else if (row.deduction > (await caBalance(db, row.staffId))) {
      return fail(c, 409, 'stale', 'The Cash Advance balance is now less than the deduction. Change the deduction first.');
    }
    const now = nowIso();
    await db.batch([
      db.update(bonuses).set({ paidAt: now }).where(eq(bonuses.id, row.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'bonus.paid', entity: 'bonus', entityId: row.id, after: { amount: row.amount, deduction: row.deduction, refund: row.refund } }),
      ...(row.kind === 'thirteenth_month' && row.deduction > 0
        ? [db.insert(caLedger).values({ id: crypto.randomUUID(), staffId: row.staffId, entry: 'repayment', amount: row.deduction, createdAt: now, createdBy: c.var.user.id })]
        : []),
      ...(row.kind === 'year_end_bonus' && row.deduction > 0
        ? [db.insert(deductionLedger).values({ id: crypto.randomUUID(), staffId: row.staffId, entry: 'bonus', amount: row.deduction, createdAt: now, createdBy: c.var.user.id })]
        : []),
    ]);
    return c.json({ ok: true });
  });

/**
 * December pay for one year, person by person and month by month: the December pay page, the Bonuses
 * report's printouts and My Pay all read it, so a paid bonus reprints exactly as it was handed out.
 */
async function bonusBreakdown(db: Db, y: number, show: { yearEnd: boolean; thirteenth: boolean; staffId?: string }) {
  const rows = await db
    .select({ bonus: bonuses, displayName: staff.displayName, firstName: staff.firstName, lastName: staff.lastName })
    .from(bonuses)
    .innerJoin(staff, eq(staff.id, bonuses.staffId))
    .where(and(eq(bonuses.year, y), show.staffId ? eq(bonuses.staffId, show.staffId) : undefined))
    .orderBy(asc(staff.displayName));
  const yeb = show.yearEnd ? rows.filter((r) => r.bonus.kind === 'year_end_bonus').sort(bySurname) : [];
  const thirteenth = show.thirteenth ? rows.filter((r) => r.bonus.kind === 'thirteenth_month') : [];
  const period = yeb.find((r) => r.bonus.periodStart && r.bonus.periodEnd)?.bonus;
  const [commission, lines, basic, balances, refunds] = await Promise.all([
    period ? commissionByMonth(db, { start: period.periodStart!, end: period.periodEnd! }) : new Map<string, Map<string, number>>(),
    ledgerLines(db, yeb.map((r) => r.bonus.staffId)),
    thirteenth.length ? basicPayByMonth(db, y) : new Map<string, { months: Map<string, number>; adjustment: number }>(),
    caBalances(db, thirteenth.map((r) => r.bonus.staffId)),
    yeb.length ? db.select().from(deductionRefunds).where(eq(deductionRefunds.bonusYear, y)) : Promise.resolve([]),
  ]);
  const monthList = (m: Map<string, number> | undefined) => [...(m ?? new Map<string, number>())].map(([month, amount]) => ({ month, amount })).sort((a, b) => a.month.localeCompare(b.month));
  return {
    yearEnd: {
      period: period ? { start: period.periodStart!, end: period.periodEnd! } : null,
      people: yeb.map(({ bonus: b, displayName, firstName, lastName }) => {
        const owed = deductionsOwed(lines, b.staffId);
        const months = monthList(commission.get(b.staffId));
        const refund = refunds.find((r) => r.staffId === b.staffId);
        return {
          id: b.id,
          staffId: b.staffId,
          displayName,
          fullName: surnameFirst({ firstName, lastName }),
          months,
          // Figures moved since the bonus was computed: compute again before paying.
          stale: !b.paidAt && months.reduce((t, m) => t + m.amount, 0) !== b.basis,
          total: b.basis,
          bp: b.bp,
          bonus: b.amount,
          // Once paid, the weeks it cleared are no longer owed, so only the amount is left to show.
          deferredWeeks: b.paidAt ? [] : owed.weeks.map((w) => w.number),
          /** The weeks with their Mondays, so the printout can give the dates: once paid, the weeks it took. */
          deferredWeekStarts: (b.paidAt ? (b.deduction ? weeksTakenBy(lines, b.staffId, b.paidAt) : []) : owed.weeks).map((w) => ({ number: w.number, weekStart: w.weekStart })),
          deduction: b.deduction,
          /** The Government Deduction Refund paid with it. */
          refund: b.refund,
          refundBy: (({ sss, phic, pagibig }) => ({ sss, phic, pagibig }))(refund ?? { sss: 0, phic: 0, pagibig: 0 }),
          /** Why this person's refund differs from the usual, for the printout. */
          refundNote: refund?.note ?? null,
          takesHome: b.amount - b.deduction + b.refund,
          paidAt: b.paidAt,
        };
      }),
    },
    thirteenthMonth: {
      people: thirteenth.map(({ bonus: b, displayName }) => {
        const mine = basic.get(b.staffId);
        return {
          id: b.id,
          staffId: b.staffId,
          displayName,
          months: monthList(mine?.months),
          adjustment: mine?.adjustment ?? 0,
          total: b.basis,
          amount: b.amount,
          caBalance: Math.max(0, balances.get(b.staffId) ?? 0),
          deduction: b.deduction,
          takesHome: b.amount - b.deduction,
          paidAt: b.paidAt,
        };
      }),
    },
  };
}

/**
 * Bonus years (glossary): the open one, whose Year-end Bonus is not paid yet and which today's owed weeks
 * count toward, and the ones already paid, newest first.
 */
async function bonusYears(db: Db) {
  const rows = await db
    .selectDistinct({ year: bonuses.year })
    .from(bonuses)
    .where(and(eq(bonuses.kind, 'year_end_bonus'), isNotNull(bonuses.paidAt)))
    .orderBy(desc(bonuses.year));
  const pastYears = rows.map((r) => r.year);
  const thisYear = Number(businessDayOf(new Date()).slice(0, 4));
  return { openYear: pastYears.length ? Math.max(pastYears[0]! + 1, thisYear) : thisYear, pastYears };
}

/** The cut-off: fixed once any of the year's bonuses is paid, otherwise the last finished Pay Week. */
async function bonusWindow(db: Db, y: number): Promise<PayWeek> {
  const ofYear = (year: number) => and(eq(bonuses.year, year), eq(bonuses.kind, 'year_end_bonus'));
  const kept = await db.select({ start: bonuses.periodStart, end: bonuses.periodEnd }).from(bonuses).where(and(ofYear(y), isNotNull(bonuses.paidAt))).limit(1).get();
  if (kept?.start && kept.end) return { start: kept.start, end: kept.end };
  const last = await db.select({ end: sql<string | null>`max(${bonuses.periodEnd})` }).from(bonuses).where(ofYear(y - 1)).get();
  return bonusPeriod(y, last?.end ?? null, businessDayOf(new Date()));
}

/** Commission per Therapist: weekly sheet data plus live Sales. On-call Therapists get no bonus. */
async function commissionByTherapist(db: Db, period: PayWeek) {
  const [live, past] = await Promise.all([
    db
      .select({ staffId: sales.therapistId, total: sql<number>`sum(${sales.commissionAmount})` })
      .from(sales)
      .innerJoin(staff, eq(staff.id, sales.therapistId))
      .where(and(eq(sales.status, 'paid'), eq(staff.isOnCall, false), gte(sales.businessDay, period.start), lte(sales.businessDay, period.end)))
      .groupBy(sales.therapistId),
    db
      .select({ staffId: pastTherapistWeeks.staffId, total: sql<number>`sum(${pastTherapistWeeks.gross})` })
      .from(pastTherapistWeeks)
      .innerJoin(staff, eq(staff.id, pastTherapistWeeks.staffId))
      .where(and(eq(staff.isOnCall, false), gte(pastTherapistWeeks.weekStart, period.start), lte(pastTherapistWeeks.weekStart, period.end)))
      .groupBy(pastTherapistWeeks.staffId),
  ]);
  const totals = new Map<string, number>();
  for (const r of [...live, ...past]) if (r.staffId) totals.set(r.staffId, (totals.get(r.staffId) ?? 0) + Number(r.total));
  return totals;
}

/** A year's basic pay per Receptionist: the opening figure plus approved Payrolls. */
async function basicPayFor(db: Db, y: number) {
  // A Pay Week can straddle New Year, so count each day in its own year.
  const [rows, openings] = await Promise.all([
    db
      .select({ staffId: payrolls.staffId, breakdownJson: payrolls.breakdownJson })
      .from(payrolls)
      .where(and(eq(payrolls.kind, 'receptionist'), ne(payrolls.status, 'draft'), gte(payrolls.weekStart, `${y - 1}-12-25`), lte(payrolls.weekStart, `${y}-12-31`))),
    db.select().from(openingBasicPay).where(eq(openingBasicPay.year, y)),
  ]);
  const basis = new Map(openings.map((o) => [o.staffId, o.amount]));
  for (const r of rows) {
    const days = JSON.parse(r.breakdownJson) as ReceptionistDay[];
    const inYear = days.filter((d) => d.date.startsWith(`${y}-`)).reduce((s, d) => s + d.basic, 0);
    basis.set(r.staffId, (basis.get(r.staffId) ?? 0) + inYear);
  }
  return basis;
}

/**
 * Commission per Therapist per month ("2026-03"), the same figures as
 * commissionByTherapist: live Sales by the day served, weekly sheets from
 * before Go-live in the month holding the week's middle day.
 */
async function commissionByMonth(db: Db, period: PayWeek) {
  const [live, past] = await Promise.all([
    db
      .select({ staffId: sales.therapistId, month: sql<string>`substr(${sales.businessDay}, 1, 7)`, total: sql<number>`sum(${sales.commissionAmount})` })
      .from(sales)
      .innerJoin(staff, eq(staff.id, sales.therapistId))
      .where(and(eq(sales.status, 'paid'), eq(staff.isOnCall, false), gte(sales.businessDay, period.start), lte(sales.businessDay, period.end)))
      .groupBy(sales.therapistId, sql`substr(${sales.businessDay}, 1, 7)`),
    db
      .select({ staffId: pastTherapistWeeks.staffId, weekStart: pastTherapistWeeks.weekStart, total: pastTherapistWeeks.gross })
      .from(pastTherapistWeeks)
      .innerJoin(staff, eq(staff.id, pastTherapistWeeks.staffId))
      .where(and(eq(staff.isOnCall, false), gte(pastTherapistWeeks.weekStart, period.start), lte(pastTherapistWeeks.weekStart, period.end))),
  ]);
  const out = new Map<string, Map<string, number>>();
  const add = (staffId: string | null, month: string, amount: number) => {
    if (!staffId) return;
    const m = out.get(staffId) ?? new Map<string, number>();
    m.set(month, (m.get(month) ?? 0) + Number(amount));
    out.set(staffId, m);
  };
  for (const r of live) add(r.staffId, r.month, r.total);
  for (const r of past) add(r.staffId, payWeekMiddle(r.weekStart).slice(0, 7), r.total);
  return out;
}

/**
 * A year's basic pay per Receptionist per month, matching basicPayFor: the
 * Past Payslips spread by the week's middle day stand for the opening figure,
 * with `adjustment` the difference when that figure was set otherwise.
 */
async function basicPayByMonth(db: Db, y: number) {
  const [rows, openings, past] = await Promise.all([
    db
      .select({ staffId: payrolls.staffId, breakdownJson: payrolls.breakdownJson })
      .from(payrolls)
      .where(and(eq(payrolls.kind, 'receptionist'), ne(payrolls.status, 'draft'), gte(payrolls.weekStart, `${y - 1}-12-25`), lte(payrolls.weekStart, `${y}-12-31`))),
    db.select().from(openingBasicPay).where(eq(openingBasicPay.year, y)),
    db
      .select({ staffId: pastPayslips.staffId, weekStart: pastPayslips.weekStart, basic: pastPayslips.basic, late: pastPayslips.lateUndertime })
      .from(pastPayslips)
      .where(and(gte(pastPayslips.weekStart, `${y}-01-01`), lte(pastPayslips.weekStart, `${y}-12-31`))),
  ]);
  const out = new Map<string, { months: Map<string, number>; adjustment: number }>();
  const mine = (staffId: string) => out.get(staffId) ?? (out.set(staffId, { months: new Map(), adjustment: 0 }), out.get(staffId)!);
  const add = (staffId: string, month: string, amount: number) => {
    const m = mine(staffId).months;
    m.set(month, (m.get(month) ?? 0) + amount);
  };
  // The opening figure is what counts; without one, nothing before Go-live is in the 13th Month Pay.
  for (const o of openings) {
    const slips = past.filter((p) => p.staffId === o.staffId);
    let spread = 0;
    for (const p of slips) {
      const month = payWeekMiddle(p.weekStart).slice(0, 7);
      if (!month.startsWith(`${y}-`)) continue;
      add(o.staffId, month, p.basic - p.late);
      spread += p.basic - p.late;
    }
    mine(o.staffId).adjustment = o.amount - spread;
  }
  for (const r of rows) {
    for (const d of (JSON.parse(r.breakdownJson) as ReceptionistDay[]).filter((x) => x.date.startsWith(`${y}-`))) add(r.staffId, d.date.slice(0, 7), d.basic);
  }
  return out;
}

/** The year's 13th Month Pay: as computed, otherwise what the basic pay so far gives. */
async function thirteenthFor(db: Db, y: number) {
  const saved = await db.select({ amount: bonuses.amount }).from(bonuses).where(and(eq(bonuses.year, y), eq(bonuses.kind, 'thirteenth_month')));
  if (saved.length) return saved.reduce((s, b) => s + b.amount, 0);
  return [...(await basicPayFor(db, y)).values()].reduce((s, b) => s + thirteenthMonth(b), 0);
}

/** Replaces the year's unpaid bonuses of that kind; paid ones stay as they were. */
async function saveBonuses(
  c: Context<AuthedEnv>,
  y: number,
  kind: (typeof bonuses.$inferSelect)['kind'],
  lines: { staffId: string; basis: number; bp: number | null; amount: number; deduction?: number; refund?: number; periodStart?: string; periodEnd?: string }[],
) {
  const db = c.var.db;
  const paid = new Set(
    (await db.select({ staffId: bonuses.staffId }).from(bonuses).where(and(eq(bonuses.year, y), eq(bonuses.kind, kind), sql`${bonuses.paidAt} is not null`))).map((r) => r.staffId),
  );
  const now = nowIso();
  const fresh = lines.filter((l) => !paid.has(l.staffId) && l.basis > 0);
  await db.batch([
    auditInsert(db, { actorUserId: c.var.user.id, action: `bonus.${kind}`, entity: 'bonus_year', entityId: String(y), after: fresh }),
    db.delete(bonuses).where(and(eq(bonuses.year, y), eq(bonuses.kind, kind), isNull(bonuses.paidAt))),
    ...fresh.map((l) => db.insert(bonuses).values({ id: crypto.randomUUID(), year: y, kind, ...l, createdAt: now, createdBy: c.var.user.id })),
  ]);
  return c.json({ computed: fresh.length });
}
