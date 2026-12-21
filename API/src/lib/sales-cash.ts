import { and, desc, eq, gt, gte, isNotNull, lt, lte, ne, sql } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { businessDayOf, handoverReminder, lastCompletedPayWeek, payWeekOf, pettyCashBalance, salesCashAnchor, topUpNeeded, transferDay, weekdayOf, type Centavos } from '@spa/domain';
import { businessDays, cashOuts, cashTransfers, payments, payrolls, sales, voucherPayments, voucherSales } from '@spa/db';

const n = (v: unknown) => Number(v ?? 0);

/**
 * Net Sales Cash that came in over Business Days `from`..`to`: cash taken
 * for Services and Vouchers, less Cash-outs paid from Sales Cash and less
 * transfers (Payroll paid, Top-ups, Handovers).
 */
export async function netSalesCash(db: DrizzleD1Database, from: string, to: string): Promise<Centavos> {
  if (from > to) return 0 as Centavos;
  const [paid, vouchers, outs, moved] = await Promise.all([
    db
      .select({ s: sql<number>`sum(${payments.amount})` })
      .from(payments)
      .innerJoin(sales, eq(sales.id, payments.saleId))
      .where(and(eq(payments.method, 'cash'), eq(sales.status, 'paid'), gte(payments.businessDay, from), lte(payments.businessDay, to)))
      .get(),
    db
      .select({ s: sql<number>`sum(${voucherPayments.amount})` })
      .from(voucherPayments)
      .innerJoin(voucherSales, eq(voucherSales.id, voucherPayments.voucherSaleId))
      .where(and(eq(voucherPayments.method, 'cash'), eq(voucherSales.status, 'paid'), gte(voucherPayments.businessDay, from), lte(voucherPayments.businessDay, to)))
      .get(),
    db
      .select({ s: sql<number>`sum(${cashOuts.amount})` })
      .from(cashOuts)
      .where(and(eq(cashOuts.source, 'sales'), gte(cashOuts.businessDay, from), lte(cashOuts.businessDay, to)))
      .get(),
    db
      .select({ s: sql<number>`sum(${cashTransfers.amount})` })
      .from(cashTransfers)
      .where(and(ne(cashTransfers.kind, 'opening'), gte(cashTransfers.businessDay, from), lte(cashTransfers.businessDay, to)))
      .get(),
  ]);
  return (n(paid?.s) + n(vouchers?.s) - n(outs?.s) - n(moved?.s)) as Centavos;
}

/**
 * Net Sales Cash of Business Day `day` recorded before the moment `before`
 * (ISO): what had come in and gone out of it so far that day. With the day's
 * starting Sales Cash, it gives what the shop should have held at that moment.
 */
export async function netSalesCashBefore(db: DrizzleD1Database, day: string, before: string): Promise<Centavos> {
  const [paid, vouchers, outs, moved] = await Promise.all([
    db
      .select({ s: sql<number>`sum(${payments.amount})` })
      .from(payments)
      .innerJoin(sales, eq(sales.id, payments.saleId))
      .where(and(eq(payments.method, 'cash'), eq(sales.status, 'paid'), eq(payments.businessDay, day), lt(payments.createdAt, before)))
      .get(),
    db
      .select({ s: sql<number>`sum(${voucherPayments.amount})` })
      .from(voucherPayments)
      .innerJoin(voucherSales, eq(voucherSales.id, voucherPayments.voucherSaleId))
      .where(and(eq(voucherPayments.method, 'cash'), eq(voucherSales.status, 'paid'), eq(voucherPayments.businessDay, day), lt(voucherPayments.createdAt, before)))
      .get(),
    db
      .select({ s: sql<number>`sum(${cashOuts.amount})` })
      .from(cashOuts)
      .where(and(eq(cashOuts.source, 'sales'), eq(cashOuts.businessDay, day), lt(cashOuts.createdAt, before)))
      .get(),
    db
      .select({ s: sql<number>`sum(${cashTransfers.amount})` })
      .from(cashTransfers)
      .where(and(ne(cashTransfers.kind, 'opening'), eq(cashTransfers.businessDay, day), lt(cashTransfers.createdAt, before)))
      .get(),
  ]);
  return (n(paid?.s) + n(vouchers?.s) - n(outs?.s) - n(moved?.s)) as Centavos;
}

