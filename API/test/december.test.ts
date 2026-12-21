import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { businessDayOf, lastCompletedPayWeek, payWeekMiddle, payWeekOf } from '@spa/domain';
import { loggedIn, PERSON, type Client } from './helpers';

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

type Bonus = { id: string; staffId: string; kind: string; basis: number; amount: number; deduction: number; periodStart: string | null; periodEnd: string | null; paidAt: string | null };
type Suggestion = { period: { start: string; end: string }; commission: number; profitBefore: number; thirteenthMonth: number; profit: number; bp: number | null; scenarios: { bp: number }[]; lines: { staffId: string; commission: number; deferred: number }[] };

const finished = () => lastCompletedPayWeek(businessDayOf(new Date()), 'therapist');
const year = () => Number(finished().start.slice(0, 4));

/** Mark paid waits for a period reaching December; tests run any day of the year. Only moves the end later, so a period already in December keeps its own end. */
async function asIfDecember(staffId: string) {
  await env.DB.prepare(`UPDATE bonuses SET period_end = max(period_end, ?) WHERE staff_id = ? AND kind = 'year_end_bonus' AND paid_at IS NULL`).bind(`${year()}-12-13`, staffId).run();
}

let n = 0;
async function person(admin: Client, fields: Record<string, unknown>) {
  const name = `Y${++n}`;
  const res = await admin.post('/settings/staff', { ...PERSON, firstName: name, lastName: 'Test', displayName: name, ...fields });
  expect(res.status).toBe(201);
  return (await json<{ id: string }>(res)).id;
}
const therapist = (admin: Client, fields: Record<string, unknown> = {}) => person(admin, { kind: 'therapist', therapistClass: 'regular', ...fields });

const pastWeek = (staffId: string, weekStart: string, gross: number) =>
  env.DB.prepare(`INSERT INTO past_therapist_weeks (id, week_start, staff_id, gross, days_worked, net, created_at) VALUES (?, ?, ?, ?, 5, ?, ?)`)
    .bind(crypto.randomUUID(), weekStart, staffId, gross, gross, new Date().toISOString())
    .run();

async function sale(staffId: string, day: string, commission: number) {
  const now = new Date().toISOString();
  const booking = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO bookings (id, business_day, kind, status, service_id, duration_min, created_at) VALUES (?, ?, 'walk_in', 'done', 'swedish-60', 60, ?)`).bind(booking, day, now),
    env.DB.prepare(
      `INSERT INTO sales (id, booking_id, business_day, status, service_id, therapist_id, regular_price, discount_type, service_amount, amount_due, commission_bp, commission_amount, created_at) VALUES (?, ?, ?, 'paid', 'swedish-60', ?, 50000, 'none', 50000, 50000, 3000, ?, ?)`,
    ).bind(crypto.randomUUID(), booking, day, staffId, commission, now),
  ]);
}

const pastPayslip = (staffId: string, weekStart: string, basic: number, late: number, caBalance: number | null) =>
  env.DB.prepare(
    `INSERT INTO past_payslips (id, staff_id, week_start, week_end, daily_rate, days_worked, basic, overtime_hours, overtime_pay, premium_pay, late_undertime, sss, hdmf, phic, ca_repayment, gross, net, ca_balance, days_json, created_at) VALUES (?, ?, ?, ?, 65000, 6, ?, 0, 0, 0, ?, 0, 0, 0, 0, ?, ?, ?, '[]', ?)`,
  )
    .bind(crypto.randomUUID(), staffId, weekStart, weekStart, basic, late, basic, basic, caBalance, new Date().toISOString())
    .run();

const bonusOf = async (c: Client, staffId: string, kind = 'year_end_bonus') =>
  (await json<{ bonuses: Bonus[] }>(await c.get(`/bonuses?year=${year()}`))).bonuses.find((b) => b.staffId === staffId && b.kind === kind)!;
const owed = async (c: Client, id: string) => (await json<{ people: { staffId: string; balance: number }[] }>(await c.get('/deferred-deductions'))).people.find((p) => p.staffId === id)!.balance;
const opening = (c: Client, staffId: string, amount: number) => c.send('PUT', '/deferred-deductions/opening', { staffId, amount });
const suggestion = async (c: Client, share?: number) => json<Suggestion>(await c.get(`/bonuses/year-end/suggestion?year=${year()}${share === undefined ? '' : `&share=${share}`}`));

let admin: Client;

beforeEach(async () => {
  admin = await loggedIn('super_admin');
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM deduction_ledger`),
    env.DB.prepare(`DELETE FROM past_therapist_weeks`),
    env.DB.prepare(`DELETE FROM past_payslips`),
    env.DB.prepare(`DELETE FROM opening_basic_pay`),
    env.DB.prepare(`DELETE FROM ca_ledger`),
    env.DB.prepare(`DELETE FROM bonuses`),
    env.DB.prepare(`DELETE FROM sales`),
    env.DB.prepare(`DELETE FROM bookings`),
  ]);
});

