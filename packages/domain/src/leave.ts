import type { IsoDate } from './calendar';
import type { Centavos } from './money';

export type LeaveKind = 'incentive' | 'sick' | 'unpaid';
export const LEAVE_KIND_NAMES: Record<LeaveKind, string> = { incentive: 'Service Incentive Leave', sick: 'Sick Leave', unpaid: 'Unpaid Leave' };

/** Days a Receptionist has each calendar year, of Service Incentive Leave and of Sick Leave alike. */
export const PAID_LEAVE_DAYS = 5;
/** The first day Service Incentive Leave can be taken: the start of the Receptionist role it was promised with (ADR 0013). */
export const INCENTIVE_LEAVE_FROM: IsoDate = '2026-12-14';
/** The first day Sick Leave can be taken. */
export const SICK_LEAVE_FROM: IsoDate = '2027-01-01';
/** Sick Leave is filed at most this many calendar days after the day they came back to work. */
export const SICK_FILE_DAYS = 2;
/** 2026 was promised whole, so its 5 days are not pro-rated from December 14. */
const FULLY_EARNED_YEAR = 2026;

const dayNo = (d: IsoDate) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
export const yearOf = (d: IsoDate): number => Number(d.slice(0, 4));
/** The calendar years with paid leave, up to `last`. */
export const paidLeaveYears = (last: number): number[] => Array.from({ length: Math.max(0, last - yearOf(INCENTIVE_LEAVE_FROM) + 1) }, (_, i) => yearOf(INCENTIVE_LEAVE_FROM) + i);

/** The day one year of service is completed, which paid leave needs: the same date a year on, whatever the role. */
export function oneYearAfter(hired: IsoDate): IsoDate {
  const date = `${yearOf(hired) + 1}${hired.slice(4)}`;
  return date.endsWith('-02-29') ? `${date.slice(0, 4)}-03-01` : date;
}
/** The first day this kind of paid leave can be taken by someone hired on this date. */
export const leaveFrom = (kind: Exclude<LeaveKind, 'unpaid'>, hired: IsoDate): IsoDate =>
  [oneYearAfter(hired), kind === 'sick' ? SICK_LEAVE_FROM : INCENTIVE_LEAVE_FROM].sort().at(-1)!;

/** Days as hundredths, so shares of a year stay whole numbers: 208 is 2.08 days. */
export type DayHundredths = number;

/** How many days of one kind of paid leave can still be filed this year; a day waiting for approval is already spoken for. */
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
 * Unused Service Incentive Leave turned into cash: the year's 5 days for the share of the year held as Receptionist
 * after one year of service (a full year earns all 5, and so did 2026), less the days taken and any already paid out. Never below zero: days taken
 * beyond the share earned are not taken back.
 */
export function unusedLeave(input: { year: number; stints: readonly Stint[]; taken: number; paidOut: DayHundredths; dailyRate: number }): { earned: DayHundredths; unused: DayHundredths; amount: Centavos } {
  const inYear = dayNo(`${input.year}-12-31`) - dayNo(`${input.year}-01-01`) + 1;
  const held = daysHeldIn(input.year, input.stints);
  const earned = input.year === FULLY_EARNED_YEAR ? (held > 0 ? PAID_LEAVE_DAYS * 100 : 0) : Math.round((PAID_LEAVE_DAYS * 100 * held) / inYear);
  const unused = Math.max(0, earned - input.taken * 100 - input.paidOut);
  return { earned, unused, amount: Math.round((input.dailyRate * unused) / 100) as Centavos };
}

/** 208 → "2.08 days", 100 → "1 day". */
export const leaveDaysText = (hundredths: DayHundredths): string => `${hundredths / 100} ${hundredths === 100 ? 'day' : 'days'}`;
