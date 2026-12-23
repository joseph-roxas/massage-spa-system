import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { and, asc, eq, gt, gte, inArray, isNotNull, lte, ne, notInArray, sql } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import {
  businessDayOf,
  toManila,
  salesCashAtCloses,
  warnKey,
  tagKey,
  HOME_SERVICE_TAG,
  choosesReportDates,
  FOC_LABELS,
  parseLaundryBreakdown,
  focGroup,
  REPORTS,
  reportsFor,
  serviceTimes,
  totalsOf,
  withSubtotals,
  type Column,
  type FocGroup,
  type Report,
  type ReportName,
  type Row,
} from '@spa/domain';
import {
  bonuses,
  bookings,
  businessDays,
  cashOuts,
  cashTransfers,
  dtr,
  expenseCategories,
  expenses,
  homeTrips,
  items,
  payments,
  payrollReleases,
  payrolls,
  sales,
  services,
  staff,
  stockIns,
  stockOuts,
  therapistChanges,
  voucherPayments,
  voucherSales,
  dailySummaries,
  rejects,
  rooms,
} from '@spa/db';
import type { AuthedEnv } from '../env';
import { asOf, heldBetween, kindOn, termsFor } from '../lib/employment';
import { fail, invalidInput } from '../lib/http';
import { isoDate } from '../lib/validation';
import { requireAuth } from '../auth/middleware';
import { minimumWageReport } from './minimumWageReport';
import { promoResultsReport } from './promoResultsReport';
import { netSalesCashBefore, salesCashAtStartOf } from '../lib/sales-cash';

type Db = DrizzleD1Database;
type Range = { from: string; to: string; therapist?: string; guest?: string; method?: 'cash' | 'gcash' | 'voucher'; staff?: string; by?: 'month'; wage?: number; source?: 'shop' | 'other' };

const CASH_OUT_LABELS: Record<string, string> = { relief_pay: 'Relief pay', petty_cash: 'Petty cash', laundry: 'Laundry', supplies: 'Supplies', food: 'Food / rice', transport: 'Transport', other: 'Other' };

const shortDate = (d: string) => new Date(`${d}T00:00:00+08:00`).toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric' });