describe('Year-end Bonus', () => {
  it('adds the weekly sheet to live Sales, through the last finished Pay Week only', async () => {
    const t = await therapist(admin);
    const w = finished();
    await pastWeek(t, w.start, 1_000_000);
    await sale(t, w.end, 200_000);
    await sale(t, businessDayOf(new Date()), 500_000); // this Pay Week has not finished

    expect((await admin.post('/bonuses/year-end', { year: year(), bp: 1000 })).status).toBe(200);
    expect(await bonusOf(admin, t)).toMatchObject({ basis: 1_200_000, amount: 120_000, deduction: 0, periodEnd: w.end });
  });

  it('leaves out On-call Therapists', async () => {
    const t = await therapist(admin, { isOnCall: true });
    await pastWeek(t, finished().start, 1_000_000);
    await admin.post('/bonuses/year-end', { year: year(), bp: 1000 });
    expect(await bonusOf(admin, t)).toBeUndefined();
  });

  it('starts the day after last year’s cut-off', async () => {
    const t = await therapist(admin);
    const w = finished();
    const cutOff = new Date(`${w.start}T00:00:00Z`);
    cutOff.setUTCDate(cutOff.getUTCDate() - 1);
    const end = cutOff.toISOString().slice(0, 10);
    await env.DB.prepare(`INSERT INTO bonuses (id, year, staff_id, kind, basis, amount, period_start, period_end, created_at) VALUES (?, ?, ?, 'year_end_bonus', 100, 10, '2000-01-03', ?, ?)`)
      .bind(crypto.randomUUID(), year() - 1, t, end, new Date().toISOString())
      .run();
    await pastWeek(t, w.start, 300_000);
    await sale(t, end, 900_000); // belongs to last year
    await admin.post('/bonuses/year-end', { year: year(), bp: 1000 });
    expect(await bonusOf(admin, t)).toMatchObject({ basis: 300_000, periodStart: w.start });
  });

  it('takes Deferred Deductions off when paid, not when computed', async () => {
    const t = await therapist(admin);
    await pastWeek(t, finished().start, 10_000_000);
    await opening(admin, t, 40_900);

    await admin.post('/bonuses/year-end', { year: year(), bp: 1000 });
    expect(await bonusOf(admin, t)).toMatchObject({ amount: 1_000_000, deduction: 40_900 });
    expect(await owed(admin, t)).toBe(40_900);

    await asIfDecember(t);

    expect((await admin.post(`/bonuses/${(await bonusOf(admin, t)).id}/paid`)).status).toBe(200);
    expect(await owed(admin, t)).toBe(0);
  });

  it('keeps what a small bonus can’t cover owing', async () => {
    const t = await therapist(admin);
    await pastWeek(t, finished().start, 100_000);
    await opening(admin, t, 40_900);
    await admin.post('/bonuses/year-end', { year: year(), bp: 1000 });
    expect(await bonusOf(admin, t)).toMatchObject({ amount: 10_000, deduction: 10_000 });
    await asIfDecember(t);
    await admin.post(`/bonuses/${(await bonusOf(admin, t)).id}/paid`);
    expect(await owed(admin, t)).toBe(30_900);
  });

  it('refuses to mark paid while the period ends before December', async () => {
    const t = await therapist(admin);
    await pastWeek(t, finished().start, 10_000_000);
    await admin.post('/bonuses/year-end', { year: year(), bp: 1000 });
    await env.DB.prepare(`UPDATE bonuses SET period_end = ? WHERE staff_id = ?`).bind(`${year()}-11-15`, t).run();
    const res = await admin.post(`/bonuses/${(await bonusOf(admin, t)).id}/paid`);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('too_early');
    expect((await bonusOf(admin, t)).paidAt).toBeNull();
  });

  it('refuses to pay on old figures once the balance moved', async () => {
    const t = await therapist(admin);
    await pastWeek(t, finished().start, 10_000_000);
    await opening(admin, t, 40_900);
    await admin.post('/bonuses/year-end', { year: year(), bp: 1000 });
    await opening(admin, t, 20_000);
    await asIfDecember(t);
    const res = await admin.post(`/bonuses/${(await bonusOf(admin, t)).id}/paid`);
    expect(res.status).toBe(409);
    expect(await owed(admin, t)).toBe(20_000);
  });
});

