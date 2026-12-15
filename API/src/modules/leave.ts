import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { businessDayOf, daysAs, INCENTIVE_LEAVE_FROM, lastCompletedPayWeek, LEAVE_KIND_NAMES, leaveDaysText, leaveFrom, PAID_LEAVE_DAYS, paidLeaveLeft, payWeekOf, weekdayOf, weekFrom, yearOf } from '@spa/domain';
import { dtr, holidays, LEAVE_KINDS, leavePayouts, leaveRequests, payrollAdjustments, staff } from '@spa/db';
import type { AuthedEnv } from '../env';
import { requireAuth, requireCapability } from '../auth/middleware';
import { auditInsert } from '../lib/audit';
import { kindOn, termsFor, termsOf, type TermRow } from '../lib/employment';
import { fail, invalidInput } from '../lib/http';
import { fixedWeeks, holdsReceptionist, leaveYears, openWeekFrom, payoutsOf, requestsOf, sickFileBy, sickOpenFrom, type LeaveRow, type LeaveYear } from '../lib/leave';
import { receptionistRules } from '../lib/relief';
import { nowIso } from '../lib/time';
import { isoDate } from '../lib/validation';
import { refreshDraftFor } from './payroll';

type Db = DrizzleD1Database;
type Staff = typeof staff.$inferSelect;

const today = () => businessDayOf(new Date());
const dateText = (d: string) => new Date(`${d}T00:00:00+08:00`).toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', year: 'numeric' });

const note = z.string().trim().min(3, 'Give a short reason.').max(300);
const fileBody = z.object({ day: isoDate, kind: z.enum(LEAVE_KINDS), forIllness: z.boolean().default(false), reason: note }).refine((b) => !b.forIllness || b.kind === 'incentive', 'Only Service Incentive Leave is marked as used for illness.');
const noteBody = z.object({ reason: note });

/** "Service Incentive Leave (for illness)". */
export const leaveName = (r: Pick<LeaveRow, 'kind' | 'forIllness'>) => `${LEAVE_KIND_NAMES[r.kind]}${r.forIllness ? ' (for illness)' : ''}`;

/** Why this day can't be leave for this person, or null. Checked when filed and again when approved. */
async function dayProblem(db: Db, person: Staff, terms: readonly TermRow[], day: string, kind: LeaveRow['kind']): Promise<string | null> {
  if ((person.hireDate && day < person.hireDate) || kindOn(person, terms, day) !== 'receptionist') return `${person.displayName} is not the Receptionist on ${dateText(day)}.`;
  if (!person.active && (!person.resignedOn || day > person.resignedOn)) return `${person.displayName} no longer works here on ${dateText(day)}.`;
  const [rules, worked, holiday] = await Promise.all([
    receptionistRules(db),
    db.select({ id: dtr.id }).from(dtr).where(and(eq(dtr.staffId, person.id), eq(dtr.businessDay, day))).get(),
    db.select({ type: holidays.type }).from(holidays).where(eq(holidays.date, day)).get(),
  ]);
  if (weekdayOf(day) === rules.restWeekday) return `${dateText(day)} is the Rest Day, so it needs no leave.`;
  if (worked) return `There is a time record on ${dateText(day)}, so it can’t be a leave day.`;
  if (kind !== 'unpaid') {
    if (!person.hireDate) return `${person.displayName} has no hire date, and paid leave needs one year of service. Ask the owner to add it under Settings → Staff.`;
    const from = leaveFrom(kind, person.hireDate);
    if (day < from) return `${LEAVE_KIND_NAMES[kind]} for ${person.displayName} starts on ${dateText(from)}.`;
    if (holiday?.type === 'regular') return `${dateText(day)} is a Regular Holiday, which is paid even when not worked. No paid leave is needed.`;
  }
  return null;
}

