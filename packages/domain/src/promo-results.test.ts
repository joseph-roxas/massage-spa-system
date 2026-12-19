import { describe, expect, it } from 'vitest';
import { EVERY_DAY, promoProblem, weekdaysText } from './catalogue';
import { payrollProgress } from './cash';
import { pesos } from './money';
import { normalDay, promoResult, promoRunInsight, promoTiming, signedPercent, usualSwing, type PromoDay, type PromoRun } from './promo-results';

const shift = (d: string, by: number) => new Date(Date.parse(`${d}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);
/** Days from `from`, each Guest paying ₱500 with ₱150 of Commission. */
const stretch = (from: string, guests: readonly number[], timed = true): PromoDay[] =>
  guests.map((g, i) => ({ date: shift(from, i), guests: g, sales: g * pesos(500), commission: g * pesos(150), timed }));
const times = (n: number, g: number) => Array.from({ length: n }, () => g);
const never = () => false;

describe('Promo weekdays', () => {
  it('reads them the way a person would', () => {
    expect(weekdaysText(undefined)).toBe('every day');
    expect(weekdaysText([2, 3, 4])).toBe('Tuesday to Thursday');
    expect(weekdaysText([0, 5, 6])).toBe('Friday to Sunday');
    expect(weekdaysText([1, 3, 5])).toBe('Monday, Wednesday and Friday');
    expect(weekdaysText([2, 3])).toBe('Tuesday and Wednesday');
    expect(weekdaysText([4])).toBe('Thursday');
  });
  it('covers a Service only on those days', () => {
    const promo = { serviceId: 's', percentBp: 1000, startTime: '14:00', endTime: '18:00', validFrom: '2027-02-01', validTo: '2027-03-31', weekdays: [2, 3, 4], active: true };
    // 2027-02-02 is a Tuesday.
    expect(promoProblem(promo, { serviceId: 's', startDate: '2027-02-02', startTime: '15:00' })).toBeNull();
    expect(promoProblem(promo, { serviceId: 's', startDate: '2027-02-05', startTime: '15:00' })).toBe('Only on Tuesday to Thursday');
  });
});

describe('a normal day', () => {
  // Monday 2027-01-04: four weeks of 10 a day, 20 on Saturdays and Sundays.
  const before = stretch('2027-01-04', Array.from({ length: 28 }, (_, i) => (i % 7 >= 5 ? 20 : 10)));
  it('compares weekdays with the same weekdays', () => {
    const weekend = stretch('2027-02-06', [5, 5]);
    expect(normalDay([...before, ...weekend], weekend, '2027-02-01', 4, never)!.guests).toBe(20);
  });
  it('leaves out skipped days, and needs two of each weekday', () => {
    const monday = stretch('2027-02-01', [12]);
    const odd = before.map((d) => (d.date === '2027-01-25' ? { ...d, guests: 100 } : d));
    expect(normalDay(odd, monday, '2027-02-01', 4, (d) => d === '2027-01-25')!.guests).toBe(10);
    expect(normalDay(before, monday, '2027-02-01', 4, (d) => d !== '2027-01-25')).toBeNull();
  });
});

describe('whether a Promo paid', () => {
  // 30 weeks that swing by a Guest a day from week to week, then 4 weeks of the run.
  const from = '2027-02-01';
  const past = stretch(shift(from, -210), Array.from({ length: 210 }, (_, i) => (Math.floor(i / 7) % 2 ? 11 : 9)));
  const run: PromoRun = { from, to: shift(from, 27), weekdays: EVERY_DAY, running: false, used: 56, discounts: 56 * pesos(50) };
  const judge = (guests: number, patch: Partial<PromoRun> = {}, days = 28) => promoResult({ ...run, to: shift(from, days - 1), ...patch }, [...past, ...stretch(from, times(days, guests))], never);

  it('knows the shop’s usual ups and downs', () => {
    expect(usualSwing(past, 7, EVERY_DAY, from, never)).toBeCloseTo(0.1);
    expect(usualSwing(past.slice(-60), 28, EVERY_DAY, from, never)).toBeNull();
  });
  it('is worth it when extra Guests bring in more than the Discounts', () => {
    // 3 more a day for 28 days, ₱350 each after Commission.
    expect(judge(13)).toMatchObject({ verdict: 'worth_it', extraGuests: 84, brought: 84 * pesos(350), cost: pesos(2800) });
    expect(judge(13).breakEven).toBeCloseTo(2800 / 350 / 28);
  });
  it('is not when the Discounts cost more, or Guests fell', () => {
    expect(judge(13, { discounts: pesos(40000) }).verdict).toBe('not_worth_it');
    expect(judge(6).verdict).toBe('not_worth_it');
  });
  it('is too early on a short run or a small change', () => {
    expect(judge(20, {}, 13)).toMatchObject({ verdict: 'too_early', why: 'it has 13 days of results and needs at least 14.' });
    const flat = promoResult(run, [...past.map((d, i) => ({ ...d, guests: i % 28 < 14 ? 8 : 12 })), ...stretch(from, times(28, 10))], never);
    expect(flat).toMatchObject({ verdict: 'too_early' });
    expect(flat.why).toContain('either way without a promo');
    expect(promoResult(run, stretch(from, times(28, 10)), never).why).toContain('not enough regular days');
  });
  it('estimates the Discounts of days with no Sales of their own', () => {
    const days = [...past, ...stretch(from, times(14, 13), false), ...stretch(shift(from, 14), times(14, 13))];
    const r = promoResult(run, days, never);
    expect(r).toMatchObject({ cost: 2 * run.discounts, costEstimated: true });
    expect(promoRunInsight('Run', run, r, { during: null, normal: null, normal8: null }).points![0]).toContain('for all its days it would be about ₱5,600');
    expect(promoResult(run, [...past, ...stretch(from, times(28, 13), false)], never)).toMatchObject({ verdict: 'too_early', cost: null });
  });
  it('shows the same days a year earlier once there are any', () => {
    expect(judge(13).lastYear).toBeNull();
    const r = promoResult(run, [...stretch(shift(from, -364), times(28, 7)), ...past, ...stretch(from, times(28, 13))], never);
    expect(r.lastYear!.guests).toBe(7);
  });
  it('rounds changes without a minus zero', () => {
    expect([signedPercent(0.124), signedPercent(-0.03), signedPercent(-0.001)]).toEqual(['+12%', '-3%', '0%']);
  });
});

describe('when to run one again', () => {
  it('names the slow weekdays, and says nothing without enough weeks', () => {
    const days = stretch('2027-01-04', Array.from({ length: 56 }, (_, i) => [12, 8, 9, 10, 11, 20, 18][i % 7]!));
    expect(promoTiming(days)!.points![0]).toBe('Slowest days of the week: Tuesday (8.0 a day), Wednesday (9.0 a day), Thursday (10.0 a day). Busiest: Saturday (20.0 a day), Sunday (18.0 a day).');
    expect(promoTiming(days.slice(0, 14))).toBeNull();
  });
});

describe('payrollProgress', () => {
  it('adds up in net pay, and says what the shop’s cash lacks', () => {
    const rows = [
      { status: 'released' as const, net: pesos(2000), paid: pesos(2000) },
      { status: 'approved' as const, net: pesos(3000), paid: pesos(1000) },
      { status: 'approved' as const, net: pesos(2500), paid: 0 },
      { status: 'draft' as const, net: -pesos(100), paid: 0 },
    ];
    const p = payrollProgress(rows, pesos(4000))!;
    expect(p).toEqual({
      net: { count: 4, amount: pesos(7500) },
      full: { count: 1, amount: pesos(2000) },
      part: { count: 1, amount: pesos(1000), of: pesos(3000) },
      unpaid: { count: 2, amount: pesos(2500) },
      drafts: 1,
      needed: pesos(4500),
      short: pesos(500),
    });
    expect(p.full.amount + p.part.amount + p.needed).toBe(p.net.amount);
    expect(payrollProgress(rows, pesos(9000))!.short).toBe(0);
    expect(payrollProgress([], pesos(9000))).toBeNull();
  });
});