describe('Bonus suggestion', () => {
  it('works from profit after 13th Month Pay and lists who gets what', async () => {
    const t = await therapist(admin);
    const r = await person(admin, { kind: 'receptionist', dailyRate: 65_000 });
    await sale(t, finished().end, 15_000); // ₱500 sale, ₱150 Commission
    await opening(admin, t, 5_000);
    await admin.send('PUT', '/bonuses/opening-basic', { year: year(), staffId: r, amount: 12_000 });

    const s = await suggestion(admin);
    expect(s.period.end).toBe(finished().end);
    expect(s.commission).toBe(15_000);
    expect(s.thirteenthMonth).toBe(1_000);
    expect(s.profit).toBe(s.profitBefore - 1_000);
    expect(s.lines).toEqual([{ staffId: t, displayName: expect.any(String), commission: 15_000, deferred: 5_000 }]);
    expect(s.scenarios.map((x) => x.bp)).toEqual(expect.arrayContaining([500, 600, 700]));
  });

  it('does not count bonuses already paid against the profit', async () => {
    const t = await therapist(admin);
    await sale(t, finished().end, 15_000);
    const before = (await suggestion(admin)).profitBefore;
    await admin.post('/bonuses/year-end', { year: year(), bp: 5000 });
    await asIfDecember(t);
    await admin.post(`/bonuses/${(await bonusOf(admin, t)).id}/paid`);
    expect((await suggestion(admin)).profitBefore).toBe(before);
  });

  it('is for the Super Admin', async () => {
    const desk = await loggedIn('receptionist');
    expect((await desk.get(`/bonuses/year-end/suggestion?year=${year()}`)).status).toBe(403);
  });
});

describe('13th Month Pay opening', () => {
  it('adds the opening figure to basic pay, and suggests it from Past Payslips', async () => {
    const r = await person(admin, { kind: 'receptionist', dailyRate: 65_000 });
    await pastPayslip(r, `${year()}-01-04`, 390_000, 10_000, null);
    await pastPayslip(r, `${year()}-01-11`, 390_000, 0, 500_000);

    const people = async () => (await json<{ people: { staffId: string; amount: number | null; suggested: number }[] }>(await admin.get(`/bonuses/opening-basic?year=${year()}`))).people;
    expect((await people()).find((p) => p.staffId === r)).toMatchObject({ amount: null, suggested: 770_000 });

    expect((await admin.send('PUT', '/bonuses/opening-basic', { year: year(), staffId: r, amount: 1_200_000 })).status).toBe(200);
    expect((await admin.send('PUT', '/bonuses/opening-basic', { year: year(), staffId: r, amount: 2_400_000 })).status).toBe(200);
    expect((await people()).find((p) => p.staffId === r)?.amount).toBe(2_400_000);

    expect((await admin.post('/bonuses/thirteenth-month', { year: year() })).status).toBe(200);
    expect(await bonusOf(admin, r, 'thirteenth_month')).toMatchObject({ basis: 2_400_000, amount: 200_000 });
  });

  it('is for the Super Admin, and only for a Receptionist', async () => {
    const desk = await loggedIn('receptionist');
    const r = await person(admin, { kind: 'receptionist', dailyRate: 65_000 });
    const t = await therapist(admin);
    expect((await desk.send('PUT', '/bonuses/opening-basic', { year: year(), staffId: r, amount: 100 })).status).toBe(403);
    expect((await admin.send('PUT', '/bonuses/opening-basic', { year: year(), staffId: t, amount: 100 })).status).toBe(404);
  });

  it('suggests her opening Cash Advance from the last Past Payslip', async () => {
    const r = await person(admin, { kind: 'receptionist', dailyRate: 65_000 });
    await pastPayslip(r, `${year()}-01-04`, 390_000, 0, 600_000);
    await pastPayslip(r, `${year()}-01-11`, 390_000, 0, 500_000);
    const { balances } = await json<{ balances: { staffId: string; suggestedOpening?: number | null }[] }>(await admin.get('/cash-advances/balances'));
    expect(balances.find((b) => b.staffId === r)?.suggestedOpening).toBe(500_000);
  });
});

