import { describe, expect, it } from 'vitest';
import { pesos } from './money';
import { daysCovered, minimumTopUp, minimumWageInsights, staffingWhatIf, therapistMinimumInsights, type ShopDay } from './minimum-wage';

describe('minimumTopUp', () => {
  it('adds only what Commission falls short of the minimum', () => {
    expect(minimumTopUp({ days: 1, commission: pesos(300) }, pesos(582))).toBe(pesos(282));
    expect(minimumTopUp({ days: 1, commission: 0 }, pesos(582))).toBe(pesos(582));
  });

  it('adds nothing at or above it', () => {
    expect(minimumTopUp({ days: 1, commission: pesos(582) }, pesos(582))).toBe(0);
    expect(minimumTopUp({ days: 1, commission: pesos(900) }, pesos(582))).toBe(0);
  });

  it('is never more for a week as a whole than for its days one by one', () => {
    const byDay = [900, 300].reduce((s, p) => s + minimumTopUp({ days: 1, commission: pesos(p) }, pesos(582)), 0);
    expect(byDay).toBe(pesos(282));
    expect(minimumTopUp({ days: 2, commission: pesos(1200) }, pesos(582))).toBe(0);
  });
});

describe('daysCovered', () => {
  it('is how many therapist-days the Commission could pay at the minimum', () => {
    expect(daysCovered(pesos(2910), pesos(582))).toBe(5);
    expect(daysCovered(pesos(100), 0)).toBe(0);
  });
});

describe('staffingWhatIf', () => {
  const day: ShopDay = { date: '2026-03-02', therapists: 4, services: 6, commission: pesos(1200) };
  it('shares the day’s services in turn, each worth the day’s average', () => {
    // 2, 2, 1, 1 services at ₱200: short of ₱500 by 100, 100, 300, 300.
    expect(staffingWhatIf([day], pesos(500))).toMatchObject({ topUp: pesos(800), therapistDays: 4, longDays: 0 });
  });
  it('needs less with fewer Therapists, and counts the days that get too long', () => {
    expect(staffingWhatIf([day], pesos(500), 2)).toMatchObject({ topUp: 0, therapistDays: 2, longDays: 0 });
    expect(staffingWhatIf([day], pesos(500), 1)).toMatchObject({ topUp: 0, longDays: 1 });
  });
  it('pays the whole minimum on a day with no Guests', () => {
    expect(staffingWhatIf([{ ...day, services: 0, commission: 0 }], pesos(500), 3).topUp).toBe(pesos(1500));
  });
});

describe('minimumWageInsights', () => {
  // Eight weeks: 6 Therapists, 12 services a day at ₱200, quieter on Mondays and Tuesdays.
  const days: ShopDay[] = Array.from({ length: 56 }, (_, i) => {
    const date = new Date(Date.UTC(2026, 2, 2 + i));
    const services = [1, 2].includes(date.getUTCDay()) ? 6 : 12;
    return { date: date.toISOString().slice(0, 10), therapists: 6, services, commission: pesos(200 * services) };
  });
  const commission = days.reduce((s, d) => s + d.commission, 0);
  const base = { wage: pesos(600), commission, therapistDays: 336, weeklyDays: 0, pending: 0, days, months: [], topUp: 336 * pesos(600) - commission };
  const text = (x: ReturnType<typeof minimumWageInsights>) => JSON.stringify(x);

  it('says no when it would turn a profit into a loss, and offers the roster that would have worked', () => {
    const out = minimumWageInsights({ ...base, profit: pesos(30000) });
    expect(out.map((i) => i.title)).toEqual(['In short', 'What the numbers say', 'What if fewer therapists worked each day?', 'What to do next', 'Check these before deciding']);
    expect(out[0]!.lead).toContain('Not with the staffing in these dates');
    expect(text(out)).toContain('The slowest days of the week are Monday and Tuesday');
    // 4 a day: 3 services each on good days, and on slow days 2, 2, 1, 1 → ₱1,200 short on 16 days.
    expect(out[2]!.table!.rows.find((r) => r[0] === 'At most 4')).toEqual(['At most 4', '₱19,200', 'a profit of ₱10,800', '0 of 56', '33% fewer']);
    expect(text(out)).toContain('Try at most 4 therapists a day for four weeks, starting with Monday and Tuesday');
  });

  it('says it could be paid when the profit covers it, without telling the owner to cut staff', () => {
    const out = minimumWageInsights({ ...base, profit: pesos(500000) });
    expect(out[0]!.lead).toContain('The shop could have paid it');
    expect(text(out)).not.toContain('fewer therapists');
    expect(text(out)).not.toContain('Don’t promise');
  });

  it('is clear when the shop was losing money already, or nothing was short', () => {
    expect(minimumWageInsights({ ...base, profit: pesos(-1000) })[0]!.lead).toContain('already lost ₱1,000');
    expect(minimumWageInsights({ ...base, topUp: 0, profit: 0 })[0]!.lead).toContain('would have cost nothing extra');
    expect(minimumWageInsights({ ...base, therapistDays: 0, profit: 0 })).toEqual([]);
  });

  it('speaks of one Therapist without blaming them', () => {
    const [i] = therapistMinimumInsights({ name: 'S1', wage: pesos(600), commission: pesos(3500), topUp: pesos(2500), days: 10, weeklyDays: 5 });
    expect(i!.lead).toBe('S1 earned ₱350 a day on average over 10 days. Guaranteeing ₱600 would have added at least ₱2,500.');
  });
});
