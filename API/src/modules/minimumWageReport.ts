import { and, asc, eq, gte, lt, lte, sql } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { businessDayOf, daysCovered, minimumTopUp, minimumWageInsights, payWeekOf, termOn, therapistMinimumInsights, totalsOf, type Column, type CommissionSpan, type Report, type Row, type ShopDay } from '@spa/domain';
import { dailySummaries, dtr, pastTherapistWeeks, sales, staff } from '@spa/db';
import { asOf, termsFor } from '../lib/employment';
import { goLiveDate } from '../lib/pay-rules';
import { minimumWage } from '../lib/relief';
import { statementFor } from './finance';

type Db = DrizzleD1Database;
const n = (v: unknown) => Number(v ?? 0);
const addDays = (day: string, by: number) => new Date(Date.parse(`${day}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);
const one = (x: number) => (Math.round(x * 10) / 10).toFixed(1);
const monthName = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-PH', { timeZone: 'UTC', month: 'long', year: 'numeric' });

/**
 * What if Therapists were paid their Commission or the daily minimum, whichever is higher?
 * From Go-live each day worked is compared on its own. Before it only the week's total is
 * known, so those weeks are compared as a whole and their top-up is the least it could be.
 * On-call Therapists and Relief Shifts are left out; nothing here changes anyone's pay.
 */
export async function minimumWageReport(db: Db, r: { from: string; to: string; staff?: string; by?: 'month'; wage?: number }): Promise<Report> {
  const today = businessDayOf(new Date());
  const goLive = await goLiveDate(db);
  const liveFrom = r.from > goLive ? r.from : goLive;
  const firstLiveWeek = payWeekOf(goLive, 'therapist').start;
  const [wage, people, sold, worked, past, pastDays, statement] = await Promise.all([
    r.wage ?? minimumWage(db),
    db.select().from(staff),
    db
      .select({ staffId: sales.therapistId, day: sales.businessDay, commission: sql<number>`sum(${sales.commissionAmount})`, services: sql<number>`count(*)` })
      .from(sales)
      .where(and(eq(sales.status, 'paid'), gte(sales.businessDay, liveFrom), lte(sales.businessDay, r.to), lt(sales.businessDay, today)))
      .groupBy(sales.therapistId, sales.businessDay),
    db
      .selectDistinct({ staffId: dtr.staffId, day: dtr.businessDay })
      .from(dtr)
      .where(and(eq(dtr.isRelief, false), gte(dtr.businessDay, liveFrom), lte(dtr.businessDay, r.to), lt(dtr.businessDay, today))),
    // A week belongs to the dates holding most of its days: its Thursday.
    db
      .select()
      .from(pastTherapistWeeks)
      .where(and(gte(pastTherapistWeeks.weekStart, addDays(r.from, -3)), lte(pastTherapistWeeks.weekStart, addDays(r.to, -3)), lte(pastTherapistWeeks.weekStart, firstLiveWeek))),
    db
      .select({ date: dailySummaries.date, therapists: dailySummaries.therapists, services: dailySummaries.guests, commission: dailySummaries.commission })
      .from(dailySummaries)
      .where(and(gte(dailySummaries.date, r.from), lte(dailySummaries.date, r.to), lt(dailySummaries.date, goLive)))
      .orderBy(asc(dailySummaries.date)),
    statementFor(db, r.from, r.to),
  ]);

  const terms = await termsFor(db, people);
  const byId = new Map(people.map((p) => [p.id, p]));
  const counts = (staffId: string, day: string) => {
    const p = byId.get(staffId);
    if (!p || (r.staff && r.staff !== staffId)) return false;
    const as = asOf(p, termOn(terms.get(staffId)!, day));
    return as.kind === 'therapist' && !as.isOnCall;
  };

  type Span = CommissionSpan & { staffId: string; month: string; weekly: boolean };
  const spans: Span[] = [];
  const day = new Map<string, Span>();
  const at = (staffId: string, date: string) => {
    const key = `${staffId}:${date}`;
    let s = day.get(key);
    if (!s) day.set(key, (s = { staffId, month: date.slice(0, 7), days: 1, commission: 0, weekly: false }));
    return s;
  };
  for (const w of worked) if (counts(w.staffId, w.day)) at(w.staffId, w.day);
  // The shop day by day, for what fewer Therapists a day would have meant.
  const shop = new Map<string, ShopDay>(pastDays.filter((d) => d.therapists > 0).map((d) => [d.date, d]));
  const liveDay = (date: string) => {
    let d = shop.get(date);
    if (!d) shop.set(date, (d = { date, therapists: 0, services: 0, commission: 0 }));
    return d;
  };
  for (const s of sold) {
    if (!s.staffId || !counts(s.staffId, s.day)) continue;
    at(s.staffId, s.day).commission += n(s.commission);
    const d = liveDay(s.day);
    d.services += n(s.services);
    d.commission += n(s.commission);
  }
  for (const key of day.keys()) liveDay(key.slice(-10)).therapists += 1;
  spans.push(...day.values());
  for (const w of past) {
    if (!w.daysWorked || (r.staff && r.staff !== w.staffId)) continue;
    spans.push({ staffId: w.staffId, month: addDays(w.weekStart, 3).slice(0, 7), days: w.daysWorked, commission: w.gross, weekly: true });
  }

  const byMonth = r.by === 'month';
  const columns: Column[] = [
    byMonth ? { key: 'name', label: 'Month', type: 'text' } : { key: 'name', label: 'Therapist', type: 'text' },
    { key: 'days', label: 'Days worked', type: 'int', definition: 'Days clocked in, not counting relief shifts. A short day counts as a whole day.' },
    { key: 'commission', label: 'Commission', type: 'money', definition: 'What was earned for those days.' },
    { key: 'average', label: 'Average per day', type: 'money', definition: 'Commission ÷ Days worked.' },
    { key: 'topUp', label: 'Top-up', type: 'money', bold: true, definition: 'What the shop would add so that no day pays less than the minimum. Days above it are not touched and do not make up for slow ones.' },
    { key: 'total', label: 'Would be paid', type: 'money', definition: 'Commission plus Top-up.' },
    { key: 'weekly', label: 'Days from weekly totals', type: 'int', definition: 'Days from before the system was used, when only each week’s total is known. Good and slow days in the same week cancel out there, so the real top-up would be higher.' },
  ];
  const groups = new Map<string, Row>();
  for (const s of spans) {
    const key = byMonth ? s.month : s.staffId;
    const row = groups.get(key) ?? { sort: byMonth ? s.month : byId.get(s.staffId)!.displayName, name: byMonth ? monthName(s.month) : byId.get(s.staffId)!.displayName, days: 0, commission: 0, topUp: 0, weekly: 0 };
    const topUp = minimumTopUp(s, wage);
    row.days = n(row.days) + s.days;
    row.commission = n(row.commission) + s.commission;
    row.topUp = n(row.topUp) + topUp;
    row.weekly = n(row.weekly) + (s.weekly ? s.days : 0);
    groups.set(key, row);
  }
  const finish = ({ sort: _, ...row }: Row): Row => ({ ...row, average: n(row.days) ? Math.round(n(row.commission) / n(row.days)) : 0, total: n(row.commission) + n(row.topUp) });
  const rows = [...groups.values()].sort((a, b) => String(a.sort).localeCompare(String(b.sort))).map(finish);
  const totals = finish(totalsOf(columns, rows));

  const commission = n(totals.commission);
  const therapistDays = n(totals.days);
  const shopDays = [...shop.values()].sort((a, b) => a.date.localeCompare(b.date));
  const openDays = shopDays.length;
  const shifts = shopDays.reduce((s, d) => s + d.therapists, 0);
  const services = shopDays.reduce((s, d) => s + d.services, 0);
  const perDay = openDays ? shifts / openDays : 0;
  const perService = services ? shopDays.reduce((s, d) => s + d.commission, 0) / services : 0;
  const pending = statement.pending.reduce((s, x) => s + x.amount, 0);
  const summary: Report['summary'] = r.staff
    ? undefined
    : [
        { label: 'Profit now', value: statement.net, type: 'money', definition: `From Finance for the same dates${pending ? ', before expenses not yet confirmed' : ''}.` },
        { label: 'Top-up to the minimum', value: -n(totals.topUp), type: 'money' },
        { label: 'Profit after the top-up', value: statement.net - n(totals.topUp), type: 'money', bold: true },
        ...(perDay
          ? [
              { label: 'Therapists a day now', value: one(perDay), type: 'text' as const },
              { label: 'Therapists a day their commission covers', value: one(daysCovered(commission, wage) / openDays), type: 'text' as const, definition: 'At the minimum, if the same services were shared evenly.' },
            ]
          : []),
        ...(perService
          ? [
              { label: 'Services per therapist a day now', value: one(services / shifts), type: 'text' as const },
              { label: 'Services per therapist a day to reach the minimum', value: one(wage / perService), type: 'text' as const, definition: 'At the average commission per service in these dates.' },
            ]
          : []),
      ];
  const months = new Map<string, { month: string; days: number; commission: number }>();
  for (const s of spans) {
    const m = months.get(s.month) ?? { month: s.month, days: 0, commission: 0 };
    months.set(s.month, { ...m, days: m.days + s.days, commission: m.commission + s.commission });
  }
  const figures = { wage, commission, topUp: n(totals.topUp), weeklyDays: n(totals.weekly) };
  const insights = r.staff
    ? therapistMinimumInsights({ ...figures, name: byId.get(r.staff)?.displayName ?? 'This therapist', days: therapistDays })
    : minimumWageInsights({ ...figures, therapistDays, profit: statement.net, pending, days: shopDays, months: [...months.values()] });
  return {
    title: 'Minimum wage what-if',
    columns,
    rows,
    totals,
    summary,
    insights,
    note: 'A what-if only: it changes no pay. Finished days only. On-call therapists are not included. It leaves out other costs a guaranteed wage can bring, such as 13th Month Pay, holiday, overtime and night pay, and higher SSS, PhilHealth and Pag-IBIG.',
  };
}