type Month = { month: string; amount: number };
type Breakdown = {
  yearEnd: { people: { id: string; staffId: string; months: Month[]; stale: boolean; total: number; bonus: number; deferredWeeks: number[]; deferredWeekStarts: { number: number; weekStart: string }[]; deduction: number; takesHome: number; paidAt: string | null }[] };
  thirteenthMonth: { people: { id: string; staffId: string; months: Month[]; adjustment: number; total: number; amount: number; caBalance: number; deduction: number; takesHome: number }[] };
};
const breakdown = async (c: Client) => json<Breakdown>(await c.get(`/bonuses/breakdown?year=${year()}`));
const caBalanceOf = async (c: Client, id: string) => (await json<{ balances: { staffId: string; balance: number }[] }>(await c.get('/cash-advances/balances'))).balances.find((b) => b.staffId === id)!.balance;

describe('December pay breakdown', () => {
  it('splits a Therapist’s commission by month, adding up to the bonus basis', async () => {
    const t = await therapist(admin);
    const w = finished();
    await pastWeek(t, w.start, 1_000_000);
    await sale(t, w.end, 200_000);
    await opening(admin, t, 40_900);
    await admin.post('/bonuses/year-end', { year: year(), bp: 1000 });

    const me = (await breakdown(admin)).yearEnd.people.find((p) => p.staffId === t)!;
    const expected = new Map<string, number>();
    expected.set(payWeekMiddle(w.start).slice(0, 7), 1_000_000);
    expected.set(w.end.slice(0, 7), (expected.get(w.end.slice(0, 7)) ?? 0) + 200_000);
    expect(me.months).toEqual([...expected].map(([month, amount]) => ({ month, amount })).sort((a, b) => a.month.localeCompare(b.month)));
    expect(me).toMatchObject({ total: 1_200_000, bonus: 120_000, deduction: 40_900, takesHome: 79_100, stale: false });
    expect(me.deferredWeeks).toEqual([]); // an opening balance has no Pay Week

    await sale(t, w.end, 1_000); // after computing: the figures no longer match
    expect((await breakdown(admin)).yearEnd.people.find((p) => p.staffId === t)!.stale).toBe(true);
  });

  it('spreads the Receptionist’s opening basic pay by month, with the rest as an adjustment', async () => {
    const r = await person(admin, { kind: 'receptionist', dailyRate: 65_000 });
    await pastPayslip(r, `${year()}-01-04`, 390_000, 10_000, null);
    await pastPayslip(r, `${year()}-01-11`, 390_000, 0, null);
    await admin.send('PUT', '/bonuses/opening-basic', { year: year(), staffId: r, amount: 2_400_000 });
    await admin.post('/bonuses/thirteenth-month', { year: year() });

    const me = (await breakdown(admin)).thirteenthMonth.people.find((p) => p.staffId === r)!;
    expect(me.months.reduce((t, m) => t + m.amount, 0)).toBe(770_000);
    expect(me).toMatchObject({ adjustment: 1_630_000, total: 2_400_000, amount: 200_000, caBalance: 0, deduction: 0, takesHome: 200_000 });
  });

  it('takes a Cash Advance off the 13th Month Pay and repays it when marked paid', async () => {
    const desk = await loggedIn('receptionist');
    const r = await person(admin, { kind: 'receptionist', dailyRate: 65_000 });
    await admin.send('PUT', '/bonuses/opening-basic', { year: year(), staffId: r, amount: 2_400_000 });
    await admin.send('PUT', '/cash-advances/opening', { staffId: r, amount: 500_000 });
    await admin.post('/bonuses/thirteenth-month', { year: year() });
    let id = (await bonusOf(admin, r, 'thirteenth_month')).id;
    const deduct = (c: Client, amount: number) => c.send('PUT', `/bonuses/${id}/deduction`, { amount });

    expect((await deduct(desk, 100_000)).status).toBe(403);
    expect((await deduct(admin, 600_000)).status).toBe(400); // more than she owes
    expect((await deduct(admin, 250_000)).status).toBe(400); // more than the 13th Month Pay
    expect((await deduct(admin, 150_000)).status).toBe(200);

    await admin.post('/bonuses/thirteenth-month', { year: year() }); // recomputing keeps it
    id = (await bonusOf(admin, r, 'thirteenth_month')).id;
    expect((await breakdown(admin)).thirteenthMonth.people.find((p) => p.staffId === r)).toMatchObject({ caBalance: 500_000, deduction: 150_000, takesHome: 50_000 });
    expect(await caBalanceOf(admin, r)).toBe(500_000); // nothing repaid until it is paid

    expect((await admin.post(`/bonuses/${id}/paid`)).status).toBe(200);
    expect(await caBalanceOf(admin, r)).toBe(350_000);
    expect((await deduct(admin, 0)).status).toBe(409);
  });

  it('refuses to pay when the Cash Advance balance dropped below the deduction', async () => {
    const r = await person(admin, { kind: 'receptionist', dailyRate: 65_000 });
    await admin.send('PUT', '/bonuses/opening-basic', { year: year(), staffId: r, amount: 2_400_000 });
    await admin.send('PUT', '/cash-advances/opening', { staffId: r, amount: 500_000 });
    await admin.post('/bonuses/thirteenth-month', { year: year() });
    const id = (await bonusOf(admin, r, 'thirteenth_month')).id;
    await admin.send('PUT', `/bonuses/${id}/deduction`, { amount: 150_000 });
    await admin.send('PUT', '/cash-advances/opening', { staffId: r, amount: 100_000 });
    expect((await admin.post(`/bonuses/${id}/paid`)).status).toBe(409);
    expect(await caBalanceOf(admin, r)).toBe(100_000);
  });
});