/** Planned leave is filed at least a day ahead; illness from the day itself until 2 days after they are back. Null when in time. */
async function lateProblem(db: Db, person: Staff, day: string, ill: boolean): Promise<string | null> {
  if (!ill) return day > today() ? null : 'File this leave at least one day before the day off.';
  if (day > today()) return 'File sick days on the day itself or after, not ahead.';
  const limit = await sickFileBy(db, person.id, day);
  if (!limit || today() <= limit.by) return null;
  return `You came back to work on ${dateText(limit.back)}, so the sick day of ${dateText(day)} had to be filed by ${dateText(limit.by)}. It stays unpaid.`;
}

/** The days of this kind still left to file in a year's balance. */
const leftOf = (balance: LeaveYear | undefined, kind: 'incentive' | 'sick') => (kind === 'sick' ? balance?.sick?.left : balance?.left) ?? 0;

const requestOut = (r: LeaveRow, fixed: ReadonlySet<string>) => ({
  id: r.id,
  staffId: r.staffId,
  day: r.day,
  kind: r.kind,
  forIllness: r.forIllness,
  status: r.status,
  reason: r.reason,
  payWeekStart: r.payWeekStart,
  /** On an approved Payroll: it can no longer be cancelled. */
  paid: !!r.payWeekStart && fixed.has(r.payWeekStart),
  filedAt: r.filedAt,
  decidedAt: r.decidedAt,
  decisionNote: r.decisionNote,
});

const me = (c: Context<AuthedEnv>) => c.var.db.select().from(staff).where(eq(staff.userId, c.var.user.id)).get();

/** A request with its person, or undefined. */
const requestWithPerson = (db: Db, id: string) =>
  db.select({ request: leaveRequests, person: staff }).from(leaveRequests).innerJoin(staff, eq(staff.id, leaveRequests.staffId)).where(eq(leaveRequests.id, id)).get();

/** Declines or cancels a request; the Receptionist sees the note. */
async function settle(c: Context<AuthedEnv>, row: LeaveRow, status: 'declined' | 'cancelled', decisionNote: string | null) {
  const db = c.var.db;
  await db.batch([
    db
      .update(leaveRequests)
      .set({ status, decidedAt: nowIso(), decidedBy: c.var.user.id, decisionNote, payWeekStart: null })
      .where(and(eq(leaveRequests.id, row.id), eq(leaveRequests.status, row.status))),
    auditInsert(db, {
      actorUserId: c.var.user.id,
      action: status === 'declined' ? 'leave.decline' : 'leave.cancel',
      entity: 'leave',
      entityId: row.id,
      before: { status: row.status, day: row.day, kind: row.kind },
      after: { status },
      reason: decisionNote ?? undefined,
    }),
  ]);
  const warning = row.payWeekStart ? await refreshDraftFor(db, row.staffId, row.payWeekStart, c.var.user.id) : null;
  return c.json({ ok: true, warning });
}