/**
 * How the Sales Cash in the shop built up since the moment `after` (ISO,
 * usually the last Cash Handover): cash received per Business Day, newest
 * first, what was paid out of it, Home Service fare not yet back (less any
 * Commute paid in cash), Day Close counts over or short, and what
 * was already there before (`carried`), so the parts add up to `inShop`.
 */
export async function salesCashSince(db: DrizzleD1Database, after: string, inShop: number) {
  const [paid, vouchers, outs, moved, fares, closes] = await Promise.all([
    db
      .select({ day: payments.businessDay, s: sql<number>`sum(${payments.amount})` })
      .from(payments)
      .innerJoin(sales, eq(sales.id, payments.saleId))
      .where(and(eq(payments.method, 'cash'), eq(sales.status, 'paid'), gt(payments.createdAt, after)))
      .groupBy(payments.businessDay),
    db
      .select({ day: voucherPayments.businessDay, s: sql<number>`sum(${voucherPayments.amount})` })
      .from(voucherPayments)
      .innerJoin(voucherSales, eq(voucherSales.id, voucherPayments.voucherSaleId))
      .where(and(eq(voucherPayments.method, 'cash'), eq(voucherSales.status, 'paid'), gt(voucherPayments.createdAt, after)))
      .groupBy(voucherPayments.businessDay),
    db
      .select({ s: sql<number>`sum(${cashOuts.amount})` })
      .from(cashOuts)
      .where(and(eq(cashOuts.source, 'sales'), gt(cashOuts.createdAt, after)))
      .get(),
    db
      .select({ s: sql<number>`sum(${cashTransfers.amount})` })
      .from(cashTransfers)
      .where(and(ne(cashTransfers.kind, 'opening'), ne(cashTransfers.kind, 'home_fare'), gt(cashTransfers.createdAt, after)))
      .get(),
    db
      .select({ s: sql<number>`sum(${cashTransfers.amount})` })
      .from(cashTransfers)
      .where(and(eq(cashTransfers.kind, 'home_fare'), gt(cashTransfers.createdAt, after)))
      .get(),
    db
      .select({ s: sql<number>`sum(${businessDays.countedCash} - ${businessDays.expectedCash})` })
      .from(businessDays)
      .where(and(isNotNull(businessDays.countedCash), isNotNull(businessDays.expectedCash), gt(businessDays.closedAt, after)))
      .get(),
  ]);
  const byDay = new Map<string, number>();
  for (const x of [...paid, ...vouchers]) byDay.set(x.day, (byDay.get(x.day) ?? 0) + n(x.s));
  const days = [...byDay].map(([day, cash]) => ({ day, cash })).sort((a, b) => b.day.localeCompare(a.day));
  const cash = days.reduce((t, d) => t + d.cash, 0);
  const paidOut = n(outs?.s) + n(moved?.s);
  const homeFare = n(fares?.s);
  const countDifference = n(closes?.s);
  return { days, paidOut, homeFare, countDifference, carried: inShop - cash + paidOut + homeFare - countDifference };
}

/** Sales Cash that should be in the shop at the start of Business Day `day` (ADR 0003). */
export async function salesCashAtStartOf(db: DrizzleD1Database, day: string): Promise<Centavos> {
  const [closed, opening] = await Promise.all([
    db
      .select({ date: businessDays.date, countedCash: businessDays.countedCash })
      .from(businessDays)
      .where(and(lt(businessDays.date, day), isNotNull(businessDays.closedAt), isNotNull(businessDays.countedCash)))
      .orderBy(desc(businessDays.date))
      .get(),
    db
      .select({ date: cashTransfers.businessDay, amount: cashTransfers.amount })
      .from(cashTransfers)
      .where(and(eq(cashTransfers.kind, 'opening'), lte(cashTransfers.businessDay, day)))
      .orderBy(desc(cashTransfers.businessDay), desc(cashTransfers.createdAt))
      .get(),
  ]);
  const anchor = salesCashAnchor(closed ? { date: closed.date, countedCash: closed.countedCash! } : null, opening ?? null);
  const before = new Date(`${day}T00:00:00Z`);
  before.setUTCDate(before.getUTCDate() - 1);
  return (anchor.amount + (await netSalesCash(db, anchor.fromDay, before.toISOString().slice(0, 10)))) as Centavos;
}

/** The Business Day a cash movement recorded now counts toward. */
export async function currentTransferDay(db: DrizzleD1Database): Promise<string> {
  const today = businessDayOf(new Date());
  const row = await db.select({ closedAt: businessDays.closedAt }).from(businessDays).where(eq(businessDays.date, today)).get();
  return transferDay(today, !!row?.closedAt);
}