describe('Paid December pay, read again later', () => {
  it('reprints a paid Year-end Bonus with the weeks it took, and only those', async () => {
    const [w1, w2] = [payWeekOf(`${year()}-03-04`, 'therapist').start, payWeekOf(`${year()}-03-11`, 'therapist').start];
    const small = await therapist(admin);
    const big = await therapist(admin);
    await pastWeek(small, finished().start, 150_000); // a ₱150 bonus at 10%: only part of the first week
    await pastWeek(big, finished().start, 10_000_000);
    for (const t of [small, big]) await admin.send('PUT', '/deferred-deductions/opening', { staffId: t, amount: 40_900, weeks: [{ weekStart: w1, amount: 20_000 }, { weekStart: w2, amount: 20_900 }] });
    await admin.post('/bonuses/year-end', { year: year(), bp: 1000 });
    for (const t of [small, big]) {
      await asIfDecember(t);
      expect((await admin.post(`/bonuses/${(await bonusOf(admin, t)).id}/paid`)).status).toBe(200);
    }
    const people = (await breakdown(admin)).yearEnd.people;
    const of = (t: string) => people.find((p) => p.staffId === t)!;
    expect(of(big)).toMatchObject({ deduction: 40_900, deferredWeeks: [] });
    expect(of(big).deferredWeekStarts.map((w) => w.weekStart)).toEqual([w1, w2]);
    expect(of(small)).toMatchObject({ deduction: 15_000 });
    expect(of(small).deferredWeekStarts.map((w) => w.weekStart)).toEqual([w1]);
  });

  it('shows the Receptionist her paid 13th Month Pay on My Pay, not one still to be paid', async () => {
    const desk = await loggedIn('receptionist');
    const r = await person(admin, { kind: 'receptionist', dailyRate: 65_000, userId: desk.id });
    await admin.send('PUT', '/bonuses/opening-basic', { year: year(), staffId: r, amount: 2_400_000 });
    await admin.post('/bonuses/thirteenth-month', { year: year() });
    type Mine = { bonuses: { year: number; yearEnd: unknown[]; thirteenthMonth: { amount: number; takesHome: number; months: Month[]; paidAt: string }[] }[] };
    const mine = async () => (await json<Mine>(await desk.get('/me/pay'))).bonuses;
    expect(await mine()).toEqual([]);
    await admin.post(`/bonuses/${(await bonusOf(admin, r, 'thirteenth_month')).id}/paid`);
    const [paid] = await mine();
    expect(paid).toMatchObject({ year: year(), yearEnd: [], thirteenthMonth: [{ amount: 200_000, takesHome: 200_000 }] });
    expect(paid!.thirteenthMonth[0]!.paidAt).toBeTruthy();
  });

  it('lists paid December pay in Reports → Bonuses, for the Super Admin only', async () => {
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin);
    const r = await person(admin, { kind: 'receptionist', dailyRate: 65_000 });
    await pastWeek(t, finished().start, 10_000_000);
    await admin.send('PUT', '/bonuses/opening-basic', { year: year(), staffId: r, amount: 2_400_000 });
    await admin.post('/bonuses/year-end', { year: year(), bp: 700 });
    await admin.post('/bonuses/thirteenth-month', { year: year() });
    const range = `from=${year()}-01-01&to=${year()}-12-31`;
    type Rep = { report: { title: string; rows: Record<string, unknown>[] } };
    const report = async (extra = '') => (await json<Rep>(await admin.get(`/reports/bonuses?${range}${extra}`))).report;

    expect((await report()).rows).toEqual([]); // nothing paid yet
    expect((await json<{ years: number[] }>(await admin.get('/bonuses/years'))).years).not.toContain(year());
    await asIfDecember(t);
    await admin.post(`/bonuses/${(await bonusOf(admin, t)).id}/paid`);
    await admin.post(`/bonuses/${(await bonusOf(admin, r, 'thirteenth_month')).id}/paid`);

    const { title, rows } = await report();
    expect(title).toBe(`Bonuses ${year()}`);
    const people = rows.filter((x) => x.rowKind !== 'subtotal');
    expect(people.map((x) => x.kind)).toEqual(['Year-end Bonus', '13th Month Pay']);
    expect(people[0]).toMatchObject({ id: (await bonusOf(admin, t)).id, pct: '7%', amount: 700_000, takesHome: 700_000 });
    expect(people[1]).toMatchObject({ amount: 200_000, takesHome: 200_000 });
    expect((await report(`&staff=${r}`)).rows.map((x) => x.kind)).toEqual(['13th Month Pay']);
    expect((await json<{ years: number[] }>(await admin.get('/bonuses/years'))).years).toContain(year());
    expect((await desk.get(`/reports/bonuses?${range}`)).status).toBe(403);
    expect((await desk.get('/bonuses/years')).status).toBe(403);
  });

  it('keeps each paid bonus year on Deferred Deductions, and moves on to the next', async () => {
    const [w1, w2] = [payWeekOf(`${year()}-03-04`, 'therapist').start, payWeekOf(`${year()}-03-11`, 'therapist').start];
    const t = await therapist(admin);
    await pastWeek(t, finished().start, 150_000); // a ₱150 bonus: ₱259 stays owed
    await admin.send('PUT', '/deferred-deductions/opening', { staffId: t, amount: 40_900, weeks: [{ weekStart: w1, amount: 20_000 }, { weekStart: w2, amount: 20_900 }] });
    await admin.post('/bonuses/year-end', { year: year(), bp: 1000 });
    type Now = { openYear: number; pastYears: number[]; firstYear: number };
    const before = await json<Now>(await admin.get('/deferred-deductions'));
    expect(before.pastYears).not.toContain(year());
    expect((await admin.get(`/deferred-deductions/years/${year()}`)).status).toBe(404);

    await asIfDecember(t);
    const paid = await bonusOf(admin, t);
    await admin.post(`/bonuses/${paid.id}/paid`);
    const after = await json<Now>(await admin.get('/deferred-deductions'));
    expect(after.pastYears).toContain(year());
    expect(after.openYear).toBeGreaterThan(year());

    type Past = { period: { start: string; end: string }; people: { staffId: string; owedAtBonus: number; byBonus: number; leftAfter: number; weeksTaken: { weekStart: string }[] }[] };
    const past = await json<Past>(await admin.get(`/deferred-deductions/years/${year()}`));
    expect(past.period.end).toBe(paid.periodEnd);
    expect(past.people.find((p) => p.staffId === t)).toMatchObject({ owedAtBonus: 40_900, byBonus: 15_000, leftAfter: 25_900, weeksTaken: [{ weekStart: w1 }] });
    const desk = await loggedIn('receptionist');
    expect((await desk.get(`/deferred-deductions/years/${year()}`)).status).toBe(403);
  });
});