const col = (key: string, label: string, type: Column['type'] = 'text', definition?: string): Column => (definition ? { key, label, type, definition } : { key, label, type });
const n = (v: unknown) => Number(v ?? 0);
const peso = (centavos: number) => `₱${(centavos / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Adds `values` into the row for `key`, creating it with `base` first. */
function into(map: Map<string, Row>, key: string, base: Row, values: Row) {
  const row = map.get(key) ?? { ...base };
  for (const [k, v] of Object.entries(values)) row[k] = (Number(row[k]) || 0) + (Number(v) || 0);
  map.set(key, row);
}

const pastDays = (db: Db, r: Range) => db.select().from(dailySummaries).where(and(gte(dailySummaries.date, r.from), lte(dailySummaries.date, r.to)));

/**
 * Per day, what the Dashboard counts besides sales: Commission earned, every
 * Cash-out (from Sales Cash or petty cash) but GCash Tips, and people turned away, with the
 * Daily Summaries from before go-live. Not on the Daily sales report, which
 * shows cash flow only.
 */
export async function dailyCosts(db: Db, r: Range): Promise<Map<string, { commission: number; cashOuts: number; rejects: number }>> {
  const [s, outs, turned, past] = await Promise.all([
    db
      .select({ day: sales.businessDay, commission: sql<number>`sum(${sales.commissionAmount})` })
      .from(sales)
      .where(and(eq(sales.status, 'paid'), gte(sales.businessDay, r.from), lte(sales.businessDay, r.to)))
      .groupBy(sales.businessDay),
    db
      .select({ day: cashOuts.businessDay, amount: sql<number>`sum(${cashOuts.amount})` })
      .from(cashOuts)
      .where(and(gte(cashOuts.businessDay, r.from), lte(cashOuts.businessDay, r.to), ne(cashOuts.category, 'gcash_tip')))
      .groupBy(cashOuts.businessDay),
    db
      .select({ day: rejects.businessDay, n: sql<number>`count(*)` })
      .from(rejects)
      .where(and(gte(rejects.businessDay, r.from), lte(rejects.businessDay, r.to)))
      .groupBy(rejects.businessDay),
    pastDays(db, r),
  ]);
  const days = new Map<string, Row>();
  for (const x of s) into(days, x.day, {}, { commission: x.commission });
  for (const x of outs) into(days, x.day, {}, { cashOuts: x.amount });
  for (const x of turned) into(days, x.day, {}, { rejects: x.n });
  for (const x of past) into(days, x.date, {}, { commission: x.commission, cashOuts: x.laundry + x.expenses, rejects: x.rejects });
  return new Map([...days].map(([day, row]) => [day, { commission: n(row.commission), cashOuts: n(row.cashOuts), rejects: n(row.rejects) }]));
}

/** Every calendar day from `from` to `to`. */
function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
}

/**
 * One line per Business Day: what came in, what left Sales Cash, what was
 * handed to the owner, and what was still in the shop at the close.
 */
export async function dailySales(db: Db, r: Range): Promise<Report> {
  const [s, pay, vs, vpay, outs, moved, closes, past, start] = await Promise.all([
    db
      .select({
        day: sales.businessDay,
        guests: sql<number>`count(*)`,
        discounts: sql<number>`sum(${sales.discountAmount})`,
        services: sql<number>`sum(${sales.serviceAmount})`,
      })
      .from(sales)
      .where(and(eq(sales.status, 'paid'), gte(sales.businessDay, r.from), lte(sales.businessDay, r.to)))
      .groupBy(sales.businessDay),
    db
      .select({ day: payments.businessDay, method: payments.method, amount: sql<number>`sum(${payments.amount})` })
      .from(payments)
      .innerJoin(sales, eq(sales.id, payments.saleId))
      .where(and(eq(sales.status, 'paid'), gte(payments.businessDay, r.from), lte(payments.businessDay, r.to)))
      .groupBy(payments.businessDay, payments.method),
    db
      .select({ day: voucherSales.businessDay, total: sql<number>`sum(${voucherSales.total})` })
      .from(voucherSales)
      .where(and(eq(voucherSales.status, 'paid'), gte(voucherSales.businessDay, r.from), lte(voucherSales.businessDay, r.to)))
      .groupBy(voucherSales.businessDay),
    db
      .select({ day: voucherPayments.businessDay, method: voucherPayments.method, amount: sql<number>`sum(${voucherPayments.amount})` })
      .from(voucherPayments)
      .innerJoin(voucherSales, eq(voucherSales.id, voucherPayments.voucherSaleId))
      .where(and(eq(voucherSales.status, 'paid'), gte(voucherPayments.businessDay, r.from), lte(voucherPayments.businessDay, r.to)))
      .groupBy(voucherPayments.businessDay, voucherPayments.method),
    // Only what left Sales Cash: spending from the Petty Cash Fund is put back by a Top-up, counted below.
    db
      .select({ day: cashOuts.businessDay, amount: sql<number>`sum(${cashOuts.amount})` })
      .from(cashOuts)
      .where(and(eq(cashOuts.source, 'sales'), gte(cashOuts.businessDay, r.from), lte(cashOuts.businessDay, r.to)))
      .groupBy(cashOuts.businessDay),
    db
      .select({ day: cashTransfers.businessDay, kind: cashTransfers.kind, amount: cashTransfers.amount, at: cashTransfers.createdAt, note: cashTransfers.note })
      .from(cashTransfers)
      .where(and(gte(cashTransfers.businessDay, r.from), lte(cashTransfers.businessDay, r.to)))
      .orderBy(asc(cashTransfers.createdAt)),
    db
      .select({ day: businessDays.date, counted: businessDays.countedCash, note: businessDays.closeNote })
      .from(businessDays)
      .where(and(isNotNull(businessDays.closedAt), isNotNull(businessDays.countedCash), gte(businessDays.date, r.from), lte(businessDays.date, r.to))),
    pastDays(db, r),
    salesCashAtStartOf(db, r.from),
  ]);
  const columns = [
    col('date', 'Business Day', 'date', 'The day’s opening hours, from 2:00pm until the shop closes, even past midnight.'),
    col('guests', 'Guests', 'int', 'The number of services done that day.'),
    col('discounts', 'Discounts & FOCs', 'money', 'The amount taken off guests’ bills for discounts and free services. The shop covers this amount.'),
    col('services', 'Services paid', 'money', 'The amount guests paid for services, after discounts.'),
    col('vouchers', 'Vouchers sold', 'money', 'The amount received for vouchers sold that day.'),
    { ...col('totalSales', 'Total sales', 'money', 'The day’s sales: Services paid plus Vouchers sold.'), bold: true },
    col('gcash', 'GCash in', 'money', 'The amount received by GCash for services and vouchers.'),
    col('cash', 'Cash in', 'money', 'The amount received in cash for services and vouchers.'),
    col('paidOut', 'Paid out of cash', 'money', 'Cash taken from the day’s sales for laundry, cash advances, on-call and relief pay, payroll, tips guests paid by GCash, and refilling the petty cash. Home service fare given out counts here, less the fare brought back and any Commute paid in cash. Spending from the petty cash itself is not included.'),
    col(
      'toHandOver',
      'Cash to hand over',
      'money',
      'Cash from sales still in the shop when the day closed, waiting to be given to the owner. It is the previous day’s amount, plus Cash in, minus Paid out of cash and Handed over. If the closing count was more or less than expected, the counted amount is used.',
    ),
    col('handedOver', 'Handed over', 'money', 'Cash given to the owner that day.'),
    col('closeNote', 'Close note', 'text', 'What the desk wrote when closing the day, e.g. why the count was over or short.'),
  ];
  const days = new Map<string, Row>();
  const base = (day: string): Row => ({ date: day });
  for (const x of s) into(days, x.day, base(x.day), { guests: x.guests, discounts: x.discounts, services: x.services });
  for (const x of [...pay, ...vpay]) into(days, x.day, base(x.day), { [x.method]: x.amount });
  for (const x of vs) into(days, x.day, base(x.day), { vouchers: x.total });
  for (const x of outs) into(days, x.day, base(x.day), { paidOut: x.amount });
  for (const x of moved) {
    // Home Service fare out, less what came back with it: the Commute paid in cash comes in this way, not as a sale.
    if (x.kind === 'payroll' || x.kind === 'petty_topup' || x.kind === 'home_fare') into(days, x.day, base(x.day), { paidOut: x.amount });
    else if (x.kind === 'handover') into(days, x.day, base(x.day), { handedOver: x.amount });
    else if (!days.has(x.day)) days.set(x.day, base(x.day));
  }
  for (const x of closes) {
    if (!days.has(x.day)) days.set(x.day, base(x.day));
    if (x.note) days.get(x.day)!.closeNote = x.note;
  }

  // The running count needs every day in order, including ones with nothing but a count.
  const running = salesCashAtCloses(
    start,
    eachDay(r.from, r.to).map((day) => {
      const row = days.get(day);
      const openings = moved.filter((x) => x.day === day && x.kind === 'opening');
      return {
        day,
        net: n(row?.cash) - n(row?.paidOut) - n(row?.handedOver),
        opening: openings.length ? openings.at(-1)!.amount : null,
        counted: closes.find((x) => x.day === day)?.counted ?? null,
      };
    }),
  );
  for (const [day, row] of days) row.toHandOver = running.get(day) ?? null;

  // A handover less than the Sales Cash the shop held at that moment is flagged, with the expected amount and the reason given.
  const dayBefore = (day: string) => shiftDay(day, -1);
  const startOf = (day: string) => {
    const opening = moved.filter((x) => x.day === day && x.kind === 'opening').at(-1);
    return opening ? opening.amount : day === r.from ? start : (running.get(dayBefore(day)) ?? start);
  };
  const handovers = moved.filter((x) => x.kind === 'handover');
  const expected = await Promise.all(handovers.map(async (h) => startOf(h.day) + (await netSalesCashBefore(db, h.day, h.at))));
  handovers.forEach((h, i) => {
    if (h.amount >= expected[i]!) return;
    const row = days.get(h.day);
    if (!row) return;
    const line = `${peso(h.amount)} handed over; ${peso(expected[i]!)} was in the shop.${h.note ? ` Reason: ${h.note}` : ''}`;
    row[warnKey('handedOver')] = row[warnKey('handedOver')] ? `${row[warnKey('handedOver')]}
