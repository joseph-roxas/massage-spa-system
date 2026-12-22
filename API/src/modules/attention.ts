import { Hono } from 'hono';
import { and, eq, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { ADDED_SERVICE_FREE_CANCEL_MIN, businessDayOf, certificateStatus, lastCompletedPayWeek, leaveDaysText, previousQuarter, quarterOf, weekdayOf } from '@spa/domain';
import { bookings, cashTransfers, certificates, expenses, guests, payrolls, staff, stockReturns, takeoutRequests, turnovers } from '@spa/db';
import { dtrToReviewCount } from './attendance';
import { handoverState } from '../lib/sales-cash';
import type { AuthedEnv } from '../env';
import { requireAuth, requireCapability } from '../auth/middleware';
import { quarterStatus } from './finance';
import { leaveName, leaveWaiting } from './leave';
import { refundStatus } from '../lib/refund';
import { goLiveDate } from '../lib/pay-rules';
import { ranMinutes } from './bookings';

export type AttentionItem = {
  key: string;
  /** `urgent` items are overdue or expired. */
  tone: 'urgent' | 'normal';
  title: string;
  detail: string | null;
  link: string;
};

/** A Cash Handover due this long reaches the Super Admin as urgent. */
const HANDOVER_OVERDUE_HOURS = 24;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A draft Payroll this many days past its Pay Week's end reaches the Super Admin as urgent. */
const DRAFT_OVERDUE_DAYS = 7;
const dayMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
const weekEnd = (start: string) => new Date(dayMs(start) + 6 * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => Math.round((dayMs(to) - dayMs(from)) / 86_400_000);
const shortDate = (d: string) => new Date(`${d}T00:00:00+08:00`).toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric' });

/** Everything waiting on the Super Admin, most urgent first; each item links to where it is acted on. */
export const attentionRoutes = new Hono<AuthedEnv>().get('/attention', requireAuth, requireCapability('settings.manage'), async (c) => {
  const db = c.var.db;
  const today = businessDayOf(new Date());
  const deskWeek = lastCompletedPayWeek(today, 'receptionist');
  const [requests, shortfalls, handovers, people, certs, drafts, tax, dtrToReview, cash, late, refund, draftPayrolls, goLive, cancelled, leave, returns, deskPayrolls] = await Promise.all([
    db.select({ id: takeoutRequests.id, level: takeoutRequests.level }).from(takeoutRequests).where(isNull(takeoutRequests.resolvedAt)),
    db
      .select({ id: turnovers.id })
      .from(turnovers)
      .where(and(isNotNull(turnovers.receivedAt), lt(turnovers.receivedQty, turnovers.qty), isNull(turnovers.shortfallResolvedAt))),
    db.select({ amount: cashTransfers.amount }).from(cashTransfers).where(and(eq(cashTransfers.kind, 'handover'), isNull(cashTransfers.confirmedAt))),
    db.select().from(staff).where(eq(staff.active, true)),
    db.select().from(certificates),
    db.select({ n: sql<number>`count(*)` }).from(expenses).where(eq(expenses.status, 'pending')).get(),
    quarterStatus(db, previousQuarter(quarterOf(today))),
    dtrToReviewCount(db),
    handoverState(db, today),
    db.select({ n: sql<number>`count(*)` }).from(bookings).where(and(eq(bookings.enteredLate, true), isNull(bookings.lateCheckedAt))).get(),
    refundStatus(db, today),
    db.select({ weekStart: payrolls.weekStart, kind: payrolls.kind }).from(payrolls).where(eq(payrolls.status, 'draft')),
    goLiveDate(db),
    db
      .select({ startedAt: bookings.startedAt, doneAt: bookings.doneAt })
      .from(bookings)
      .where(and(eq(bookings.status, 'cancelled'), isNull(bookings.cancelCheckedAt), isNotNull(bookings.parentBookingId))),
    leaveWaiting(db, today),
    db.select({ id: stockReturns.id }).from(stockReturns).where(isNull(stockReturns.receivedAt)),
    db.select({ staffId: payrolls.staffId }).from(payrolls).where(and(eq(payrolls.weekStart, deskWeek.start), eq(payrolls.kind, 'receptionist'))),
  ]);

  const items: AttentionItem[] = [];

  // From two weeks before payout until every Payroll carrying a refund is released (ADR 0010).
  if (refund.remind) {
    const next = refund.steps.find((s) => !s.done);
    const when = refund.daysLeft < 0 ? `payout was ${plural(-refund.daysLeft, 'day')} ago` : refund.daysLeft === 0 ? 'payout today' : `payout in ${plural(refund.daysLeft, 'day')}`;
    items.push({
      key: 'deduction-refund',
      tone: refund.urgent ? 'urgent' : 'normal',
      title: 'Government Deduction Refund',
      detail: `${refund.done} of ${refund.steps.length} steps done · ${when}${next ? ` · next: ${next.title}` : ''}`,
      link: '/payroll?tab=deferred',
    });
  }

  if (!tax.filing) {
    items.push({
      key: 'percentage-tax',
      tone: tax.daysLeft <= 7 ? 'urgent' : 'normal',
      title: `File 2551Q for ${tax.quarter}`,
      detail: `₱${(tax.tax / 100).toLocaleString('en-PH', { minimumFractionDigits: 2 })} · ${tax.daysLeft < 0 ? `${-tax.daysLeft} days late` : tax.daysLeft === 0 ? 'due today' : `due in ${plural(tax.daysLeft, 'day')}`}`,
      link: '/finance',
    });
  }

  const hoursDue = cash.dueSince ? Math.floor((Date.now() - new Date(cash.dueSince).getTime()) / 3_600_000) : 0;
  if (hoursDue >= HANDOVER_OVERDUE_HOURS) {
    const days = Math.floor(hoursDue / 24);
    items.push({
      key: 'handover-overdue',
      tone: 'urgent',
      title: 'Sales cash not handed over',
      detail: `₱${(cash.now.amount / 100).toLocaleString('en-PH', { minimumFractionDigits: 2 })} at the shop · due for ${plural(days, 'day')}`,
      link: '/cash',
    });
  }

  if (handovers.length) {
    const total = handovers.reduce((s, h) => s + h.amount, 0);
    items.push({
      key: 'handovers',
      tone: 'normal',
      title: `Confirm ${plural(handovers.length, 'cash handover')}`,
      detail: `₱${(total / 100).toLocaleString('en-PH', { minimumFractionDigits: 2 })} handed over, waiting for you`,
      link: '/cash',
    });
  }

  if (requests.length) {
    const out = requests.filter((r) => r.level === 'out').length;
    items.push({
      key: 'takeout-requests',
      tone: out ? 'urgent' : 'normal',
      title: `${plural(requests.length, 'item request')} from the shop`,
      detail: out ? `${out} out of stock` : 'Running low',
      link: '/inventory?tab=requests',
    });
  }

  if (shortfalls.length) {
    items.push({ key: 'shortfalls', tone: 'normal', title: `${plural(shortfalls.length, 'turnover')} arrived short`, detail: 'Say whether the rest is still in storage or lost', link: '/inventory?tab=requests' });
  }

  if (returns.length) {
    items.push({ key: 'stock-returns', tone: 'normal', title: `Confirm ${plural(returns.length, 'item')} sent back from the shop`, detail: 'Back in your storage once you confirm they arrived', link: '/inventory' });
  }

  // Certificates of active Therapists, expired or within 60 days.
  const therapists = people.filter((p) => p.kind === 'therapist');
  for (const p of therapists) {
    for (const cert of certs.filter((x) => x.staffId === p.id)) {
      const { status, daysLeft } = certificateStatus(cert.expiresOn, today);
      if (status !== 'expired' && status !== 'expiring') continue;
      const what = cert.type === 'doh' ? 'DOH licence' : 'NC-II';
      items.push({
        key: `certificate-${cert.id}`,
        tone: status === 'expired' ? 'urgent' : 'normal',
        title: `${p.displayName}'s ${what} ${status === 'expired' ? 'has expired' : `expires in ${plural(daysLeft!, 'day')}`}`,
        detail: status === 'expired' && cert.type === 'doh' && p.therapistClass === 'lmt' ? 'Still paid as an LMT: change the class if the licence is not renewed' : null,
        link: '/settings/staff',
      });
    }
  }

  // Government IDs missing for anyone who should be contributing (not On-call Therapists or Outside Relievers).
  const missing = people
    .filter((p) => !p.isOnCall && !p.notEnrolled && p.kind !== 'reliever')
    .map((p) => ({ name: p.displayName, ids: [!p.sssNo?.trim() && 'SSS', !p.phicNo?.trim() && 'PhilHealth', !p.pagibigNo?.trim() && 'Pag-IBIG'].filter(Boolean) }))
    .filter((p) => p.ids.length);
  if (missing.length) {
    items.push({
      key: 'government-ids',
      tone: 'normal',
      title: `Government IDs missing for ${plural(missing.length, 'staff member')}`,
      detail: missing.map((p) => `${p.name}: ${p.ids.join(', ')}`).join(' · '),
      link: '/settings/staff',
    });
  }

  const incomplete = people.filter((p) => p.kind !== 'reliever' && (!p.gender || !p.birthdate || !p.hireDate));
  if (incomplete.length) {
    items.push({
      key: 'personal-records',
      tone: 'normal',
      title: `${plural(incomplete.length, 'staff record')} incomplete`,
      detail: incomplete.map((p) => p.displayName).join(', '),
      link: '/settings/staff',
    });
  }

  const pending = Number(drafts?.n ?? 0);
  // Payrolls for a finished Pay Week still waiting for approval: nothing is paid, and held-over deductions don't count yet.
  // Weeks that ended before Go-live were paid outside the system, so a draft for one is left out.
  const unapproved = draftPayrolls.filter((p) => weekEnd(p.weekStart) < today && weekEnd(p.weekStart) >= goLive);
  if (unapproved.length) {
    const weeks = [...new Set(unapproved.map((p) => p.weekStart))].sort();
    const oldest = weeks[0]!;
    const kinds = (['therapist', 'receptionist', 'reliever'] as const)
      .filter((k) => unapproved.some((p) => p.kind === k))
      .map((k) => ({ therapist: 'Therapists', receptionist: 'Receptionist', reliever: 'Outside Reliever' })[k]);
    items.push({
      key: 'draft-payrolls',
      // A week left unapproved for another full week is overdue.
      tone: daysBetween(weekEnd(oldest), today) > DRAFT_OVERDUE_DAYS ? 'urgent' : 'normal',
      title: `Approve ${plural(unapproved.length, 'payroll')} still in draft`,
      detail: `${kinds.join(' and ')} · ${plural(weeks.length, 'week')}, oldest the week of ${shortDate(oldest)}`,
      link: `/payroll?week=${oldest}`,
    });
  }

  // The Receptionist takes their pay from the shop's cash once it is approved, usually on Tuesday, so from Monday
  // the owner is told when last week's Payroll isn't generated yet. Once it is, the draft reminder above takes over.
  const notGenerated = people.filter(
    (p) => p.kind === 'receptionist' && p.hireDate !== null && p.hireDate <= deskWeek.end && !deskPayrolls.some((x) => x.staffId === p.id),
  );
  if (notGenerated.length && weekdayOf(today) !== 0 && deskWeek.end >= goLive) {
    items.push({
      key: 'receptionist-payroll',
      tone: 'normal',
      title: 'Generate the receptionist’s payroll',
      detail: `Week of ${shortDate(deskWeek.start)} · ${notGenerated.map((p) => p.displayName).join(', ')} can take the pay once you approve it`,
      link: `/payroll?week=${deskWeek.start}`,
    });
  }

  if (leave.pending.length) {
    items.push({
      key: 'leave-requests',
      // Someone has to cover the desk: a day off today, tomorrow or already past can't wait.
      tone: daysBetween(today, leave.pending[0]!.day) <= 1 ? 'urgent' : 'normal',
      title: `${plural(leave.pending.length, 'leave request')} to approve`,
      detail: leave.pending.map((l) => `${l.displayName}: ${leaveName(l)} on ${shortDate(l.day)}`).join(' · '),
      link: '/leave',
    });
  }
  if (leave.due.length) {
    items.push({
      key: 'leave-payouts',
      tone: 'normal',
      title: 'Unused Service Incentive Leave to pay in cash',
      detail: leave.due.map((l) => `${l.displayName}: ${leaveDaysText(l.unused)} of ${l.year}, ₱${(l.amount / 100).toLocaleString('en-PH', { minimumFractionDigits: 2 })}`).join(' · '),
      link: '/leave',
    });
  }

  if (dtrToReview) {
    items.push({ key: 'dtr-review', tone: 'normal', title: `${plural(dtrToReview, 'time record')} to review`, detail: 'Added by hand, corrected, or never clocked out', link: '/dtr?tab=review' });
  }
  const lateEntries = Number(late?.n ?? 0);
  if (lateEntries) {
    items.push({ key: 'late-entries', tone: 'normal', title: `${plural(lateEntries, 'guest')} entered late`, detail: 'Recorded after the Therapist started; check the times', link: '/' });
  }
  if (cancelled.length) {
    // Past the free minutes, a cancel is only for a Service entered by mistake: ask the Therapist.
    const long = cancelled.filter((b) => ranMinutes(b) > ADDED_SERVICE_FREE_CANCEL_MIN).length;
    items.push({
      key: 'cancelled-added',
      tone: long ? 'urgent' : 'normal',
      title: `${plural(cancelled.length, 'added service')} cancelled by the desk`,
      detail: long ? `${long} had run over ${ADDED_SERVICE_FREE_CANCEL_MIN} minutes; check with the Therapist` : 'Not charged; check the reasons',
      link: '/',
    });
  }
  // An Unpaid Cancellation of a Home Service stays until the Super Admin clears the customer's flag.
  const unpaid = await db.select({ name: guests.name }).from(guests).where(isNotNull(guests.unpaidFlagAt));
  if (unpaid.length) {
    items.push({
      key: 'unpaid-cancellations',
      tone: 'urgent',
      title: `${plural(unpaid.length, 'unpaid cancellation')} of a home service`,
      detail: unpaid.map((g) => g.name).join(', '),
      link: '/home-service',
    });
  }
  if (pending) items.push({ key: 'expense-drafts', tone: 'normal', title: `${plural(pending, 'expense')} to confirm`, detail: 'Royalty, employer contributions and recurring bills', link: '/expenses' });

  items.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === 'urgent' ? -1 : 1));
  return c.json({ items });
});
