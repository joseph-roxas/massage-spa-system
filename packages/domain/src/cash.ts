import type { IsoDate } from './calendar';
import type { Centavos } from './money';
import { weekdayOf } from './payroll';

/** The Petty Cash Fund kept at the shop, apart from Sales Cash. */
export const PETTY_CASH_FUND = 80_000 as Centavos;

function addDays(date: IsoDate, days: number): IsoDate {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** What's left in the Petty Cash Fund: ₱800 plus Top-ups, less petty Cash-outs. */
export function pettyCashBalance(topUps: number, pettyCashOuts: number): Centavos {
  return (PETTY_CASH_FUND + topUps - pettyCashOuts) as Centavos;
}

/** The Top-up that brings the fund back to ₱800, or 0. */
export function topUpNeeded(balance: number): Centavos {
  return Math.max(0, PETTY_CASH_FUND - balance) as Centavos;
}

/**
 * Where a running count of Sales Cash starts: the latest closed day's
 * counted cash, or the Super Admin's opening count if that is later.
 * Every cash movement from `fromDay` on is added to `amount`.
 */
export function salesCashAnchor(
  lastClosed: { date: IsoDate; countedCash: number } | null,
  opening: { date: IsoDate; amount: number } | null,
): { amount: Centavos; fromDay: IsoDate } {
  if (opening && (!lastClosed || opening.date > lastClosed.date)) return { amount: opening.amount as Centavos, fromDay: opening.date };
  if (lastClosed) return { amount: lastClosed.countedCash as Centavos, fromDay: addDays(lastClosed.date, 1) };
  return { amount: 0 as Centavos, fromDay: '0000-01-01' };
}

/** One Business Day's effect on Sales Cash, for `salesCashAtCloses`. */
export type SalesCashDay = {
  day: IsoDate;
  /** Cash received less what left Sales Cash that day (Cash-outs, Payroll paid, Top-ups, Handovers). */
  net: number;
  /** An opening count entered for that day: the shop held this much as the day began. */
  opening: number | null;
  /** The Day Close count, when the day was closed with one. */
  counted: number | null;
};

/**
 * Sales Cash in the shop at the end of each day, running on from `start`
 * (what was there as the first day began). The same rule as the running
 * count (ADR 0003): an opening count restarts it, and a Day Close count
 * replaces whatever was expected, over or short.
 */
export function salesCashAtCloses(start: number, days: readonly SalesCashDay[]): Map<IsoDate, Centavos> {
  const out = new Map<IsoDate, Centavos>();
  let running = start;
  for (const d of [...days].sort((a, b) => a.day.localeCompare(b.day))) {
    if (d.opening !== null) running = d.opening;
    running += d.net;
    if (d.counted !== null) running = d.counted;
    out.set(d.day, running as Centavos);
  }
  return out;
}

/** The Business Day a cash movement made now counts toward: today, or the next day once today is closed. */
export function transferDay(today: IsoDate, todayClosed: boolean): IsoDate {
  return todayClosed ? addDays(today, 1) : today;
}

export type HandoverReminder =
  /** Keep holding Sales Cash: Payroll, Laundry or the Petty Cash Top-up is still to be paid. */
  | 'hold'
  /** Hand all Sales Cash to the owner now. */
  | 'hand_over'
  /** Nothing to hand over. */
  | 'none';

/**
 * Wednesday-to-Friday sales are held for Payroll, Laundry and the Petty Cash
 * Top-up, so Thursday and Friday always hold. Saturday hands over once last
 * week's Payroll is released, Laundry is paid and petty cash is back at
 * ₱800. Sunday to Wednesday hand over whatever has built up.
 */
export function handoverReminder(input: { today: IsoDate; salesCash: number; payrollReleased: boolean; laundryPaid: boolean; pettyCashFull: boolean }): HandoverReminder {
  if (input.salesCash <= 0) return 'none';
  const day = weekdayOf(input.today);
  if (day === 4 || day === 5) return 'hold';
  if (day === 6) return input.payrollReleased && input.laundryPaid && input.pettyCashFull ? 'hand_over' : 'hold';
  return 'hand_over';
}

/** One Payroll of the week, and what was handed over so far. */
export type PayrollProgress = { status: 'draft' | 'approved' | 'released'; net: number; paid: number };
type Group = { count: number; amount: Centavos };

/**
 * How far a week's Payroll is, all in net pay: who was paid in full, who got only a part, who got nothing
 * yet, and what is still needed to finish. A net pay below zero has nothing to hand over. Null before the
 * week's Payroll is generated. `short` is what Sales Cash lacks for the rest.
 */
export function payrollProgress(rows: readonly PayrollProgress[], salesCash: number) {
  if (!rows.length) return null;
  const due = (r: PayrollProgress) => Math.max(0, r.net);
  const group = (list: readonly PayrollProgress[], amount: (r: PayrollProgress) => number): Group => ({ count: list.length, amount: list.reduce((s, r) => s + amount(r), 0) as Centavos });
  const open = rows.filter((r) => r.status !== 'released');
  const needed = open.reduce((s, r) => s + Math.max(0, r.net - r.paid), 0);
  return {
    net: group(rows, due),
    full: group(rows.filter((r) => r.status === 'released'), (r) => r.paid),
    /** `amount` is what they got so far, `of` their whole net pay. */
    part: { ...group(open.filter((r) => r.paid > 0), (r) => r.paid), of: open.filter((r) => r.paid > 0).reduce((s, r) => s + due(r), 0) as Centavos },
    unpaid: group(open.filter((r) => r.paid <= 0), due),
    /** Not approved yet, so their amounts can still change. */
    drafts: rows.filter((r) => r.status === 'draft').length,
    needed: needed as Centavos,
    short: Math.max(0, needed - Math.max(0, salesCash)) as Centavos,
  };
}