${line}` : line;
  });

  // Before go-live only the day's totals exist, so there is no cash count to run on.
  const summaryOnly = new Set<string>();
  for (const x of past) {
    into(days, x.date, base(x.date), {
      guests: x.guests,
      discounts: x.foc,
      services: x.cash + x.gcash - x.foc,
      vouchers: x.voucher,
      cash: x.cash + x.voucher - x.foc,
      gcash: x.gcash,
    });
    summaryOnly.add(x.date);
  }
  for (const row of days.values()) row.totalSales = n(row.services) + n(row.vouchers);
  const cashKeys = new Set(['paidOut', 'handedOver', 'toHandOver']);
  const rows = [...days.values()]
    .map((row) => ({
      ...Object.fromEntries(
        columns.map((c) => {
          if (cashKeys.has(c.key) && summaryOnly.has(String(row.date))) return [c.key, null];
          return [c.key, row[c.key] ?? (c.type === 'date' || c.type === 'text' || c.key === 'toHandOver' ? null : 0)];
        }),
      ),
      ...(row[warnKey('handedOver')] ? { [warnKey('handedOver')]: row[warnKey('handedOver')]! } : {}),
    }))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const totals = totalsOf(columns, rows);
  // A running amount doesn't add up: the total line shows the last day's.
  totals.toHandOver = rows.at(-1)?.toHandOver ?? null;
  return {
    title: 'Daily sales',
    columns,
    rows,
    totals,
    note: 'A Handed over amount in red was less than the cash in the shop at that moment; point at it to see how much and why. The total line’s Cash to hand over is the last day’s. Days before go-live (Nov 2) have only the day’s totals, so their cash columns show —.',
  };
}

export async function therapistSales(db: Db, r: Range): Promise<Report> {
  const [s, requested, workedDays, everyone] = await Promise.all([
    db
      .select({
        id: sales.therapistId,
        services: sql<number>`count(*)`,
        regular: sql<number>`sum(${sales.regularPrice})`,
        paid: sql<number>`sum(${sales.serviceAmount})`,
        focs: sql<number>`sum(case when ${sales.focKind} != 'none' then 1 else 0 end)`,
        commission: sql<number>`sum(${sales.commissionAmount})`,
      })
      .from(sales)
      .where(and(eq(sales.status, 'paid'), gte(sales.businessDay, r.from), lte(sales.businessDay, r.to)))
      .groupBy(sales.therapistId),
    db
      .select({ id: bookings.requestedTherapistId, count: sql<number>`count(*)` })
      .from(bookings)
      .innerJoin(sales, and(eq(sales.bookingId, bookings.id), eq(sales.status, 'paid')))
      .where(and(isNotNull(bookings.requestedTherapistId), eq(bookings.requestedTherapistId, bookings.therapistId), gte(bookings.businessDay, r.from), lte(bookings.businessDay, r.to)))
      .groupBy(bookings.requestedTherapistId),
    db
      .selectDistinct({ id: dtr.staffId, day: dtr.businessDay })
      .from(dtr)
      .where(and(gte(dtr.businessDay, r.from), lte(dtr.businessDay, r.to))),
    db.select().from(staff),
  ]);
  // Whoever was a Therapist in the range, counting only their days as one (ADR 0011).
  const terms = await termsFor(db, everyone);
  const people = everyone
    .filter((p) => heldBetween(terms.get(p.id)!, 'therapist', r.from, r.to))
    .map((p) => asOf(p, terms.get(p.id)!.filter((t) => t.kind === 'therapist').at(-1) ?? null));
  const worked = people.map((p) => ({ id: p.id, days: workedDays.filter((w) => w.id === p.id && kindOn(p, terms.get(p.id)!, w.day) === 'therapist').length }));
  const columns = [
    col('name', 'Therapist'),
    col('type', 'Type'),
    col('days', 'Days worked', 'int'),
    col('services', 'Services', 'int'),
    col('requested', 'Requested', 'int'),
    col('focs', 'FOCs', 'int'),
    col('regular', 'Regular Price', 'money'),
    col('paid', 'Paid by guests', 'money'),
    col('commission', 'Commission', 'money'),
  ];
  const rows = people
    .map((p) => {
      const x = s.find((y) => y.id === p.id);
      const days = n(worked.find((w) => w.id === p.id)?.days);
      if (!x && !days) return null;
      return {
        name: p.displayName,
        type: `${p.therapistClass === 'lmt' ? 'LMT' : 'Regular'}${p.isOnCall ? ', on-call' : ''}`,
        days,
        services: n(x?.services),
        requested: n(requested.find((q) => q.id === p.id)?.count),
        focs: n(x?.focs),
        regular: n(x?.regular),
        paid: n(x?.paid),
        commission: n(x?.commission),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    // By sales, not Commission: an LMT's higher rate would put them first for the same work.
    .sort((a, b) => b.regular - a.regular);
  return { title: 'Sales per therapist', columns, rows, totals: totalsOf(columns, rows), note: 'Requested = served a Guest who asked for them. Commission is on the Regular Price less any Owner’s Set-aside, FOCs included.' };
}

/** The tag that marks a Home Service in column `key`, to spread into a row. */
const homeTag = (home: unknown, key: string): Row => (home ? { [tagKey(key)]: HOME_SERVICE_TAG } : {});
/** SQL: 1 for a Home Service sale. */
const isHome = sql<number>`case when ${sales.homeTripId} is not null then 1 else 0 end`;

const whenLabel = (iso: string) => new Date(iso).toLocaleString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/**
 * Every payment received, one line each: for Services and for Vouchers. A sale
 * paid partly in cash and partly by GCash is two lines. Nov 2-8 entries were
 * typed in afterwards, so their time is when the Service ended.
 */
async function paymentsReport(db: Db, r: Range): Promise<Report> {
  const guestLike = r.guest ? `%${r.guest.trim().toLowerCase()}%` : null;
  // A Voucher used is no money received: it was counted the day the Voucher was sold.
  const money = r.method === 'voucher' ? null : r.method;
  const [forServices, forVouchers, redeemed] = await Promise.all([
    money === null ? [] : db
      .select({
        id: payments.id,
        at: payments.createdAt,
        doneAt: bookings.doneAt,
        catchUp: sales.catchUp,
        guest: bookings.guestName,
        paidFor: services.name,
        method: payments.method,
        amount: payments.amount,
        ref: payments.gcashRef,
        home: sales.homeTripId,
      })
      .from(payments)
      .innerJoin(sales, eq(sales.id, payments.saleId))
      .innerJoin(bookings, eq(bookings.id, sales.bookingId))
      .innerJoin(services, eq(services.id, sales.serviceId))
      .where(
        and(
          eq(sales.status, 'paid'),
          gte(payments.businessDay, r.from),
          lte(payments.businessDay, r.to),
          money ? eq(payments.method, money) : undefined,
          guestLike ? sql`lower(coalesce(${bookings.guestName}, '')) like ${guestLike}` : undefined,
        ),
      ),
    money === null ? [] : db
      .select({ id: voucherPayments.id, at: voucherPayments.createdAt, guest: voucherSales.buyerName, paidFor: services.name, qty: voucherSales.qtyPaid, method: voucherPayments.method, amount: voucherPayments.amount, ref: voucherPayments.gcashRef })
      .from(voucherPayments)
      .innerJoin(voucherSales, eq(voucherSales.id, voucherPayments.voucherSaleId))
      .innerJoin(services, eq(services.id, voucherSales.serviceId))
      .where(
        and(
          eq(voucherSales.status, 'paid'),
          gte(voucherPayments.businessDay, r.from),
          lte(voucherPayments.businessDay, r.to),
          money ? eq(voucherPayments.method, money) : undefined,
          guestLike ? sql`lower(coalesce(${voucherSales.buyerName}, '')) like ${guestLike}` : undefined,
        ),
      ),
    money ? [] : db
      .select({ id: sales.id, at: sales.createdAt, doneAt: bookings.doneAt, catchUp: sales.catchUp, guest: bookings.guestName, paidFor: services.name, ref: sales.discountRef })
      .from(sales)
      .innerJoin(bookings, eq(bookings.id, sales.bookingId))
      .innerJoin(services, eq(services.id, sales.serviceId))
      .where(
        and(
          eq(sales.status, 'paid'),
          eq(sales.discountType, 'voucher'),
          gte(sales.businessDay, r.from),
          lte(sales.businessDay, r.to),
          guestLike ? sql`lower(coalesce(${bookings.guestName}, '')) like ${guestLike}` : undefined,
        ),
      ),
  ]);
  const columns = [
    col('when', 'Date and time'),
    col('guest', 'Guest'),
    col('paidFor', 'Paid for'),
    col('method', 'Payment'),
    col('amount', 'Amount paid', 'money'),
    col('cash', 'Cash', 'money'),
    col('gcash', 'GCash', 'money'),
    col('ref', 'Reference number', 'text', 'The GCash reference, or the serial number of the Voucher used.'),
  ];
  const lines = [
    ...forServices.map((x) => ({ ...x, at: x.catchUp && x.doneAt ? x.doneAt : x.at, paidFor: x.paidFor })),
    ...forVouchers.map((x) => ({ ...x, paidFor: `Voucher: ${x.paidFor}${x.qty > 1 ? ` × ${x.qty}` : ''}` })),
    ...redeemed.map((x) => ({ ...x, at: x.catchUp && x.doneAt ? x.doneAt : x.at, method: 'voucher' as const, amount: null })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const rows: Row[] = lines.map((x) => ({
    when: whenLabel(x.at),
    guest: x.guest || 'Walk-in guest',
    paidFor: x.paidFor,
    ...homeTag('home' in x && x.home, 'paidFor'),
    method: { cash: 'Cash', gcash: 'GCash', voucher: 'Voucher' }[x.method],
    amount: x.amount,
    cash: x.method === 'cash' ? x.amount : null,
    gcash: x.method === 'gcash' ? x.amount : null,
    ref: x.method === 'cash' ? null : x.ref || 'Not recorded',
  }));
  return {
    title: 'Payments',
    columns,
    rows,
    totals: totalsOf(columns, rows),
    note: 'Each payment received, for Services and Vouchers. A bill paid partly in cash and partly by GCash shows as two lines. A Voucher used shows its serial number and no amount, because its money was counted when the Voucher was sold. Sales entered afterwards for Nov 2–8 show when the Service ended.',
  };
}

/** Every Service a Therapist was paid for, one line each. */
async function therapistDetail(db: Db, r: Range): Promise<Report> {
  const inRange = and(eq(sales.status, 'paid'), gte(sales.businessDay, r.from), lte(sales.businessDay, r.to), r.therapist ? eq(sales.therapistId, r.therapist) : undefined);
  const [lines, people, changes] = await Promise.all([
    db
      .select({
        bookingId: sales.bookingId,
        name: staff.displayName,
        startedAt: bookings.startedAt,
        guest: bookings.guestName,
        room: rooms.name,
        enteredLate: bookings.enteredLate,
        enteredAt: bookings.createdAt,
        service: services.name,
        regular: sales.regularPrice,
        topUps: sales.topUpsTotal,
        setAside: sales.setAside,
        commission: sales.commissionAmount,
        home: sales.homeTripId,
      })
      .from(sales)
      .innerJoin(bookings, eq(bookings.id, sales.bookingId))
      .innerJoin(services, eq(services.id, sales.serviceId))
      .innerJoin(staff, eq(staff.id, sales.therapistId))
      .leftJoin(rooms, eq(rooms.id, bookings.roomId))
      .where(inRange)
      .orderBy(asc(staff.displayName), asc(bookings.startedAt)),
    db.select({ id: staff.id, name: staff.displayName }).from(staff),
    db
      .select({ bookingId: therapistChanges.bookingId, from: therapistChanges.fromTherapistId, reason: therapistChanges.reason })
      .from(therapistChanges)
      .innerJoin(bookings, eq(bookings.id, therapistChanges.bookingId))
      .where(and(gte(bookings.businessDay, r.from), lte(bookings.businessDay, r.to)))
      .orderBy(asc(therapistChanges.changedAt)),
  ]);
  const columns = [
    col('name', 'Therapist'),
    col('when', 'Date and time'),
    col('guest', 'Guest'),
    col('service', 'Service'),
    col('room', 'Room'),
    col('regular', 'Regular Price', 'money'),
    col('setAside', 'Owner’s Set-aside', 'money'),
    col('commission', 'Commission', 'money'),
    col('note', 'Note'),
  ];
  const rows: Row[] = lines.map((x) => {
    const change = changes.filter((c) => c.bookingId === x.bookingId).at(-1);
    const notes = [x.enteredLate ? `Entered late, at ${whenLabel(x.enteredAt)}` : null, x.topUps > 0 ? `Includes added time ₱${x.topUps / 100}` : null, change ? `Took over from ${people.find((p) => p.id === change.from)?.name ?? 'another therapist'}: ${change.reason}` : null].filter(Boolean);
    return { name: x.name, when: x.startedAt ? whenLabel(x.startedAt) : null, guest: x.guest || 'Walk-in guest', service: x.service, ...homeTag(x.home, 'service'), room: x.room ?? null, regular: x.regular, setAside: x.setAside, commission: x.commission, note: notes.join(' · ') || null };
  });
  return {
    title: 'Therapist Commission',
    columns,
    rows: withSubtotals(columns, rows, 'name'),
    totals: totalsOf(columns, rows),
    note: 'Commission is on the Regular Price less the Owner’s Set-aside, at the rate for that day. It is the same whatever the Guest paid.',
  };
}

/** Who took over a Service under way, and why. */
async function therapistChangesReport(db: Db, r: Range): Promise<Report> {
  const [rows0, people] = await Promise.all([
    db
      .select({ changedAt: therapistChanges.changedAt, service: services.name, from: therapistChanges.fromTherapistId, to: therapistChanges.toTherapistId, minutes: therapistChanges.minutesServed, reason: therapistChanges.reason })
      .from(therapistChanges)
      .innerJoin(bookings, eq(bookings.id, therapistChanges.bookingId))
      .innerJoin(services, eq(services.id, bookings.serviceId))
      .where(and(gte(bookings.businessDay, r.from), lte(bookings.businessDay, r.to)))
      .orderBy(asc(therapistChanges.changedAt)),
    db.select({ id: staff.id, name: staff.displayName }).from(staff),
  ]);
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? id;
  const columns = [col('when', 'Date and time'), col('service', 'Service'), col('replaced', 'Replaced'), col('now', 'Taken over by'), col('minutes', 'Minutes served', 'int'), col('reason', 'Reason')];
  const rows = rows0.map((x) => ({ when: whenLabel(x.changedAt), service: x.service, replaced: nameOf(x.from), now: nameOf(x.to), minutes: x.minutes, reason: x.reason }));
  return { title: 'Therapist Changes', columns, rows, note: 'The replaced Therapist earns nothing for that Service and keeps their place in the Rotation.' };
}

async function guests(db: Db, r: Range): Promise<Report> {
  const [rows0, statutory, past] = await Promise.all([
    db
      .select({ day: bookings.businessDay, kind: bookings.kind, status: bookings.status, count: sql<number>`count(*)` })
      .from(bookings)
      .where(and(gte(bookings.businessDay, r.from), lte(bookings.businessDay, r.to)))
      .groupBy(bookings.businessDay, bookings.kind, bookings.status),
    // People, not Services: a Senior with two Services that day has one ID number. A sale with no ID counts as one.
    db
      .select({ day: sales.businessDay, type: sales.discountType, people: sql<number>`count(distinct coalesce(upper(trim(${sales.discountRef})), ${sales.id}))` })
      .from(sales)
      .where(and(eq(sales.status, 'paid'), inArray(sales.discountType, ['senior', 'pwd']), gte(sales.businessDay, r.from), lte(sales.businessDay, r.to)))
      .groupBy(sales.businessDay, sales.discountType),
    pastDays(db, r),
  ]);
  const columns = [
    col('date', 'Business Day', 'date'),
    col('guests', 'Guests served', 'int'),
    col('walkIns', 'Walk-ins', 'int'),
    col('scheduled', 'Scheduled', 'int'),
    col('senior', 'Senior Citizen', 'int', 'Senior Citizens given the 20% discount, each person counted once a day.'),
    col('pwd', 'PWD', 'int', 'Persons with disability given the 20% discount, each person counted once a day.'),
    col('noShows', 'No-shows', 'int'),
    col('cancelled', 'Cancelled', 'int'),
  ];
  const days = new Map<string, Row>();
  for (const x of rows0) {
    const served = x.status === 'done' || x.status === 'in_service';
    into(days, x.day, { date: x.day }, {
      guests: served ? x.count : 0,
      walkIns: served && x.kind === 'walk_in' ? x.count : 0,
      scheduled: served && x.kind === 'scheduled' ? x.count : 0,
      noShows: x.status === 'no_show' ? x.count : 0,
      cancelled: x.status === 'cancelled' ? x.count : 0,
    });
  }
  for (const x of statutory) into(days, x.day, { date: x.day }, { [x.type]: x.people });
  for (const x of past) into(days, x.date, { date: x.date }, { guests: x.guests });
  const rows = [...days.values()].map((row) => Object.fromEntries(columns.map((c) => [c.key, row[c.key] ?? 0]))).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return { title: 'Guests per day', columns, rows, totals: totalsOf(columns, rows) };
}

const hourLabel = (h: number) => `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`;

async function serviceTimesReport(db: Db, r: Range): Promise<Report> {
  const starts = await db
    .select({ service: services.name, duration: services.durationMin, code: services.code, startedAt: bookings.startedAt, homeAt: homeTrips.scheduledAt })
    .from(bookings)
    .innerJoin(services, eq(services.id, bookings.serviceId))
    .leftJoin(homeTrips, eq(homeTrips.id, bookings.homeTripId))
    .where(and(isNotNull(bookings.startedAt), ne(bookings.status, 'cancelled'), gte(bookings.businessDay, r.from), lte(bookings.businessDay, r.to)));
  // A Home Service counts at the time booked at the house, not when the Therapists left, on a line of its own.
  const HOME = ' \u0000home';
  const t = serviceTimes(starts.map((s) => ({ service: `${s.service} (${s.code})${s.homeAt ? HOME : ''}`, startedAt: s.homeAt ?? s.startedAt! })));
  const columns = [col('service', 'Service'), ...t.hours.map((h) => col(`h${h}`, hourLabel(h), 'int')), col('total', 'Total', 'int')];
  const rows = t.rows.map((x) => ({
    service: x.service.replace(HOME, ''),
    ...homeTag(x.service.endsWith(HOME), 'service'),
    ...Object.fromEntries(t.hours.map((h) => [`h${h}`, x.counts[h] ?? 0])),
    total: x.total,
  }));
  return { title: 'Services by start time', columns, rows, totals: totalsOf(columns, rows), note: 'How many of each Service started in each hour. Darker cells are busier.' };
}

export async function foc(db: Db, r: Range): Promise<Report> {
  const rows0 = await db
    .select({
      type: sales.discountType,
      foc: sales.focKind,
      count: sql<number>`count(*)`,
      regular: sql<number>`sum(${sales.regularPrice})`,
      discount: sql<number>`sum(${sales.discountAmount})`,
      paid: sql<number>`sum(${sales.serviceAmount})`,
      commission: sql<number>`sum(${sales.commissionAmount})`,
      home: isHome,
    })
    .from(sales)
    .where(and(eq(sales.status, 'paid'), ne(sales.discountType, 'none'), gte(sales.businessDay, r.from), lte(sales.businessDay, r.to)))
    .groupBy(sales.discountType, sales.focKind, isHome);
  const columns = [
    col('group', 'Discount / FOC'),
    col('count', 'Services', 'int'),
    col('regular', 'Regular Price', 'money'),
    col('discount', 'Given (shop covers)', 'money'),
    col('paid', 'Paid by guests', 'money'),
    col('commission', 'Commission paid', 'money'),
  ];
  const groups = new Map<string, Row>();
  for (const x of rows0) {
    const g = focGroup(x.type, x.foc);
    if (!g) continue;
    // Home Services on their own line under each kind, tagged.
    into(groups, x.home ? `${g}:home` : g, { group: FOC_LABELS[g], ...homeTag(x.home, 'group') }, { count: x.count, regular: x.regular, discount: x.discount, paid: x.paid, commission: x.commission });
  }
  const order = (Object.keys(FOC_LABELS) as FocGroup[]).flatMap((g) => [g, `${g}:home`]);
  const rows = order.filter((g) => groups.has(g)).map((g) => groups.get(g)!);
  return {
    title: 'Discounts and FOCs',
    columns,
    rows,
    totals: totalsOf(columns, rows),
    note: 'Real FOCs are truly free (Complimentary, the free 6th Voucher). A paid Voucher is a Prepaid FOC: its money came in when it was sold.',
  };
}

/** "December 2026" for "2026-12". */
const monthLabel = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-PH', { timeZone: 'UTC', month: 'long', year: 'numeric' });

/** The day `n` days from `day`. */
const shiftDay = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/**
 * One line per person for the Pay Weeks ending in the range: the month a week's
 * Government Deductions belong to, so a month's report holds that month's share.
 */
async function payroll(db: Db, r: Range): Promise<Report> {
  const inRange = and(gte(payrolls.weekStart, shiftDay(r.from, -6)), lte(payrolls.weekStart, shiftDay(r.to, -6)), r.staff ? eq(payrolls.staffId, r.staff) : undefined);
  const byMonth = r.by === 'month';
  const [rows0, released] = await Promise.all([
    db.select({ p: payrolls, name: staff.displayName }).from(payrolls).innerJoin(staff, eq(staff.id, payrolls.staffId)).where(inRange),
    db
      .select({ id: payrollReleases.payrollId, amount: sql<number>`sum(${payrollReleases.amount})` })
      .from(payrollReleases)
      .innerJoin(payrolls, eq(payrolls.id, payrollReleases.payrollId))
      .where(inRange)
      .groupBy(payrollReleases.payrollId),
  ]);
  const columns = [
    ...(byMonth ? [col('month', 'Month', 'text', 'The month the pay weeks end in.')] : []),
    col('name', 'Name'),
    col('kind', 'Role'),
    col('weeks', 'Weeks', 'int', byMonth ? 'Pay weeks that end in that month.' : 'Pay weeks that end within the dates chosen.'),
    col('gross', 'Gross', 'money', 'Pay earned before deductions.'),
    col('sss', 'SSS', 'money', 'The employee’s SSS share for these weeks, in full.'),
    col('phic', 'PHIC', 'money', 'The employee’s PhilHealth share for these weeks, in full.'),
    col('pagibig', 'Pag-IBIG', 'money', 'The employee’s Pag-IBIG share for these weeks, in full.'),
    col('deferred', 'Deferred', 'money', 'Part of SSS, PHIC and Pag-IBIG not taken from pay because pay was too low; it is taken later. A minus amount is earlier deferred deductions taken back.'),
    col('ca', 'CA deducted', 'money', 'Cash advance repaid from pay.'),
    col('net', 'Net pay', 'money', 'What the person takes home.'),
    col('paid', 'Paid', 'money', 'Net pay already handed over, including part payments.'),
    col('unpaid', 'Still to pay', 'money', 'Net pay not yet handed over.'),
  ];
  const people = new Map<string, Row>();
  for (const { p, name } of rows0) {
    const paid = p.status === 'released' ? p.net : n(released.find((x) => x.id === p.id)?.amount);
    const month = shiftDay(p.weekStart, 6).slice(0, 7);
    const key = byMonth ? `${month}:${p.staffId}` : p.staffId;
    into(people, key, { ...(byMonth ? { month, monthLabel: monthLabel(month) } : {}), name, kind: ROLE[p.kind] }, {
      weeks: 1,
      gross: p.gross,
      sss: p.govSss,
      phic: p.govPhic,
      pagibig: p.govPagibig,
      deferred: p.govDeferred - p.govCollected,
      ca: p.caDeduction,
      net: p.net,
      paid,
      unpaid: p.net - paid,
    });
  }
  const order = { Therapist: 0, Receptionist: 1, 'Outside Reliever': 2 } as Record<string, number>;
  const sorted = [...people.values()].sort(
    (a, b) => String(a.month ?? '').localeCompare(String(b.month ?? '')) || order[String(a.kind)]! - order[String(b.kind)]! || String(a.name).localeCompare(String(b.name)),
  );
  const rows = sorted.map((row) => Object.fromEntries(columns.map((c) => [c.key, c.key === 'month' ? row.monthLabel! : (row[c.key] ?? 0)])));
  return {
    title: 'Payroll',
    columns,
    // By month, each month gets its own subtotal, unless there is only one person to add up.
    rows: byMonth && !r.staff ? withSubtotals(columns, rows, 'month') : rows,
    totals: totalsOf(columns, rows),
    note: 'Each pay week counts in the month it ends in, the same month its SSS, PHIC and Pag-IBIG are split over. On-call Therapists are paid daily and appear under Daily sales (Paid out of cash).',
  };
}

const ROLE = { therapist: 'Therapist', receptionist: 'Receptionist', reliever: 'Outside Reliever' } as const;

/** Each payment of a Payroll handed over in the range, newest first, and whether it came from the shop's cash. */
async function payrollPayments(db: Db, r: Range): Promise<Report> {
  const who = r.staff ? eq(payrolls.staffId, r.staff) : undefined;
  const person = { payrollId: payrolls.id, name: staff.displayName, kind: payrolls.kind, weekStart: payrolls.weekStart };
  const [parts, whole] = await Promise.all([
    db
      .select({ ...person, day: payrollReleases.businessDay, amount: payrollReleases.amount, transferId: payrollReleases.cashTransferId, at: payrollReleases.createdAt })
      .from(payrollReleases)
      .innerJoin(payrolls, eq(payrolls.id, payrollReleases.payrollId))
      .innerJoin(staff, eq(staff.id, payrolls.staffId))
      .where(and(gte(payrollReleases.businessDay, r.from), lte(payrollReleases.businessDay, r.to), who)),
    // Released before payments were recorded one by one: paid in full, at once.
    db
      .select({ ...person, day: cashTransfers.businessDay, amount: payrolls.net, transferId: cashTransfers.id, at: payrolls.releasedAt })
      .from(payrolls)
      .innerJoin(staff, eq(staff.id, payrolls.staffId))
      .leftJoin(cashTransfers, and(eq(cashTransfers.payrollId, payrolls.id), eq(cashTransfers.kind, 'payroll')))
      .where(and(eq(payrolls.status, 'released'), isNotNull(payrolls.releasedAt), gt(payrolls.net, 0), sql`not exists (select 1 from ${payrollReleases} where ${payrollReleases.payrollId} = ${payrolls.id})`, who)),
  ]);
  const paid = [...parts, ...whole.map((p) => ({ ...p, at: p.at!, day: p.day ?? toManila(new Date(p.at!)).date }))]
    .filter((p) => p.day >= r.from && p.day <= r.to)
    .sort((a, b) => b.day.localeCompare(a.day) || b.at.localeCompare(a.at) || a.name.localeCompare(b.name));
  const total = (shop: boolean) => paid.filter((p) => !!p.transferId === shop).reduce((s, p) => s + p.amount, 0);
  const columns = [
    col('date', 'Paid on', 'date'),
    col('name', 'Name'),
    col('kind', 'Role'),
    col('week', 'Pay week'),
    col('from', 'Paid from', 'text', 'Shop’s cash: taken from the cash sales, so it is in the Cash history too. Other money: paid another way, so it is not on Cash.'),
    col('amount', 'Amount', 'money', 'What was handed over that day. Pay given in parts has a line for each part.'),
  ];
  const rows = paid
    .filter((p) => !r.source || !!p.transferId === (r.source === 'shop'))
    .map((p) => ({
      payrollId: p.payrollId,
      date: p.day,
      name: p.name,
      kind: ROLE[p.kind],
      week: `${shortDate(p.weekStart)} – ${shortDate(shiftDay(p.weekStart, 6))}`,
      from: p.transferId ? 'Shop’s cash' : 'Other money',
      amount: p.amount,
    }));
  return {
    title: 'Payroll payments',
    columns,
    rows,
    totals: totalsOf(columns, rows),
    summary: [
      { label: 'From the shop’s cash', value: total(true), type: 'money' },
      { label: 'From other money', value: total(false), type: 'money' },
    ],
    note: 'A record of money handed over, by the day it was paid. It does not change profit: the pay is already under Costs in Overview, on the day it was earned. Bonuses are under Bonuses, and On-call Therapists, who are paid daily, are under Daily sales (Paid out of cash).',
  };
}

/**
 * December pay already paid, for the year of `from`: Therapists' Year-end Bonuses (by Bonus year)
 * and the Receptionist's 13th Month Pay (by calendar year). Each row keeps its bonus `id`, not a
 * column, so the page can reprint it.
 */
async function bonusReport(db: Db, r: Range): Promise<Report> {
  const year = Number(r.from.slice(0, 4));
  const list = await db
    .select({ b: bonuses, firstName: staff.firstName, lastName: staff.lastName })
    .from(bonuses)
    .innerJoin(staff, eq(staff.id, bonuses.staffId))
    .where(and(eq(bonuses.year, year), isNotNull(bonuses.paidAt), r.staff ? eq(bonuses.staffId, r.staff) : undefined));
  const columns = [
    col('kind', 'Pay', 'text', 'Year-end Bonus for Therapists, counted by bonus year; 13th Month Pay for the Receptionist, for the calendar year.'),
    col('name', 'Name'),
    col('basis', 'Earned', 'money', 'Year-end Bonus: Commission in the bonus year. 13th Month Pay: basic pay in the year.'),
    col('pct', 'Bonus %', 'text', 'The percentage of Commission chosen for the Year-end Bonus.'),
    col('amount', 'Bonus', 'money', 'The Year-end Bonus, or the 13th Month Pay (basic pay ÷ 12).'),
    col('deferred', 'Deferred Deductions', 'money', 'SSS, PhilHealth and Pag-IBIG the Therapist owed, taken off the Year-end Bonus.'),
    col('ca', 'CA deducted', 'money', 'Cash Advance taken off the 13th Month Pay.'),
    col('refund', 'Refund', 'money', 'Government Deduction Refund paid with the Year-end Bonus (2026 only).'),
    { ...col('takesHome', 'Takes home', 'money', 'What the person was handed.'), bold: true },
    col('paidOn', 'Paid on', 'date'),
  ];
  const KIND = { year_end_bonus: 'Year-end Bonus', thirteenth_month: '13th Month Pay' } as const;
  const ORDER = { year_end_bonus: 0, thirteenth_month: 1 } as const;
  const rows: Row[] = list
    .sort((a, b) => ORDER[a.b.kind] - ORDER[b.b.kind] || a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName))
    .map(({ b, firstName, lastName }) => {
      const yeb = b.kind === 'year_end_bonus';
      return {
        id: b.id,
        kind: KIND[b.kind],
        name: `${lastName}, ${firstName}`,
        basis: b.basis,
        pct: yeb && b.bp ? `${(b.bp / 100).toFixed(2).replace(/\.?0+$/, '')}%` : '',
        amount: b.amount,
        deferred: yeb ? b.deduction : 0,
        ca: yeb ? 0 : b.deduction,
        refund: b.refund,
        takesHome: b.amount - b.deduction + b.refund,
        paidOn: b.paidAt!.slice(0, 10),
      };
    });
  return {
    title: `Bonuses ${year}`,
    columns,
    rows: withSubtotals(columns, rows, 'kind'),
    totals: totalsOf(columns, rows),
    note: 'Paid ones only. A Year-end Bonus belongs to the bonus year it is paid in: Commission from the day after last year’s cut-off to this year’s cut-off. Print gives the same page that was handed out.',
  };
}

async function inventory(db: Db, r: Range): Promise<Report> {
  const [list, ins, outs, allIns, allOuts] = await Promise.all([
    db.select().from(items).orderBy(asc(items.name), asc(items.unit)),
    db
      .select({ id: stockIns.itemId, qty: sql<number>`sum(${stockIns.qty})`, spent: sql<number>`sum(${stockIns.qty} * coalesce(${stockIns.unitPrice}, 0))` })
      .from(stockIns)
      .where(and(eq(stockIns.kind, 'purchase'), gte(stockIns.purchaseDate, r.from), lte(stockIns.purchaseDate, r.to)))
      .groupBy(stockIns.itemId),
    db
      .select({ id: stockOuts.itemId, qty: sql<number>`sum(${stockOuts.qty})`, last: sql<string>`max(${stockOuts.date})` })
      .from(stockOuts)
      .where(and(gte(stockOuts.date, r.from), lte(stockOuts.date, r.to)))
      .groupBy(stockOuts.itemId),
    db.select({ id: stockIns.itemId, qty: sql<number>`sum(${stockIns.qty})` }).from(stockIns).groupBy(stockIns.itemId),
    db.select({ id: stockOuts.itemId, qty: sql<number>`sum(${stockOuts.qty})` }).from(stockOuts).groupBy(stockOuts.itemId),
  ]);
  const columns = [
    { ...col('name', 'Item'), sortable: true },
    col('unit', 'Unit'),
    col('received', 'Received', 'int'),
    col('spent', 'Spent', 'money'),
    col('used', 'Taken out', 'int'),
    { ...col('lastOut', 'Last taken out', 'date'), sortable: true },
    { ...col('onHand', 'On hand now', 'int'), sortable: true },
  ];
  const rows = list.map((i) => ({
    name: i.name,
    unit: i.unit,
    received: n(ins.find((x) => x.id === i.id)?.qty),
    spent: n(ins.find((x) => x.id === i.id)?.spent),
    used: n(outs.find((x) => x.id === i.id)?.qty),
    lastOut: outs.find((x) => x.id === i.id)?.last ?? null,
    onHand: n(allIns.find((x) => x.id === i.id)?.qty) - n(allOuts.find((x) => x.id === i.id)?.qty),
  }));
  return { title: 'Inventory', columns, rows, totals: totalsOf(columns, rows) };
}

async function expenseReport(db: Db, r: Range): Promise<Report> {
  const [byCat, cats, outs, bought, laundry] = await Promise.all([
    db
      .select({ id: expenses.categoryId, count: sql<number>`count(*)`, amount: sql<number>`sum(${expenses.amount})` })
      .from(expenses)
      .where(and(eq(expenses.status, 'confirmed'), gte(expenses.date, r.from), lte(expenses.date, r.to)))
      .groupBy(expenses.categoryId),
    db.select().from(expenseCategories),
    db
      .select({ category: cashOuts.category, count: sql<number>`count(*)`, amount: sql<number>`sum(${cashOuts.amount})` })
      .from(cashOuts)
      .where(
        and(
          gte(cashOuts.businessDay, r.from),
          lte(cashOuts.businessDay, r.to),
          notInArray(cashOuts.category, ['on_call_commission', 'cash_advance', 'gcash_tip']),
          sql`not exists (select 1 from ${stockIns} where ${stockIns.cashOutId} = ${cashOuts.id})`,
        ),
      )
      .groupBy(cashOuts.category),
    db
      .select({ count: sql<number>`count(*)`, amount: sql<number>`coalesce(sum(${stockIns.qty} * coalesce(${stockIns.unitPrice}, 0)), 0)` })
      .from(stockIns)
      .where(and(eq(stockIns.kind, 'purchase'), gte(stockIns.purchaseDate, r.from), lte(stockIns.purchaseDate, r.to)))
      .get(),
    db
      .select({ breakdownJson: cashOuts.breakdownJson })
      .from(cashOuts)
      .where(and(eq(cashOuts.category, 'laundry'), isNotNull(cashOuts.breakdownJson), gte(cashOuts.businessDay, r.from), lte(cashOuts.businessDay, r.to)))
      .orderBy(asc(cashOuts.businessDay)),
  ]);
  // The Laundry row lists the days paid for (its Laundry Breakdowns), without changing the totals.
  const laundryDays = laundry
    .flatMap((x) => parseLaundryBreakdown(x.breakdownJson) ?? [])
    .map((d) => `${shortDate(d.day)} ${(d.amount / 100).toFixed(2)}`)
    .join(' · ');
  const columns = [col('source', 'Where recorded'), col('category', 'Category'), col('count', 'Entries', 'int'), col('amount', 'Amount', 'money'), col('detail', 'Days paid for')];
  const rows: Row[] = [
    ...byCat.map((x) => ({ source: 'Expenses', category: cats.find((c) => c.id === x.id)?.name ?? x.id, count: n(x.count), amount: n(x.amount) })),
    ...outs.map((x) => ({ source: 'Drawer Cash-out', category: CASH_OUT_LABELS[x.category] ?? x.category, count: n(x.count), amount: n(x.amount), detail: x.category === 'laundry' && laundryDays ? laundryDays : null })),
    ...(n(bought?.count) ? [{ source: 'Inventory', category: 'Inventory purchases', count: n(bought?.count), amount: n(bought?.amount) }] : []),
  ].sort((a, b) => n(b.amount) - n(a.amount));
  return { title: 'Expenses', columns, rows, totals: totalsOf(columns, rows), note: 'Confirmed Expenses only. Payroll, On-call pay and Cash Advances are not included.' };
}

const BUILDERS: Record<ReportName, (db: Db, r: Range) => Promise<Report>> = {
  'daily-sales': dailySales,
  payments: paymentsReport,
  'therapist-sales': therapistSales,
  'therapist-detail': therapistDetail,
  'therapist-changes': therapistChangesReport,
  guests,
  'service-times': serviceTimesReport,
  foc,
  payroll,
  'payroll-payments': payrollPayments,
  bonuses: bonusReport,
  'minimum-wage': minimumWageReport,
  'promo-results': promoResultsReport,
  inventory,
  expenses: expenseReport,
};

const query = z
  .object({
    from: isoDate,
    to: isoDate,
    therapist: z.string().min(1).optional(),
    guest: z.string().trim().max(80).optional(),
    method: z.enum(['cash', 'gcash', 'voucher']).optional(),
    staff: z.string().min(1).optional(),
    by: z.enum(['month']).optional(),
    /** Payroll payments: from the shop's cash, or paid another way. */
    source: z.enum(['shop', 'other']).optional(),
    /** Minimum wage what-if: another daily minimum to try, in centavos. */
    wage: z.coerce.number().int().min(1).max(1_000_000).optional(),
  })
  .refine((q) => q.from <= q.to, 'The start date must be on or before the end date.')
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 <= 366, 'Choose at most a year at a time.');

export const reportRoutes = new Hono<AuthedEnv>()
  .use('/reports/*', requireAuth)
  .get('/reports/:name', zValidator('query', query, invalidInput), async (c) => {
    const name = c.req.param('name') as ReportName;
    if (!REPORTS.includes(name)) return fail(c, 404, 'not_found', 'No such report.');
    const role = c.var.user.role;
    const range = c.req.valid('query');
    if (!reportsFor(role).includes(name)) return fail(c, 403, 'forbidden', 'You do not have access to this report.');
    if (!choosesReportDates(role, name)) {
      const today = businessDayOf(new Date());
      if (range.from !== today || range.to !== today) return fail(c, 403, 'today_only', 'You can see today’s figures only.');
    }
    return c.json({ report: await BUILDERS[name](c.var.db, range), ...range });
  });
