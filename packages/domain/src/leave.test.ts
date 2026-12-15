import { describe, expect, it } from 'vitest';
import { daysHeldIn, leaveDaysText, leaveFrom, oneYearAfter, paidLeaveLeft, paidLeaveYears, unusedLeave } from './leave';
import { onPaidLeave, payLines, receptionistDay, receptionistPayroll, type ReceptionistRules } from './payroll';

describe('Service Incentive Leave', () => {
  it('starts on 2026-12-14, and Sick Leave in 2027', () => {
    expect(paidLeaveYears(2025)).toEqual([]);
    expect(paidLeaveYears(2028)).toEqual([2026, 2027, 2028]);
    expect(leaveFrom('incentive', '2019-03-01')).toBe('2026-12-14');
    expect(leaveFrom('sick', '2019-03-01')).toBe('2027-01-01');
  });

  it('needs one year of service', () => {
    expect(leaveFrom('incentive', '2027-07-01')).toBe('2028-07-01');
    expect(leaveFrom('sick', '2027-07-01')).toBe('2028-07-01');
    expect(oneYearAfter('2028-02-29')).toBe('2029-03-01');
  });

  it('counts 2026 as earned in full, for whoever held the role then', () => {
    const in2026 = (from: string, to: string | null) => unusedLeave({ year: 2026, stints: [{ from, to }], taken: 1, paidOut: 0, dailyRate: 60_000 });
    expect(in2026('2026-12-14', null)).toEqual({ earned: 500, unused: 400, amount: 240_000 });
    expect(in2026('2027-01-01', null)).toMatchObject({ earned: 0, unused: 0 });
  });

  it('leaves 5 days a year, less those approved, waiting or paid out', () => {
    expect(paidLeaveLeft({ approved: 0, pending: 0, paidOut: 0 })).toBe(5);
    expect(paidLeaveLeft({ approved: 3, pending: 1, paidOut: 0 })).toBe(1);
    expect(paidLeaveLeft({ approved: 4, pending: 1, paidOut: 0 })).toBe(0);
    expect(paidLeaveLeft({ approved: 1, pending: 0, paidOut: 130 })).toBe(2);
  });

  it('counts the days of a year in each stint, both ends included', () => {
    expect(daysHeldIn(2027, [{ from: '2026-12-01', to: null }])).toBe(365);
    expect(daysHeldIn(2028, [{ from: '2026-12-01', to: null }])).toBe(366);
    expect(daysHeldIn(2027, [{ from: '2026-12-01', to: '2027-01-31' }, { from: '2027-12-31', to: null }])).toBe(32);
    expect(daysHeldIn(2027, [{ from: '2026-01-01', to: '2026-12-31' }])).toBe(0);
  });

  it('turns a full year’s unused days into cash at the daily rate', () => {
    expect(unusedLeave({ year: 2027, stints: [{ from: '2026-12-01', to: null }], taken: 2, paidOut: 0, dailyRate: 60_000 })).toEqual({ earned: 500, unused: 300, amount: 180_000 });
  });

  it('pro-rates it when they leave or change role during the year', () => {
    // 181 of 365 days: 2.48 days earned, 1 taken.
    expect(unusedLeave({ year: 2027, stints: [{ from: '2026-12-01', to: '2027-06-30' }], taken: 1, paidOut: 0, dailyRate: 60_000 })).toEqual({ earned: 248, unused: 148, amount: 88_800 });
  });

  it('never takes back days used beyond the share earned', () => {
    expect(unusedLeave({ year: 2027, stints: [{ from: '2026-12-01', to: '2027-02-28' }], taken: 5, paidOut: 0, dailyRate: 60_000 })).toMatchObject({ unused: 0, amount: 0 });
  });

  it('reads as days', () => {
    expect(leaveDaysText(100)).toBe('1 day');
    expect(leaveDaysText(148)).toBe('1.48 days');
  });
});

describe('a paid leave day on a Payroll', () => {
  const rules: ReceptionistRules = {
    shift: { start: '14:00', end: '23:00', mealBreakMin: 60 },
    restWeekday: 0,
    premiums: {
      ordinary: { workedPct: 100, otPct: 125 },
      restDay: { workedPct: 130, otPct: 169 },
      special: { workedPct: 130, otPct: 169 },
      specialOnRestDay: { workedPct: 150, otPct: 195 },
      regular: { workedPct: 200, otPct: 260 },
      regularOnRestDay: { workedPct: 260, otPct: 338 },
      regularUnworkedPct: 100,
    },
  };
  it('pays the daily rate as its own line, counts as basic pay and not as a day present', () => {
    const off = receptionistDay({ date: '2027-01-12', holiday: null, entries: [], earlyCloseAt: null, dailyRate: 60_000, rules });
    const days = [onPaidLeave(off)];
    const pay = receptionistPayroll({ days, gov: { sss: 1_000, phic: 500, pagibig: 500 }, caRepayment: 0 });
    expect(pay).toMatchObject({ gross: 60_000, basic: 60_000, govSss: 1_000, net: 58_000 });
    const lines = payLines({ ...pay, kind: 'receptionist', days, adjustments: 0 });
    expect(lines.earnings).toMatchObject({ basic: 0, paidLeave: 60_000 });
    expect(lines.daysPresent).toBe(0);
    expect(lines.totalEarned - lines.totalDeductions).toBe(pay.net);
  });
});