/** Sales Cash that should be in the shop right now. */
export async function salesCashNow(db: DrizzleD1Database): Promise<{ day: string; amount: Centavos }> {
  const day = await currentTransferDay(db);
  const [start, today] = await Promise.all([salesCashAtStartOf(db, day), netSalesCash(db, day, day)]);
  return { day, amount: (start + today) as Centavos };
}

export async function pettyCashNow(db: DrizzleD1Database): Promise<Centavos> {
  const [topUps, outs] = await Promise.all([
    db.select({ s: sql<number>`sum(${cashTransfers.amount})` }).from(cashTransfers).where(eq(cashTransfers.kind, 'petty_topup')).get(),
    db.select({ s: sql<number>`sum(${cashOuts.amount})` }).from(cashOuts).where(eq(cashOuts.source, 'petty')).get(),
  ]);
  return pettyCashBalance(n(topUps?.s), n(outs?.s));
}

/**
 * What the Petty Cash Fund was used for since its last Top-up, newest first. `notRefilled` is what that
 * Top-up left short of ₱800, so the items and it add up to what is missing from the fund now.
 */
export async function pettyCashUsed(db: DrizzleD1Database, balance: number) {
  const topUp = await db
    .select({ day: cashTransfers.businessDay, amount: cashTransfers.amount, at: cashTransfers.createdAt })
    .from(cashTransfers)
    .where(eq(cashTransfers.kind, 'petty_topup'))
    .orderBy(desc(cashTransfers.createdAt))
    .get();
  const items = await db
    .select({ id: cashOuts.id, day: cashOuts.businessDay, purpose: cashOuts.purpose, amount: cashOuts.amount })
    .from(cashOuts)
    .where(and(eq(cashOuts.source, 'petty'), topUp ? gt(cashOuts.createdAt, topUp.at) : undefined))
    .orderBy(desc(cashOuts.createdAt));
  const total = items.reduce((s, x) => s + x.amount, 0);
  return { lastTopUp: topUp ? { day: topUp.day, amount: topUp.amount } : null, items, total, notRefilled: topUpNeeded(balance) - total };
}

/**
 * Whether the Receptionist should hand over Sales Cash now, and on a Saturday
 * since when: the moment the last of Payroll, Laundry and the Petty Cash
 * Top-up was paid. Sunday to Wednesday need no check (handoverReminder).
 */
export async function handoverState(db: DrizzleD1Database, today: string) {
  const week = payWeekOf(today, 'therapist');
  const lastWeek = lastCompletedPayWeek(today, 'therapist');
  const [now, weekPayrolls, laundry, petty, topUp] = await Promise.all([
    salesCashNow(db),
    db.select({ id: payrolls.id, status: payrolls.status, net: payrolls.net, releasedAt: payrolls.releasedAt }).from(payrolls).where(and(eq(payrolls.weekStart, lastWeek.start), eq(payrolls.kind, 'therapist'))),
    db
      .select({ createdAt: cashOuts.createdAt })
      .from(cashOuts)
      .where(and(eq(cashOuts.category, 'laundry'), gte(cashOuts.businessDay, week.start)))
      .orderBy(desc(cashOuts.createdAt))
      .get(),
    pettyCashNow(db),
    db
      .select({ createdAt: cashTransfers.createdAt })
      .from(cashTransfers)
      .where(and(eq(cashTransfers.kind, 'petty_topup'), gte(cashTransfers.businessDay, week.start)))
      .orderBy(desc(cashTransfers.createdAt))
      .get(),
  ]);
  const payrollReleased = weekPayrolls.length > 0 && weekPayrolls.every((p) => p.status === 'released');
  const pettyCashFull = topUpNeeded(petty) === 0;
  const reminder = handoverReminder({ today, salesCash: now.amount, payrollReleased, laundryPaid: !!laundry, pettyCashFull });
  const saturday = weekdayOf(today) === 6;
  const dueSince = reminder === 'hand_over' && saturday ? ([laundry?.createdAt, topUp?.createdAt, ...weekPayrolls.map((p) => p.releasedAt)].filter((x): x is string => !!x).sort().at(-1) ?? null) : null;
  return { now, lastWeek, weekPayrolls, payrollReleased, laundryPaid: !!laundry, pettyCashFull, reminder, dueSince };
}
