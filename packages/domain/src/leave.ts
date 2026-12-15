import type { IsoDate } from './calendar';
import type { Centavos } from './money';

/** Service Incentive Leave: paid leave days a Receptionist has each calendar year. */
export const PAID_LEAVE_DAYS = 5;
/** The first day paid leave can be taken (owner's decision, 2026-12-15): nothing is earned or paid out for 2026. */
export const PAID_LEAVE_FROM: IsoDate = '2027-01-01';
/** A day already missed (e.g. sick) can still be filed this many days later. */
export const LEAVE_FILE_BACK_DAYS = 14;

const dayNo = (d: IsoDate) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
export const yearOf = (d: IsoDate): number => Number(d.slice(0, 4));
/** The calendar years with paid leave, up to `last`. */
export const paidLeaveYears = (last: number): number[] => Array.from({ length: Math.max(0, last - yearOf(PAID_LEAVE_FROM) + 1) }, (_, i) => yearOf(PAID_LEAVE_FROM) + i);

/** Days as hundredths, so shares of a year stay whole numbers: 208 is 2.08 days. */
export type DayHundredths = number;

/** How many paid leave days can still be filed this year; a day waiting for approval is already spoken for. */
export function paidLeaveLeft(input: { approved: number; pending: number; paidOut: DayHundredths }): number {
  return Math.max(0, Math.floor((PAID_LEAVE_DAYS * 100 - (input.approved + input.pending) * 100 - input.paidOut) / 100));
}

/** A time as Receptionist; `to` null while it goes on. */
export type Stint = { from: IsoDate; to: IsoDate | null };

/** The days of a year inside these stints, both ends counted. */
export function daysHeldIn(year: number, stints: readonly Stint[]): number {
  const first = dayNo(`${year}-01-01`);
  const last = dayNo(`${year}-12-31`);
  return stints.reduce((n, s) => n + Math.max(0, Math.min(s.to ? dayNo(s.to) : last, last) - Math.max(dayNo(s.from), first) + 1), 0);
}

/**
 * Unused paid leave turned into cash: the year's 5 days for the share of the year held as Receptionist
 * (a full year earns all 5), less the days taken and any already paid out. Never below zero: days taken
 * beyond the share earned are not taken back.
 */
export function unusedLeave(input: { year: number; stints: readonly Stint[]; taken: number; paidOut: DayHundredths; dailyRate: number }): { earned: DayHundredths; unused: DayHundredths; amount: Centavos } {
  const inYear = dayNo(`${input.year}-12-31`) - dayNo(`${input.year}-01-01`) + 1;
  const earned = Math.round((PAID_LEAVE_DAYS * 100 * daysHeldIn(input.year, input.stints)) / inYear);
  const unused = Math.max(0, earned - input.taken * 100 - input.paidOut);
  return { earned, unused, amount: Math.round((input.dailyRate * unused) / 100) as Centavos };
}

/** 208 → "2.08 days", 100 → "1 day". */
export const leaveDaysText = (hundredths: DayHundredths): string => `${hundredths / 100} ${hundredths === 100 ? 'day' : 'days'}`;
