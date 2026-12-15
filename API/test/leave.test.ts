import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { manilaInstant } from '@spa/domain';
import { leaveNotices, loggedIn, PERSON, type Client } from './helpers';

// Service Incentive Leave: 5 paid days a year from 2027. The clock is set to 2027, since paid leave has no earlier dates.

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

const RATE = 60_000;
/** Moves the clock; logins are kept, though their sessions would have ended by then. */
async function at(day: string) {
  vi.setSystemTime(manilaInstant(day, '15:00'));
  await env.DB.prepare(`UPDATE sessions SET expires_at = '2099-01-01T00:00:00.000Z'`).run();
}

let n = 0;
async function newStaff(admin: Client, fields: Record<string, unknown>): Promise<string> {
  const name = `Lv${++n}`;
  const res = await admin.post('/settings/staff', { ...PERSON, firstName: name, lastName: 'Sample', displayName: name, ...fields });
  expect(res.status).toBe(201);
  return (await json<{ id: string }>(res)).id;
}

async function punched(staffId: string, day: string) {
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO business_days (date, opened_at, closed_at) VALUES (?, ?, ?)`).bind(day, now, now),
    env.DB.prepare(`INSERT INTO dtr (id, staff_id, business_day, clock_in, clock_out, source, created_at) VALUES (?, ?, ?, ?, ?, 'manual', ?)`).bind(
      crypto.randomUUID(),
      staffId,
      day,
      manilaInstant(day, '14:00').toISOString(),
      manilaInstant(day, '23:00').toISOString(),
      now,
    ),
  ]);
}

type Year = { year: number; approved: number; pending: number; left: number; paidOut: number; due: null | { reason: string; until: string; earned: number; unused: number; amount: number } };
type Request = { id: string; day: string; kind: string; status: string; payWeekStart: string | null; paid: boolean; decisionNote: string | null };
type Mine = { canFile: boolean; years: Year[]; requests: Request[] };
type All = { people: { staffId: string; years: Year[] }[]; payouts: { id: string; weekStart: string; amount: number; unused: number; paid: boolean }[] };
type Payroll = { id: string; staffId: string; status: string; gross: number; basic: number; net: number; lines: { earnings: Record<string, number>; daysPresent: number }; adjustments: { id: string; label: string; amount: number }[] };

const myLeave = async (c: Client) => json<Mine>(await c.get('/me/leave'));
const allLeave = async (c: Client) => json<All>(await c.get('/leave'));
const dueOf = async (c: Client, staffId: string, year = 2027) => (await allLeave(c)).people.find((p) => p.staffId === staffId)?.years.find((y) => y.year === year)?.due ?? null;
const slip = async (c: Client, week: string, staffId: string) => (await json<{ payrolls: Payroll[] }>(await c.get(`/payroll/weeks/${week}`))).payrolls.find((p) => p.staffId === staffId);
const generate = (c: Client, week: string, kind = 'receptionist') => c.post(`/payroll/weeks/${week}/generate`, { kind });

/** A Receptionist hired in December 2026 with her own login. */
async function shop() {
  const admin = await loggedIn('super_admin');
  const desk = await loggedIn('receptionist');
  const r = await newStaff(admin, { kind: 'receptionist', dailyRate: RATE, hireDate: '2026-12-14' });
  expect((await admin.send('PATCH', `/settings/staff/${r}`, { userId: desk.id })).status).toBe(200);
  const file = async (day: string, kind = 'paid') => {
    const res = await desk.post('/me/leave', { day, kind, reason: 'Family matter' });
    return { status: res.status, ...(await json<{ id: string; error?: string }>(res)) };
  };
  const approved = async (day: string, kind = 'paid') => {
    const f = await file(day, kind);
    expect(f.status).toBe(201);
    expect((await admin.post(`/leave/${f.id}/approve`)).status).toBe(200);
    return f.id;
  };
  return { admin, desk, r, file, approved };
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  await at('2027-02-09'); // a Tuesday
  await env.DB.batch([
    env.DB.prepare(`UPDATE pay_rules SET value_json = '0' WHERE key = 'take_home_floor'`),
    env.DB.prepare(`UPDATE pay_rules SET value_json = '"2020-01-05"' WHERE key = 'go_live_date'`),
    env.DB.prepare(`DELETE FROM holidays WHERE date >= '2027-01-01'`),
    env.DB.prepare(`DELETE FROM leave_payouts`),
    env.DB.prepare(`DELETE FROM leave_requests`),
    env.DB.prepare(`DELETE FROM unpaid_days`),
    env.DB.prepare(`DELETE FROM payroll_releases`),
    env.DB.prepare(`DELETE FROM payroll_adjustments`),
    env.DB.prepare(`DELETE FROM ca_ledger`),
    env.DB.prepare(`DELETE FROM deduction_ledger`),
    env.DB.prepare(`DELETE FROM payrolls`),
    env.DB.prepare(`DELETE FROM bonuses`),
    env.DB.prepare(`DELETE FROM dtr`),
    env.DB.prepare(`DELETE FROM business_days`),
    env.DB.prepare(`UPDATE staff SET active = 0`),
  ]);
  leaveNotices.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Filing leave', () => {
  it('lets the Receptionist file 5 paid days a year, then only unpaid leave', async () => {
    const { desk, file } = await shop();
    expect((await myLeave(desk)).years.find((y) => y.year === 2027)).toMatchObject({ left: 5, approved: 0 });
    for (const day of ['2027-02-15', '2027-02-16', '2027-02-17', '2027-02-18', '2027-02-19']) expect((await file(day)).status).toBe(201);
    expect(await file('2027-02-22')).toMatchObject({ status: 409, error: 'none_left' });
    expect((await file('2027-02-22', 'unpaid')).status).toBe(201);
    // Next year has its own 5.
    expect((await file('2028-01-10')).status).toBe(201);
    const mine = await myLeave(desk);
    expect(mine.years.map((y) => [y.year, y.pending, y.left])).toEqual([
      [2027, 5, 0],
      [2028, 1, 4],
    ]);
    // Withdrawing one gives the day back.
    expect((await desk.post(`/me/leave/${mine.requests.find((x) => x.day === '2027-02-19')!.id}/withdraw`)).status).toBe(200);
    expect((await file('2027-02-23')).status).toBe(201);
  });

  it('has no paid leave before 2027, only unpaid', async () => {
    await at('2026-12-15');
    const { desk, admin, r, file, approved } = await shop();
    expect((await myLeave(desk)).years.map((y) => y.year)).toEqual([2027]);
    expect(await file('2026-12-18')).toMatchObject({ status: 409, error: 'invalid_day' });
    await approved('2026-12-18', 'unpaid');
    expect((await file('2027-01-05')).status).toBe(201);
    // Leaving in 2026 pays nothing out.
    expect((await admin.post(`/settings/staff/${r}/leave`, { reason: 'resigned', lastDay: '2026-12-15' })).status).toBe(200);
    expect(await dueOf(admin, r)).toBeNull();
  });

  it('refuses days that need no leave or can’t be leave', async () => {
    const { r, file } = await shop();
    await env.DB.prepare(`INSERT INTO holidays (date, name, type, raises_commission) VALUES ('2027-03-25', 'Test Holiday', 'regular', 1)`).run();
    await punched(r, '2027-02-08');
    expect(await file('2027-02-14')).toMatchObject({ status: 409, error: 'invalid_day' }); // Sunday, the Rest Day
    expect(await file('2027-02-08')).toMatchObject({ status: 409, error: 'invalid_day' }); // worked
    expect(await file('2027-03-25')).toMatchObject({ status: 409, error: 'invalid_day' }); // Regular Holiday
    expect((await file('2027-01-20')).status).toBe(400); // too long ago
    expect((await file('2027-02-06')).status).toBe(201); // missed last Saturday
    expect(await file('2027-02-06', 'unpaid')).toMatchObject({ status: 409, error: 'already_filed' });
  });

  it('tells the Super Admin, who alone decides; the Receptionist sees the answer', async () => {
    const { admin, desk, file } = await shop();
    const a = await file('2027-02-22');
    expect(leaveNotices).toEqual([expect.objectContaining({ day: '2027-02-22', kind: 'paid' })]);
    const { items } = await json<{ items: { key: string; detail: string; link: string }[] }>(await admin.get('/attention'));
    expect(items.find((i) => i.key === 'leave-requests')).toMatchObject({ link: '/leave', detail: expect.stringMatching(/paid leave on Feb 22/) });

    expect((await desk.get('/leave')).status).toBe(403);
    expect((await desk.post(`/leave/${a.id}/approve`)).status).toBe(403);
    expect((await admin.post(`/leave/${a.id}/decline`, {})).status).toBe(400);
    expect((await admin.post(`/leave/${a.id}/decline`, { reason: 'No one to cover that day' })).status).toBe(200);
    expect((await admin.post(`/leave/${a.id}/approve`)).status).toBe(409);
    expect((await myLeave(desk)).requests[0]).toMatchObject({ status: 'declined', decisionNote: 'No one to cover that day' });
    expect((await myLeave(desk)).years[0]!.left).toBe(5);
    // Another Receptionist login can't touch it.
    const other = await loggedIn('receptionist');
    expect((await other.post(`/me/leave/${a.id}/withdraw`)).status).toBe(404);
  });
});

describe('Paid leave on Payroll', () => {
  it('pays approved leave on its own week, as basic pay, and updates a draft already made', async () => {
    const { admin, desk, r, file, approved } = await shop();
    await punched(r, '2027-02-01');
    await approved('2027-02-02');
    expect((await generate(admin, '2027-01-31')).status).toBe(200);
    let p = (await slip(admin, '2027-01-31', r))!;
    expect(p).toMatchObject({ gross: RATE * 2, basic: RATE * 2 });
    expect(p.lines).toMatchObject({ daysPresent: 1, earnings: { basic: RATE, paidLeave: RATE } });

    // Approved after the draft: the draft follows. Unpaid leave adds nothing.
    await approved('2027-02-03');
    await approved('2027-02-04', 'unpaid');
    p = (await slip(admin, '2027-01-31', r))!;
    expect(p.lines.earnings.paidLeave).toBe(RATE * 2);

    // Cancelled while still a draft: it comes off and the day can be used again.
    const { requests } = await myLeave(desk);
    expect((await admin.post(`/leave/${requests.find((x) => x.day === '2027-02-03')!.id}/cancel`, { reason: 'Came to work after all' })).status).toBe(200);
    expect((await slip(admin, '2027-01-31', r))!.lines.earnings.paidLeave).toBe(RATE);
    expect((await admin.send('PUT', `/payrolls/${p.id}/unpaid-days/2027-02-02`, { reason: 'testing' })).status).toBe(409);

    // Once approved, it is fixed; leave filed late for that week goes on the next one.
    expect((await admin.post(`/payrolls/${p.id}/approve`)).status).toBe(200);
    const paid = (await myLeave(desk)).requests.find((x) => x.day === '2027-02-02')!;
    expect(paid.paid).toBe(true);
    expect(await json(await admin.post(`/leave/${paid.id}/cancel`, { reason: 'too late' }))).toMatchObject({ error: 'payroll_fixed' });
    const late = await file('2027-02-05');
    expect(await json(await admin.post(`/leave/${late.id}/approve`))).toMatchObject({ payWeekStart: '2027-02-07' });

    await at('2027-02-15');
    await punched(r, '2027-02-09');
    expect((await generate(admin, '2027-02-07')).status).toBe(200);
    expect((await slip(admin, '2027-02-07', r))!).toMatchObject({ gross: RATE * 2, lines: { daysPresent: 1, earnings: { paidLeave: RATE } } });

    // 13th Month Pay counts leave taken: 2 days in the first week, the late one when its week is approved.
    await admin.post('/bonuses/thirteenth-month', { year: 2027 });
    const { bonuses } = await json<{ bonuses: { staffId: string; basis: number }[] }>(await admin.get('/bonuses?year=2027'));
    expect(bonuses.find((b) => b.staffId === r)!.basis).toBe(RATE * 2);
  });

  it('won’t pay a day both as leave and as worked', async () => {
    const { admin, r, approved } = await shop();
    await approved('2027-02-02');
    await punched(r, '2027-02-02');
    expect(await json(await generate(admin, '2027-01-31'))).toMatchObject({ error: 'leave_worked' });
  });
});

describe('Unused leave in cash', () => {
  it('pays what is left at the end of the year, once, on the next Payroll and not as basic pay', async () => {
    const { admin, r, approved } = await shop();
    await approved('2027-02-15');
    await approved('2027-02-16');
    expect(await dueOf(admin, r)).toBeNull();
    expect((await admin.post('/leave/payouts', { staffId: r, year: 2027 })).status).toBe(409);

    await at('2028-01-04');
    expect(await dueOf(admin, r)).toMatchObject({ reason: 'year_end', until: '2027-12-31', earned: 500, unused: 300, amount: RATE * 3 });
    const { items } = await json<{ items: { key: string; detail: string }[] }>(await admin.get('/attention'));
    expect(items.find((i) => i.key === 'leave-payouts')!.detail).toMatch(/3 days of 2027, ₱1,800\.00/);
    await punched(r, '2027-12-27');
    await generate(admin, '2027-12-26');
    expect(await json(await admin.post('/leave/payouts', { staffId: r, year: 2027 }))).toMatchObject({ weekStart: '2027-12-26', amount: RATE * 3 });
    expect((await admin.post('/leave/payouts', { staffId: r, year: 2027 })).status).toBe(409);
    const p = (await slip(admin, '2027-12-26', r))!;
    expect(p).toMatchObject({ gross: RATE * 4, basic: RATE, adjustments: [expect.objectContaining({ label: 'Unused paid leave 2027 (3 days)', amount: RATE * 3 })] });

    // It comes off on the Leave page only, and then is due again.
    expect(await json(await admin.send('DELETE', `/payrolls/${p.id}/adjustments/${p.adjustments[0]!.id}`))).toMatchObject({ error: 'leave_payout' });
    const { payouts } = await allLeave(admin);
    expect((await admin.send('DELETE', `/leave/payouts/${payouts[0]!.id}`)).status).toBe(200);
    expect((await slip(admin, '2027-12-26', r))!.gross).toBe(RATE);
    expect(await dueOf(admin, r)).toMatchObject({ unused: 300 });
  });

  it('is pro-rated when they leave, and later leave is cancelled', async () => {
    const { admin, desk, r, file, approved } = await shop();
    await approved('2027-02-02');
    await approved('2027-03-01');
    await file('2027-03-02');
    await punched(r, '2027-02-08');
    const requests = async () => (await env.DB.prepare(`SELECT day, status FROM leave_requests WHERE staff_id = ? ORDER BY day`).bind(r).all<{ day: string; status: string }>()).results.map((x) => [x.day, x.status]);

    // 39 days of 2027 to Feb 8: 5 × 39 / 365 = 0.53 earned, 1 taken, so nothing is due and nothing is taken back.
    expect((await admin.post(`/settings/staff/${r}/leave`, { reason: 'resigned', lastDay: '2027-02-08' })).status).toBe(200);
    expect(await requests()).toEqual([
      ['2027-02-02', 'approved'],
      ['2027-03-01', 'cancelled'],
      ['2027-03-02', 'cancelled'],
    ]);
    expect(await dueOf(admin, r)).toBeNull();
    expect((await desk.post('/me/leave', { day: '2027-03-03', kind: 'paid', reason: 'test' })).status).toBe(401); // login disabled
  });

  it('puts a leaver’s share on their final pay, or on a Payroll of its own if that is already approved', async () => {
    const { admin, r } = await shop();
    await at('2027-07-01'); // Thursday
    await punched(r, '2027-06-28');
    await punched(r, '2027-06-30');
    await admin.post(`/settings/staff/${r}/leave`, { reason: 'terminated', lastDay: '2027-06-30' });
    // 181 of 365 days: 2.48 days.
    expect(await dueOf(admin, r)).toMatchObject({ reason: 'left', until: '2027-06-30', earned: 248, unused: 248, amount: 148_800 });
    const final = await json<{ id: string }>(await admin.post('/payroll/weeks/2027-06-27/final-pay', { staffId: r, lastDay: '2027-06-30' }));
    expect(await json(await admin.post('/leave/payouts', { staffId: r, year: 2027 }))).toMatchObject({ weekStart: '2027-06-27' });
    expect((await slip(admin, '2027-06-27', r))!.gross).toBe(RATE * 2 + 148_800);

    // What it was worked out from can't change under it.
    expect(await json(await admin.post(`/settings/staff/${r}/reactivate`))).toMatchObject({ error: 'leave_payout' });
    expect(await json(await admin.post(`/settings/staff/${r}/leave`, { reason: 'terminated', lastDay: '2027-06-28' }))).toMatchObject({ error: 'leave_payout' });

    const { payouts } = await allLeave(admin);
    await admin.send('DELETE', `/leave/payouts/${payouts[0]!.id}`);
    expect((await admin.post(`/payrolls/${final.id}/approve`)).status).toBe(200);
    expect(await json(await admin.post('/leave/payouts', { staffId: r, year: 2027 }))).toMatchObject({ weekStart: '2027-07-04' });
    await at('2027-07-12');
    expect((await generate(admin, '2027-07-04')).status).toBe(200);
    expect(await slip(admin, '2027-07-04', r)).toMatchObject({ gross: 148_800, basic: 0, net: 148_800 });
  });

  it('stops on a change to Therapist and is paid pro-rated on the new role’s Payroll', async () => {
    const { admin, desk, r, approved } = await shop();
    await at('2027-03-01'); // Monday
    await approved('2027-02-24');
    await approved('2027-03-10');
    await punched(r, '2027-02-22');
    await generate(admin, '2027-02-21');
    await admin.post(`/payrolls/${(await slip(admin, '2027-02-21', r))!.id}/approve`);
    expect((await admin.post(`/settings/staff/${r}/role`, { kind: 'therapist', from: '2027-03-01', therapistClass: 'regular' })).status).toBe(201);

    const mine = await myLeave(desk);
    expect(mine.canFile).toBe(false);
    expect(mine.requests.find((x) => x.day === '2027-03-10')).toMatchObject({ status: 'cancelled', decisionNote: 'Changed role' });
    expect((await desk.post('/me/leave', { day: '2027-03-11', kind: 'paid', reason: 'test' })).status).toBe(409);
    // Jan 1 – Feb 28 is 59 days: 0.81 of a day, but 1 was taken.
    expect(await dueOf(admin, r)).toBeNull();

    // Without that day taken, 0.81 of a day is due, on the Therapist week.
    await env.DB.prepare(`DELETE FROM leave_requests`).run();
    expect(await dueOf(admin, r)).toMatchObject({ reason: 'role_change', until: '2027-02-28', unused: 81, amount: 48_600 });
    const paid = await json<{ weekStart: string }>(await admin.post('/leave/payouts', { staffId: r, year: 2027 }));
    // The Sunday it starts on was still a Receptionist day.
    expect(paid.weekStart).toBe('2027-02-28');
    expect(await json(await admin.send('DELETE', `/settings/staff/${r}/role`))).toMatchObject({ error: 'leave_payout' });
  });

  it('goes on the Therapist Payroll once the last Receptionist one is approved', async () => {
    const { admin, r } = await shop();
    await at('2027-03-08');
    await punched(r, '2027-03-01');
    await generate(admin, '2027-02-28');
    await admin.post(`/payrolls/${(await slip(admin, '2027-02-28', r))!.id}/approve`);
    expect((await admin.post(`/settings/staff/${r}/role`, { kind: 'therapist', from: '2027-03-07', therapistClass: 'regular' })).status).toBe(201);
    // Jan 1 – Mar 6 is 65 days: 0.89 of a day.
    expect(await json(await admin.post('/leave/payouts', { staffId: r, year: 2027 }))).toMatchObject({ weekStart: '2027-03-01', amount: 53_400 });
    expect((await generate(admin, '2027-03-01', 'therapist')).status).toBe(200);
    expect((await slip(admin, '2027-03-01', r))!.gross).toBe(53_400);
  });

  it('waits until every request of the year is decided', async () => {
    const { admin, r, file } = await shop();
    await at('2027-12-20');
    const f = await file('2027-12-28');
    await at('2028-01-04');
    expect(await json(await admin.post('/leave/payouts', { staffId: r, year: 2027 }))).toMatchObject({ error: 'pending' });
    expect((await admin.post(`/leave/${f.id}/approve`)).status).toBe(200);
    expect(await json(await admin.post('/leave/payouts', { staffId: r, year: 2027 }))).toMatchObject({ amount: RATE * 4 });
  });
});
