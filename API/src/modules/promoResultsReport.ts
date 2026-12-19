import { and, desc, eq, gte, lt, lte, max, sql } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { averageDay, businessDayOf, clock, normalDay, PROMO_VERDICTS, promoResult, promoRunInsight, promoRunsOn, promoTiming, signedPercent, weekdaysText, type Column, type PromoDay, type PromoRun, type Report, type Row } from '@spa/domain';
import { bookings, businessDays, dailySummaries, holidays, promos, sales, services } from '@spa/db';

type Db = DrizzleD1Database;
const n = (v: unknown) => Number(v ?? 0);
const addDays = (day: string, by: number) => new Date(Date.parse(`${day}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);
const shortDate = (d: string, year = false) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) });
const earlier = (a: string, b: string) => (a < b ? a : b);
/** A year of history, with the 8 weeks before it. */
const HISTORY_DAYS = 365 + 56;

const dayFigures = { date: sales.businessDay, guests: sql<number>`count(*)`, sales: sql<number>`sum(${sales.serviceAmount})`, commission: sql<number>`sum(${sales.commissionAmount})` };

/** Every finished day the shop was open from `from` on: its Sales, or its Daily Summary before Go-live. */
async function openDays(db: Db, from: string, today: string): Promise<PromoDay[]> {
  const [opened, sold, past] = await Promise.all([
    db.select({ date: businessDays.date }).from(businessDays).where(and(gte(businessDays.date, from), lt(businessDays.date, today))),
    db.select(dayFigures).from(sales).where(and(eq(sales.status, 'paid'), gte(sales.businessDay, from), lt(sales.businessDay, today))).groupBy(sales.businessDay),
    db.select().from(dailySummaries).where(and(gte(dailySummaries.date, from), lt(dailySummaries.date, today))),
  ]);
  const days = new Map<string, PromoDay>();
  for (const d of opened) days.set(d.date, { date: d.date, guests: 0, sales: 0, commission: 0, timed: true });
  for (const d of past) if (d.guests > 0) days.set(d.date, { date: d.date, guests: d.guests, sales: d.cash + d.gcash - d.foc, commission: d.commission, timed: false });
  for (const d of sold) days.set(d.date, { date: d.date, guests: n(d.guests), sales: n(d.sales), commission: n(d.commission), timed: true });
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Each run of a Promo in these dates, against ordinary days: the same weekdays in the 4 (and 8) weeks
 * before it, without Holidays and days another Promo ran. A run is always judged whole, even when the
 * dates chosen cover only part of it.
 */
export async function promoResultsReport(db: Db, r: { from: string; to: string }): Promise<Report> {
  const today = businessDayOf(new Date());
  const yesterday = addDays(today, -1);
  const [rows, soldWith, holidayRows] = await Promise.all([
    db.select({ promo: promos, serviceName: services.name }).from(promos).innerJoin(services, eq(services.id, promos.serviceId)).orderBy(desc(promos.validFrom)),
    db
      .select({ id: sales.discountRef, last: max(sales.businessDay), used: sql<number>`count(*)`, discounts: sql<number>`sum(${sales.discountAmount})` })
      .from(sales)
      .where(and(eq(sales.discountType, 'promo'), eq(sales.status, 'paid'), lt(sales.businessDay, today)))
      .groupBy(sales.discountRef),
    db.select({ date: holidays.date }).from(holidays),
  ]);
  const sold = new Map(soldWith.map((s) => [s.id, s]));
  // A Promo switched off early ran until its last Sale; switched off and never used, it didn't run.
  const runs = rows.flatMap(({ promo, serviceName }) => {
    const s = sold.get(promo.id);
    if (!promo.active && !s?.last) return [];
    return [{ ...promo, validTo: promo.active ? promo.validTo : earlier(promo.validTo, s!.last!), serviceName, used: n(s?.used), discounts: n(s?.discounts) }];
  });
  const shown = runs.filter((p) => p.validFrom <= earlier(r.to, yesterday) && p.validTo >= r.from);

  const holiday = new Set(holidayRows.map((h) => h.date));
  /** Not an ordinary day: a Holiday, or a day a Promo other than `own` ran. */
  const skipBut = (own?: string) => (date: string) => holiday.has(date) || runs.some((p) => p.id !== own && promoRunsOn(p, date));
  const days = await openDays(db, addDays(shown.reduce((m, p) => earlier(m, p.validFrom), today), -HISTORY_DAYS), today);

  const columns: Column[] = [
    { key: 'name', label: 'Promo', type: 'text' },
    { key: 'terms', label: 'What it gave', type: 'text' },
    { key: 'from', label: 'First day', type: 'date' },
    { key: 'to', label: 'Last day', type: 'date' },
    { key: 'days', label: 'Days', type: 'int', definition: 'Finished days the shop was open and the promo ran.' },
    { key: 'used', label: 'Used by', type: 'int', definition: 'Services sold with it. Only known from go-live on.' },
    { key: 'discounts', label: 'Discounts', type: 'money', definition: 'What those services had taken off.' },
    { key: 'guests', label: 'Guests a day', type: 'text', definition: 'Over the whole day, not only its hours or its service. Each service counts as one guest.' },
    { key: 'normal', label: 'Normal', type: 'text', definition: 'Guests a day on the same weekdays in the 4 weeks before, leaving out holidays and other promos’ days, and how far the promo’s days were from it.' },
    { key: 'verdict', label: 'Was it worth it?', type: 'text', bold: true, definition: 'Worth it means the extra guests brought in more, after commission, than the discounts cost. Too early to tell means under 14 days, or a change no bigger than the shop’s usual ups and downs.' },
  ];

  const results = await Promise.all(
    shown.map(async (p) => {
      const run: PromoRun = { from: p.validFrom, to: earlier(p.validTo, yesterday), weekdays: p.weekdays, running: p.active && p.validTo >= today, used: p.used, discounts: p.discounts };
      const skip = skipBut(p.id);
      const result = promoResult(run, days, skip);

      // Its hours only, on days with service times; no normal while any of the weeks before has days without them.
      const startedAt = sql<string>`strftime('%H:%M', ${bookings.startedAt}, '+8 hours')`;
      const inHours = await db
        .select(dayFigures)
        .from(sales)
        .innerJoin(bookings, eq(bookings.id, sales.bookingId))
        .where(and(eq(sales.status, 'paid'), gte(sales.businessDay, addDays(run.from, -56)), lte(sales.businessDay, run.to), gte(startedAt, p.startTime), lte(startedAt, p.endTime)))
        .groupBy(sales.businessDay);
      const byDate = new Map(inHours.map((d) => [d.date, d]));
      const hourDays = days
        .filter((d) => d.timed)
        .map((d): PromoDay => {
          const x = byDate.get(d.date);
          return { date: d.date, guests: n(x?.guests), sales: n(x?.sales), commission: n(x?.commission), timed: true };
        });
      const open = hourDays.filter((d) => d.date <= run.to && promoRunsOn(p, d.date));
      const normalHours = (weeks: number) =>
        days.some((d) => !d.timed && d.date < run.from && d.date >= addDays(run.from, -7 * weeks)) ? null : normalDay(hourDays, open, run.from, weeks, skip);

      const title = `${p.name}, ${shortDate(p.validFrom)} – ${shortDate(p.validTo, true)}`;
      const row: Row = {
        id: p.id,
        name: p.name,
        terms: `${p.percentBp / 100}% off ${p.serviceName}, ${clock(p.startTime)} to ${clock(p.endTime)}, ${weekdaysText(p.weekdays)}`,
        from: p.validFrom,
        to: p.validTo,
        days: result.open,
        used: p.used,
        discounts: p.discounts,
        guests: result.during ? result.during.guests.toFixed(1) : null,
        normal: result.normal && result.move !== null ? `${result.normal.guests.toFixed(1)} (${signedPercent(result.move)})` : null,
        verdict: PROMO_VERDICTS[result.verdict],
      };
      return { row, insight: promoRunInsight(title, run, result, { during: averageDay(open), normal: normalHours(4), normal8: normalHours(8) }) };
    }),
  );

  const anyPromo = skipBut();
  const timing = promoTiming(days.filter((d) => d.date >= addDays(today, -365) && !anyPromo(d.date)));
  return {
    title: 'Promo results',
    columns,
    rows: results.map((x) => x.row),
    insights: [...results.map((x) => x.insight), ...(timing ? [timing] : [])],
    note: 'It shows what happened, not proof that the promo caused it: weather, paydays and events move guests too. Laundry, supplies and royalty are left out of what the extra guests brought in. Finished days only.',
  };
}
