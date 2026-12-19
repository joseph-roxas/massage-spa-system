import type { Centavos } from './money';
import type { PaymentMethod } from './pricing';
import { manilaInstant } from './business-day';

/** Closing the shop before this is an Early Close. */
export const SHOP_CLOSING_TIME = '23:00';

export type DayTotals = {
  /** Sales Cash already in the shop when this count started (ADR 0003). */
  carriedIn: Centavos;
  cashIn: Centavos;
  gcashIn: Centavos;
  /** Cash-outs paid from Sales Cash; petty cash comes from its own fund. */
  cashOut: Centavos;
  /** Payroll paid from the shop, Petty Cash Top-ups and Cash Handovers. */
  transfersOut: Centavos;
  /** All Sales Cash that should be in the shop. */
  expectedCash: Centavos;
  /** GCash from sales, plus GCash Tips whose cash was given from the drawer. */
  expectedGcash: Centavos;
};

export function dayTotals(
  payments: readonly { method: PaymentMethod; amount: number }[],
  cashOuts: readonly { amount: number }[],
  carry: { carriedIn?: number; transfersOut?: number; gcashTips?: number } = {},
): DayTotals {
  const sum = (xs: readonly { amount: number }[]) => xs.reduce((s, x) => s + x.amount, 0) as Centavos;
  const cashIn = sum(payments.filter((p) => p.method === 'cash'));
  const gcashIn = sum(payments.filter((p) => p.method === 'gcash'));
  const cashOut = sum(cashOuts);
  const carriedIn = (carry.carriedIn ?? 0) as Centavos;
  const transfersOut = (carry.transfersOut ?? 0) as Centavos;
  return {
    carriedIn,
    cashIn,
    gcashIn,
    cashOut,
    transfersOut,
    expectedCash: (carriedIn + cashIn - cashOut - transfersOut) as Centavos,
    expectedGcash: (gcashIn + (carry.gcashTips ?? 0)) as Centavos,
  };
}

/**
 * What each On-call Therapist is still owed for the day: their Commission
 * less any on-call Cash-outs already paid to them.
 */
export function onCallOwed(
  commissions: readonly { staffId: string; amount: number }[],
  paid: readonly { staffId: string; amount: number }[],
): { staffId: string; amount: Centavos }[] {
  const owed = new Map<string, number>();
  for (const c of commissions) owed.set(c.staffId, (owed.get(c.staffId) ?? 0) + c.amount);
  for (const p of paid) owed.set(p.staffId, (owed.get(p.staffId) ?? 0) - p.amount);
  return [...owed]
    .filter(([, amount]) => amount > 0)
    .map(([staffId, amount]) => ({ staffId, amount: amount as Centavos }));
}

/** A closed day's figures. `countedCash` is null only on a day that was closed without a count. */
export type DayFigures = { expectedCash: number; expectedGcash: number; countedCash: number | null; variance: number | null };
/** Cash and GCash a correction adds to a day, or takes off it. */
export type DayMove = { cash: number; gcash: number };

/** A closed day after a correction: what was expected moves and the variance follows; what was counted stays (ADR 0003). */
export function movedDay(day: DayFigures, move: DayMove): DayFigures {
  const expectedCash = day.expectedCash + move.cash;
  return { expectedCash, expectedGcash: day.expectedGcash + move.gcash, countedCash: day.countedCash, variance: day.countedCash === null ? day.variance : day.countedCash - expectedCash };
}

/** What an On-call Difference becomes when its day is closed again: that Day Close pays any shortfall, so only an overpayment stays. */
export const differenceAfterClose = (commission: number, paid: number): number => Math.min(0, commission - paid);

/**
 * When an Auto Clock-out ends a time record left open overnight: at its Business Day's Day Close,
 * or at closing time (11:00pm) if the day was never closed, but never before the clock-in itself.
 */
export function autoClockOutAt(entry: { businessDay: string; clockIn: string }, closedAt: string | null): string {
  const target = closedAt ?? manilaInstant(entry.businessDay, SHOP_CLOSING_TIME).toISOString();
  return target > entry.clockIn ? target : entry.clockIn;
}