export const leaveRoutes = new Hono<AuthedEnv>()
  .use('/me/leave', requireAuth, requireCapability('leave.file'))
  .use('/me/leave/*', requireAuth, requireCapability('leave.file'))
  .use('/leave', requireAuth, requireCapability('leave.approve'))
  .use('/leave/*', requireAuth, requireCapability('leave.approve'))

  // ---------------------------------------------------------------- My Leave

  /** One's own leave: what is left this year and next, and every day filed. */
  .get('/me/leave', async (c) => {
    const db = c.var.db;
    const person = await me(c);
    if (!person) return c.json({ staff: null, canFile: false, limits: null, years: [], requests: [] });
    const [terms, requests, payouts, fixed, sickOpen] = await Promise.all([termsOf(db, person), requestsOf(db, person.id), payoutsOf(db, person.id), fixedWeeks(db, person.id), sickOpenFrom(db, person.id, today())]);
    const limits = {
      today: today(),
      to: `${yearOf(today()) + 1}-12-31`,
      /** The first day of each kind for them; null without a hire date. */
      incentiveFrom: person.hireDate && leaveFrom('incentive', person.hireDate),
      sickFrom: person.hireDate && leaveFrom('sick', person.hireDate),
      /** The earliest sick day still in time to file; null when every missed day is. */
      sickOpenFrom: sickOpen,
    };
    return c.json({
      staff: { displayName: person.displayName },
      canFile: holdsReceptionist(person, terms),
      limits,
      // Next year too: leave can be filed ahead.
      years: leaveYears(person, terms, requests, payouts, today(), yearOf(today()) + 1),
      requests: requests.map((r) => requestOut(r, fixed)),
    });
  })

  .post('/me/leave', zValidator('json', fileBody, invalidInput), async (c) => {
    const db = c.var.db;
    const { day, kind, forIllness, reason } = c.req.valid('json');
    const person = await me(c);
    if (!person) return fail(c, 409, 'not_linked', 'Your login is not linked to a staff record yet. Ask the owner to link it under Settings → Staff.');
    const terms = await termsOf(db, person);
    if (!holdsReceptionist(person, terms)) return fail(c, 409, 'not_receptionist', 'Only the Receptionist files leave here.');
    if (yearOf(day) > yearOf(today()) + 1) return fail(c, 400, 'invalid_date', 'Leave can be filed up to the end of next year.');
    const problem = await dayProblem(db, person, terms, day, kind);
    if (problem) return fail(c, 409, 'invalid_day', problem);
    const late = await lateProblem(db, person, day, kind === 'sick' || forIllness);
    if (late) return fail(c, 409, 'not_in_time', late);
    const [requests, payouts] = await Promise.all([requestsOf(db, person.id), payoutsOf(db, person.id)]);
    if (requests.some((r) => r.day === day && (r.status === 'pending' || r.status === 'approved'))) return fail(c, 409, 'already_filed', `You already filed leave for ${dateText(day)}.`);
    const balance = leaveYears(person, terms, requests, payouts, today(), yearOf(day)).find((y) => y.year === yearOf(day));
    // Service Incentive Leave they can take on this day; before it starts there is none.
    const incentiveLeft = person.hireDate && day >= leaveFrom('incentive', person.hireDate) ? leftOf(balance, 'incentive') : 0;
    const sickLeft = person.hireDate && day >= leaveFrom('sick', person.hireDate) ? leftOf(balance, 'sick') : 0;
    if (kind === 'unpaid' && incentiveLeft) return fail(c, 409, 'incentive_left', `Service Incentive Leave is still left: ${incentiveLeft} of the ${PAID_LEAVE_DAYS} days of ${yearOf(day)}. Use it first; unpaid leave is for when none is left.`);
    if (kind === 'sick' && !sickLeft) return fail(c, 409, 'none_left', `All ${PAID_LEAVE_DAYS} days of Sick Leave of ${yearOf(day)} are used or waiting for approval.${incentiveLeft ? ' You can use Service Incentive Leave instead.' : ''}`);
    if (kind === 'incentive' && !incentiveLeft) return fail(c, 409, 'none_left', `All ${PAID_LEAVE_DAYS} days of Service Incentive Leave of ${yearOf(day)} are used or waiting for approval.${forIllness ? '' : ' You can still file unpaid leave.'}`);
    if (forIllness && sickLeft) return fail(c, 409, 'sick_left', `Sick Leave is still left: ${sickLeft} of the ${PAID_LEAVE_DAYS} days of ${yearOf(day)}. File this as Sick Leave.`);
    const id = crypto.randomUUID();
    await db.batch([
      db.insert(leaveRequests).values({ id, staffId: person.id, day, kind, forIllness, reason, status: 'pending', filedAt: nowIso(), filedBy: c.var.user.id }),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'leave.file', entity: 'leave', entityId: id, after: { staffId: person.id, day, kind, forIllness, reason } }),
    ]);
    // A failed email must not lose the request: it is under Needs Attention either way.
    try {
      await c.var.notifier.leaveFiled({ name: person.displayName, day, leave: leaveName({ kind, forIllness }) });
    } catch (err) {
      console.error('Leave notification failed', err);
    }
    return c.json({ id }, 201);
  })

  /** Withdraw a request the owner has not decided yet. */
  .post('/me/leave/:id/withdraw', async (c) => {
    const person = await me(c);
    const row = await requestWithPerson(c.var.db, c.req.param('id'));
    if (!person || row?.person.id !== person.id) return fail(c, 404, 'not_found', 'Leave not found.');
    if (row.request.status !== 'pending') return fail(c, 409, 'decided', 'This one is already decided. Ask the owner to cancel it.');
    return settle(c, row.request, 'cancelled', null);
  })

  // ------------------------------------------------------------------- Leave

  /** Everyone's leave: requests, what is left, and unused leave due in cash. */
  .get('/leave', async (c) => {
    const db = c.var.db;
    const [people, requests, payouts] = await Promise.all([db.select().from(staff).orderBy(asc(staff.displayName)), requestsOf(db), payoutsOf(db)]);
    const terms = await termsFor(db, people);
    const involved = people.filter((p) => terms.get(p.id)!.some((t) => t.kind === 'receptionist') || requests.some((r) => r.staffId === p.id) || payouts.some((x) => x.staffId === p.id));
    const fixed = new Map(await Promise.all(involved.map(async (p) => [p.id, await fixedWeeks(db, p.id)] as const)));
    const nameOf = (id: string) => people.find((p) => p.id === id)!.displayName;
    /** This year, or a later one they have already filed for. */
    const latestYear = (id: string) => Math.max(yearOf(today()), ...requests.filter((r) => r.staffId === id).map((r) => yearOf(r.day)));
    return c.json({
      people: involved
        .map((p) => ({ staffId: p.id, displayName: p.displayName, receptionist: holdsReceptionist(p, terms.get(p.id)!), years: leaveYears(p, terms.get(p.id)!, requests, payouts, today(), latestYear(p.id)) }))
        .filter((p) => p.receptionist || p.years.length),
      requests: requests.map((r) => ({ ...requestOut(r, fixed.get(r.staffId)!), displayName: nameOf(r.staffId) })),
      payouts: payouts.map(({ id, staffId, year, earned, unused, dailyRate, amount, weekStart }) => ({
        id,
        displayName: nameOf(staffId),
        year,
        earned,
        unused,
        dailyRate,
        amount,
        weekStart,
        /** On an approved Payroll: it can no longer be taken off. */
        paid: fixed.get(staffId)!.has(weekStart),
      })),
    });
  })

  /** Approved paid leave goes on its own Pay Week's Payroll, or the next one not approved yet. */
  .post('/leave/:id/approve', async (c) => {
    const db = c.var.db;
    const row = await requestWithPerson(db, c.req.param('id'));
    if (!row) return fail(c, 404, 'not_found', 'Leave not found.');
    const { request: r, person } = row;
    if (r.status !== 'pending') return fail(c, 409, 'decided', 'This leave was already decided or withdrawn.');
    const terms = await termsOf(db, person);
    const problem = await dayProblem(db, person, terms, r.day, r.kind);
    if (problem) return fail(c, 409, 'invalid_day', `${problem} Decline this request instead.`);
    let payWeekStart: string | null = null;
    if (r.kind !== 'unpaid') {
      const [requests, payouts, fixed] = await Promise.all([requestsOf(db, person.id), payoutsOf(db, person.id), fixedWeeks(db, person.id)]);
      const balance = leaveYears(person, terms, requests, payouts, today(), yearOf(r.day)).find((y) => y.year === yearOf(r.day));
      // Days already taken or paid in cash can't be approved again.
      const taken = r.kind === 'sick' ? { approved: balance?.sick?.approved ?? 0, paidOut: 0 } : { approved: balance?.approved ?? 0, paidOut: balance?.paidOut ?? 0 };
      if (!balance || !paidLeaveLeft({ ...taken, pending: 0 })) return fail(c, 409, 'none_left', `No ${LEAVE_KIND_NAMES[r.kind]} of ${yearOf(r.day)} is left. Decline this request instead.`);
      payWeekStart = openWeekFrom(fixed, payWeekOf(r.day, 'receptionist').start);
      if (!daysAs(terms, 'receptionist', weekFrom(payWeekStart)).length) {
        return fail(c, 409, 'payroll_fixed', `The Payroll that would pay this day is already approved, and ${person.displayName} has changed role since. Send that Payroll back to draft first.`);
      }
    }
    await db.batch([
      db
        .update(leaveRequests)
        .set({ status: 'approved', payWeekStart, decidedAt: nowIso(), decidedBy: c.var.user.id })
        .where(and(eq(leaveRequests.id, r.id), eq(leaveRequests.status, 'pending'))),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'leave.approve', entity: 'leave', entityId: r.id, after: { day: r.day, kind: r.kind, payWeekStart } }),
    ]);
    const warning = payWeekStart ? await refreshDraftFor(db, person.id, payWeekStart, c.var.user.id) : null;
    return c.json({ ok: true, payWeekStart, warning });
  })

  .post('/leave/:id/decline', zValidator('json', noteBody, invalidInput), async (c) => {
    const row = await requestWithPerson(c.var.db, c.req.param('id'));
    if (!row) return fail(c, 404, 'not_found', 'Leave not found.');
    if (row.request.status !== 'pending') return fail(c, 409, 'decided', 'This leave was already decided or withdrawn.');
    return settle(c, row.request, 'declined', c.req.valid('json').reason);
  })

  /** Takes back an approval, e.g. they came to work after all; the day can be used again. Not once its Payroll is approved. */
  .post('/leave/:id/cancel', zValidator('json', noteBody, invalidInput), async (c) => {
    const db = c.var.db;
    const row = await requestWithPerson(db, c.req.param('id'));
    if (!row) return fail(c, 404, 'not_found', 'Leave not found.');
    const { request: r, person } = row;
    if (r.status !== 'approved') return fail(c, 409, 'not_approved', 'Only approved leave can be cancelled.');
    if (r.payWeekStart && (await fixedWeeks(db, person.id)).has(r.payWeekStart)) {
      return fail(c, 409, 'payroll_fixed', `This day is on the Payroll for the week of ${dateText(r.payWeekStart)}, which is already approved. Send it back to draft first.`);
    }
    return settle(c, r, 'cancelled', c.req.valid('json').reason);
  })

  // ------------------------------------------------------ Unused leave in cash

  /** Puts a year's unused Service Incentive Leave on the person's next Payroll as an Adjustment, so it is not basic pay. */
  .post('/leave/payouts', zValidator('json', z.object({ staffId: z.string().min(1), year: z.number().int().min(2020).max(2100) }), invalidInput), async (c) => {
    const db = c.var.db;
    const { staffId, year } = c.req.valid('json');
    const person = await db.select().from(staff).where(eq(staff.id, staffId)).get();
    if (!person) return fail(c, 404, 'not_found', 'Staff member not found.');
    const [terms, requests, payouts, fixed] = await Promise.all([termsOf(db, person), requestsOf(db, person.id), payoutsOf(db, person.id), fixedWeeks(db, person.id)]);
    const balance = leaveYears(person, terms, requests, payouts, today()).find((y) => y.year === year);
    if (!balance?.due) return fail(c, 409, 'nothing_due', `No unused leave of ${year} is due to ${person.displayName}.`);
    if (balance.pending) return fail(c, 409, 'pending', `Approve or decline ${person.displayName}’s waiting leave of ${year} first: it changes what is unused.`);
    const { due } = balance;

    const current = terms.at(-1)!;
    const latest = (kind: 'receptionist' | 'therapist') => [payWeekOf(due.until, kind).start, lastCompletedPayWeek(today(), kind).start].sort().at(-1)!;
    // After a role change: the last Receptionist Payroll while it is still open, otherwise the new role's.
    const ownWeek = latest('receptionist');
    let weekStart: string;
    if (current.kind === 'receptionist') weekStart = openWeekFrom(fixed, ownWeek);
    else if (!fixed.has(ownWeek) && daysAs(terms, 'receptionist', weekFrom(ownWeek)).length) weekStart = ownWeek;
    else if (current.kind === 'therapist' && !current.isOnCall && person.active) weekStart = openWeekFrom(fixed, latest('therapist'));
    else return fail(c, 409, 'no_payroll', `${person.displayName} has no weekly Payroll to put this on. Send the last Receptionist Payroll back to draft, then try again.`);

    const now = nowIso();
    const adjustmentId = crypto.randomUUID();
    const payout = { id: crypto.randomUUID(), staffId, year, earned: due.earned, unused: due.unused, dailyRate: due.dailyRate, amount: due.amount, weekStart, adjustmentId, createdAt: now, createdBy: c.var.user.id };
    await db.batch([
      db.insert(payrollAdjustments).values({
        id: adjustmentId,
        weekStart,
        staffId,
        label: `Unused Service Incentive Leave ${year} (${leaveDaysText(due.unused)})`,
        amount: due.amount,
        reason: `Service Incentive Leave up to ${due.until}`,
        createdAt: now,
        createdBy: c.var.user.id,
      }),
      db.insert(leavePayouts).values(payout),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'leave.payout', entity: 'leave_payout', entityId: payout.id, after: payout }),
    ]);
    const warning = await refreshDraftFor(db, staffId, weekStart, c.var.user.id);
    return c.json({ id: payout.id, weekStart, amount: due.amount, warning }, 201);
  })

  .delete('/leave/payouts/:id', async (c) => {
    const db = c.var.db;
    const row = await db.select().from(leavePayouts).where(eq(leavePayouts.id, c.req.param('id'))).get();
    if (!row) return fail(c, 404, 'not_found', 'Payment not found.');
    if ((await fixedWeeks(db, row.staffId)).has(row.weekStart)) return fail(c, 409, 'payroll_fixed', `The Payroll for the week of ${dateText(row.weekStart)} is already approved. Send it back to draft first.`);
    await db.batch([
      db.delete(leavePayouts).where(eq(leavePayouts.id, row.id)),
      db.delete(payrollAdjustments).where(eq(payrollAdjustments.id, row.adjustmentId)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'leave.payout_remove', entity: 'leave_payout', entityId: row.id, before: row }),
    ]);
    const warning = await refreshDraftFor(db, row.staffId, row.weekStart, c.var.user.id);
    return c.json({ ok: true, warning });
  });

/** What leave waits on the Super Admin: requests to decide, and unused leave due in cash. */
export async function leaveWaiting(db: Db, day: string) {
  const pending = await db
    .select({ day: leaveRequests.day, kind: leaveRequests.kind, forIllness: leaveRequests.forIllness, displayName: staff.displayName })
    .from(leaveRequests)
    .innerJoin(staff, eq(staff.id, leaveRequests.staffId))
    .where(eq(leaveRequests.status, 'pending'))
    .orderBy(asc(leaveRequests.day));
  // Nothing can be due in cash before the first year of paid leave.
  if (day < INCENTIVE_LEAVE_FROM) return { pending, due: [] };
  const people = await db.select().from(staff).where(sql`${staff.kind} = 'receptionist' or ${staff.id} in (select staff_id from employment_terms where kind = 'receptionist')`);
  const [terms, requests, payouts] = await Promise.all([termsFor(db, people), requestsOf(db), payoutsOf(db)]);
  const due = people.flatMap((p) =>
    leaveYears(p, terms.get(p.id)!, requests, payouts, day).flatMap((y) => (y.due ? [{ displayName: p.displayName, year: y.year, unused: y.due.unused, amount: y.due.amount }] : [])),
  );
  return { pending, due };
}
