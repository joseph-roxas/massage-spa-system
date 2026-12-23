import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { businessDayOf, daysOf, lastCompletedPayWeek, manilaInstant, payWeekOf } from '@spa/domain';
import { loggedIn, PERSON, type Client } from './helpers';

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

type Payroll = { id: string; staffId: string; kind: string; status: string; gross: number; govSss: number; govPhic: number; govPagibig: number; caDeduction: number; net: number; basic: number };
const PASSWORD = 'correct horse battery';
type Week = { ended: boolean; unclosedDays: string[]; kinds: string[]; payrolls: Payroll[] };

const last = () => lastCompletedPayWeek(businessDayOf(new Date()));
const lastDays = () => daysOf(last());
const tw = () => lastCompletedPayWeek(businessDayOf(new Date()), 'therapist');
const tDays = () => daysOf(tw());

let n = 0;
async function newStaff(admin: Client, fields: Record<string, unknown>): Promise<string> {
  const name = `P${++n}`;
  const res = await admin.post('/settings/staff', { ...PERSON, firstName: name, lastName: 'Test', displayName: name, ...fields });
  expect(res.status).toBe(201);
  return (await json<{ id: string }>(res)).id;
}

/** A closed Business Day in the past with paid sales for `therapistId`. */
async function pastSales(day: string, therapistId: string, commissions: number[]) {
  const now = new Date().toISOString();
  const stmts = [env.DB.prepare(`INSERT OR IGNORE INTO business_days (date, opened_at, closed_at) VALUES (?, ?, ?)`).bind(day, now, now)];
  for (const amount of commissions) {
    const booking = crypto.randomUUID();
    stmts.push(
      env.DB.prepare(`INSERT INTO bookings (id, business_day, kind, status, service_id, duration_min, created_at) VALUES (?, ?, 'walk_in', 'done', 'swedish-60', 60, ?)`).bind(booking, day, now),
      env.DB.prepare(
        `INSERT INTO sales (id, booking_id, business_day, status, service_id, therapist_id, regular_price, discount_type, service_amount, amount_due, commission_bp, commission_amount, created_at)
         VALUES (?, ?, ?, 'paid', 'swedish-60', ?, 50000, 'none', 50000, 50000, 3000, ?, ?)`,
      ).bind(crypto.randomUUID(), booking, day, therapistId, amount, now),
    );
  }
  await env.DB.batch(stmts);
}

async function punched(staffId: string, day: string, inAt: string, outAt: string) {
  const clockIn = manilaInstant(day, inAt);
  let clockOut = manilaInstant(day, outAt);
  if (clockOut < clockIn) clockOut = new Date(+clockOut + 86_400_000);
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO business_days (date, opened_at, closed_at) VALUES (?, ?, ?)`).bind(day, now, now),
    env.DB.prepare(`INSERT INTO dtr (id, staff_id, business_day, clock_in, clock_out, source, created_at) VALUES (?, ?, ?, ?, ?, 'manual', ?)`).bind(
      crypto.randomUUID(),
      staffId,
      day,
      clockIn.toISOString(),
      clockOut.toISOString(),
      now,
    ),
  ]);
}

const weekOf = async (c: Client, start = last().start) => json<Week>(await c.get(`/payroll/weeks/${start}`));
const mine = (w: Week, staffId: string) => w.payrolls.find((p) => p.staffId === staffId)!;

beforeEach(async () => {
  const w = last();
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM ca_ledger`),
    env.DB.prepare(`DELETE FROM unpaid_days`),
    env.DB.prepare(`DELETE FROM deduction_ledger`),
    env.DB.prepare(`DELETE FROM past_therapist_weeks`),
    // These tests are about the sums, not the floor or the go-live week.
    env.DB.prepare(`UPDATE pay_rules SET value_json = '0' WHERE key = 'take_home_floor'`),
    env.DB.prepare(`UPDATE pay_rules SET value_json = '"2020-01-05"' WHERE key = 'go_live_date'`),
    // These weeks are counted back from today; keep them ordinary.
    env.DB.prepare(`DELETE FROM holidays WHERE date = '2026-11-02'`),
    env.DB.prepare(`DELETE FROM payroll_releases`),
    env.DB.prepare(`DELETE FROM cash_transfers`),
    // Enough Sales Cash in the shop for pay released from it; the shortage tests take it away.
    env.DB.prepare(`INSERT INTO cash_transfers (id, kind, amount, business_day, created_at) VALUES ('opening-cash', 'opening', 1000000, '2020-01-01', '2020-01-01T00:00:00Z')`),
    env.DB.prepare(`DELETE FROM cash_advances`),
    env.DB.prepare(`DELETE FROM cash_outs`),
    env.DB.prepare(`DELETE FROM payroll_adjustments`),
    env.DB.prepare(`DELETE FROM payrolls`),
    env.DB.prepare(`DELETE FROM bonuses`),
    env.DB.prepare(`DELETE FROM payments`),
    env.DB.prepare(`DELETE FROM sales`),
    env.DB.prepare(`DELETE FROM bookings`),
    env.DB.prepare(`DELETE FROM dtr`),
    env.DB.prepare(`DELETE FROM business_days`),
    // Tests run on the real calendar; keep holidays out of the sample week.
    env.DB.prepare(`DELETE FROM holidays WHERE date BETWEEN ? AND ?`).bind(w.start, tw().end),
  ]);
});

describe('therapist payroll', () => {
  it('runs a week: CA within the cap, generate, approve, release', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await newStaff(admin, { kind: 'therapist', therapistClass: 'regular' });
    const [, mon, , wed] = tDays();
    await pastSales(mon!, t, [15000, 15000]);
    await pastSales(wed!, t, [21000]);
    await punched(t, mon!, '14:00', '23:00');
    await punched(t, wed!, '14:00', '23:00');

    // No Cash Advance before the payroll is generated: only what was earned on a computed payroll.
    const early = await desk.post('/cash-advances', { staffId: t, amount: 1000 });
    expect(await json(early)).toMatchObject({ error: 'no_payroll', message: expect.stringMatching(/Generate the payroll/) });
    expect((await desk.post(`/payroll/weeks/${tw().start}/generate`, { kind: 'therapist' })).status).toBe(200);

    // Net: 510.00 − 202.50 government shares = 307.50.
    const { balances } = await json<{ balances: { staffId: string; cap: { cap: number; week: { start: string } } }[] }>(await desk.get('/cash-advances/balances'));
    expect(balances.find((b) => b.staffId === t)!.cap).toMatchObject({ cap: 30750, week: { start: tw().start } });
    expect((await desk.post('/cash-advances', { staffId: t, amount: 20000 })).status).toBe(201);
    const over = await desk.post('/cash-advances', { staffId: t, amount: 20000 });
    expect(over.status).toBe(409);
    expect((await json<{ message: string }>(over)).message).toMatch(/107\.50/);
    // Only the Super Admin may go over.
    expect((await desk.post('/cash-advances', { staffId: t, amount: 20000, override: true })).status).toBe(409);

    // The CA came out of today's drawer.
    const { cashOuts } = await json<{ cashOuts: { category: string; amount: number; staffId: string }[] }>(await desk.get(`/cash-outs?day=${businessDayOf(new Date())}`));
    expect(cashOuts).toEqual([expect.objectContaining({ category: 'cash_advance', amount: 20000, staffId: t })]);

    expect((await desk.post(`/payroll/weeks/${payWeekOf(businessDayOf(new Date()), 'therapist').start}/generate`, { kind: 'therapist' })).status).toBe(409);
    const p = mine(await weekOf(desk, tw().start), t);
    expect(p).toMatchObject({ status: 'draft', gross: 51000, govSss: 10000, govPhic: 6250, govPagibig: 4000, caDeduction: 20000, net: 10750 });

    expect((await desk.post(`/payrolls/${p.id}/release`)).status).toBe(409);
    expect((await desk.post(`/payrolls/${p.id}/approve`)).status).toBe(403);
    expect((await admin.post(`/payrolls/${p.id}/approve`)).status).toBe(200);
    expect((await desk.post(`/payrolls/${p.id}/release`)).status).toBe(200);
    // Paid from the shop's Sales Cash by default.
    const paid = await env.DB.prepare(`SELECT amount FROM cash_transfers WHERE kind = 'payroll' AND payroll_id = ?`).bind(p.id).first<{ amount: number }>();
    expect(paid?.amount).toBe(10750);

    // Repaid in full; the next CA waits for this week's payroll to be generated.
    const after = await json<{ balances: { staffId: string; balance: number; cap: { open: boolean; nextWeek: string } }[] }>(await desk.get('/cash-advances/balances'));
    const mineNow = after.balances.find((b) => b.staffId === t)!;
    expect(mineNow.balance).toBe(0);
    expect(mineNow.cap).toMatchObject({ open: false, nextWeek: payWeekOf(businessDayOf(new Date()), 'therapist').start });
    expect(await json(await desk.post('/cash-advances', { staffId: t, amount: 1000 }))).toMatchObject({ error: 'no_payroll' });
  });

  it('hands pay over in parts; the last part releases it', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await newStaff(admin, { kind: 'therapist', therapistClass: 'regular' });
    const [, mon] = tDays();
    await pastSales(mon!, t, [100000]);
    await punched(t, mon!, '14:00', '23:00');
    await desk.post(`/payroll/weeks/${tw().start}/generate`, { kind: 'therapist' });
    const p = mine(await weekOf(desk, tw().start), t);
    expect(p.net).toBe(100000 - 20250);
    type Paid = Payroll & { paid: number; releases: { amount: number; fromShopCash: boolean }[] };
    const now = async () => mine(await weekOf(desk, tw().start), t) as Paid;

    expect((await desk.post(`/payrolls/${p.id}/releases`, { amount: 50000 })).status).toBe(409); // not approved yet
    await admin.post(`/payrolls/${p.id}/approve`);

    expect(await json(await desk.post(`/payrolls/${p.id}/releases`, { amount: 50000 }))).toMatchObject({ released: false, left: 29750 });
    expect(await now()).toMatchObject({ status: 'approved', paid: 50000, releases: [{ amount: 50000, fromShopCash: true }] });
    expect((await desk.post(`/payrolls/${p.id}/releases`, { amount: 30000 })).status).toBe(409); // more than is left
    expect((await admin.post(`/payrolls/${p.id}/unapprove`, { reason: 'Recheck' })).status).toBe(409); // money already handed over

    // Paid in full hands over the rest.
    expect((await desk.post(`/payrolls/${p.id}/release`)).status).toBe(200);
    expect(await now()).toMatchObject({ status: 'released', paid: 79750, releases: [{ amount: 50000 }, { amount: 29750 }] });
    const { results } = await env.DB.prepare(`SELECT amount FROM cash_transfers WHERE kind = 'payroll' AND payroll_id = ? ORDER BY amount DESC`).bind(p.id).all<{ amount: number }>();
    expect(results.map((r) => r.amount)).toEqual([50000, 29750]);
    // The Cash history names who each payroll payment went to, and its Pay Week.
    const { transfers } = await json<{ transfers: { kind: string; payrollId: string | null; paidToName: string | null; payWeekStart: string | null }[] }>(
      await admin.get(`/cash/transfers?from=${tw().start}&to=${businessDayOf(new Date())}`),
    );
    const staffRow = await env.DB.prepare(`SELECT first_name || ' ' || last_name AS name FROM staff WHERE id = ?`).bind(t).first<{ name: string }>();
    const paid = transfers.filter((x) => x.payrollId === p.id);
    expect(paid).toHaveLength(2);
    for (const x of paid) expect(x).toMatchObject({ kind: 'payroll', paidToName: staffRow!.name, payWeekStart: tw().start });
    expect((await desk.post(`/payrolls/${p.id}/releases`, { amount: 1 })).status).toBe(409);
  });

  it('allows no Cash Advance while the Therapist’s approved payroll is not fully released', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await newStaff(admin, { kind: 'therapist', therapistClass: 'regular' });
    const [, mon] = tDays();
    await pastSales(mon!, t, [100000]);
    await punched(t, mon!, '14:00', '23:00');
    await desk.post(`/payroll/weeks/${tw().start}/generate`, { kind: 'therapist' });
    const p = mine(await weekOf(desk, tw().start), t);
    const held = async () => (await json<{ balances: { staffId: string; unreleased: { weekStart: string; left: number } | null }[] }>(await desk.get('/cash-advances/balances'))).balances.find((b) => b.staffId === t)!.unreleased;

    expect(await held()).toBeNull(); // a draft doesn't hold anything back
    await admin.post(`/payrolls/${p.id}/approve`);
    expect(await held()).toMatchObject({ weekStart: tw().start, left: 79750 });
    const refused = await desk.post('/cash-advances', { staffId: t, amount: 10000 });
    expect(refused.status).toBe(409);
    expect((await json<{ error: string; message: string }>(refused)).message).toMatch(/Hand over part/);
    expect((await admin.post('/cash-advances', { staffId: t, amount: 10000, override: true })).status).toBe(409);

    await desk.post(`/payrolls/${p.id}/releases`, { amount: 50000 });
    expect(await held()).toMatchObject({ left: 29750 });
    expect((await desk.post('/cash-advances', { staffId: t, amount: 10000 })).status).toBe(409);

    await desk.post(`/payrolls/${p.id}/release`);
    expect(await held()).toBeNull();
    // Released: still none until next week's payroll is generated, even for the Super Admin.
    expect(await json(await desk.post('/cash-advances', { staffId: t, amount: 10000, fromDrawer: false }))).toMatchObject({ error: 'no_payroll' });
    expect(await json(await admin.post('/cash-advances', { staffId: t, amount: 10000, fromDrawer: false, override: true }))).toMatchObject({ error: 'no_payroll' });
  });

  it('releases on the part that reaches net pay, and can be paid outside the shop’s cash', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await newStaff(admin, { kind: 'therapist', therapistClass: 'regular' });
    const [, mon] = tDays();
    await pastSales(mon!, t, [100000]);
    await punched(t, mon!, '14:00', '23:00');
    await desk.post(`/payroll/weeks/${tw().start}/generate`, { kind: 'therapist' });
    const p = mine(await weekOf(desk, tw().start), t);
    await admin.post(`/payrolls/${p.id}/approve`);
    expect(await json(await desk.post(`/payrolls/${p.id}/releases`, { amount: 79750, fromShopCash: false }))).toMatchObject({ released: true, left: 0 });
    expect(mine(await weekOf(desk, tw().start), t)).toMatchObject({ status: 'released', paid: 79750 });
    expect(await env.DB.prepare(`SELECT count(*) AS n FROM cash_transfers WHERE payroll_id = ?`).bind(p.id).first<{ n: number }>()).toEqual({ n: 0 });
  });

  it('refuses pay from the shop’s cash beyond the Sales Cash the shop should hold', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await newStaff(admin, { kind: 'therapist', therapistClass: 'regular' });
    const [, mon] = tDays();
    await pastSales(mon!, t, [100000]);
    await punched(t, mon!, '14:00', '23:00');
    await desk.post(`/payroll/weeks/${tw().start}/generate`, { kind: 'therapist' });
    const p = mine(await weekOf(desk, tw().start), t);
    await admin.post(`/payrolls/${p.id}/approve`);
    await env.DB.prepare(`UPDATE cash_transfers SET amount = 30000 WHERE id = 'opening-cash'`).run();
    const shop = async () => (await json<{ salesCash: number }>(await desk.get('/cash/summary'))).salesCash;
    const inShop = await shop();

    const refused = await desk.post(`/payrolls/${p.id}/releases`, { amount: inShop + 1 });
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({ error: 'more_than_in_shop' });
    expect((await desk.post(`/payrolls/${p.id}/release`)).status).toBe(409);
    expect(await shop()).toBe(inShop);
    // Paid another way, it goes through.
    expect((await desk.post(`/payrolls/${p.id}/release`, { fromShopCash: false })).status).toBe(200);
    expect(await shop()).toBe(inShop);
  });

  it('lets the Super Admin record a release as not from the shop’s cash, giving Sales Cash back', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await newStaff(admin, { kind: 'therapist', therapistClass: 'regular' });
    const [, mon] = tDays();
    await pastSales(mon!, t, [100000]);
    await punched(t, mon!, '14:00', '23:00');
    await desk.post(`/payroll/weeks/${tw().start}/generate`, { kind: 'therapist' });
    const p = mine(await weekOf(desk, tw().start), t);
    await admin.post(`/payrolls/${p.id}/approve`);
    const shop = async () => (await json<{ salesCash: number }>(await desk.get('/cash/summary'))).salesCash;
    const before = await shop();
    await desk.post(`/payrolls/${p.id}/release`);
    expect(await shop()).toBe(before - 79750);

    const release = (mine(await weekOf(desk, tw().start), t) as Payroll & { releases: { id: string; fromShopCash: boolean }[] }).releases[0]!;
    // Its day was closed since: the shop counted what was really there, ₱797.50 more than expected.
    const { day } = (await env.DB.prepare(`SELECT business_day AS day FROM cash_transfers WHERE kind = 'payroll'`).first<{ day: string }>())!;
    await env.DB.prepare(
      `INSERT OR REPLACE INTO business_days (date, opened_at, closed_at, expected_cash, counted_cash, variance) VALUES (?, '2026-01-01T00:00:00Z', '2026-01-01T12:00:00Z', 10000, 89750, 79750)`,
    )
      .bind(day)
      .run();
    expect((await desk.post(`/payroll-releases/${release.id}/not-from-shop`, { reason: 'Paid from the owner’s cash' })).status).toBe(403);
    expect((await admin.post(`/payroll-releases/${release.id}/not-from-shop`, {})).status).toBe(400);
    expect((await admin.post(`/payroll-releases/${release.id}/not-from-shop`, { reason: 'Paid from the owner’s cash' })).status).toBe(200);
    expect(await env.DB.prepare(`SELECT expected_cash AS e, counted_cash AS c, variance AS v FROM business_days WHERE date = ?`).bind(day).first()).toEqual({ e: 89750, c: 89750, v: 0 });
    await env.DB.prepare(`DELETE FROM business_days WHERE date = ?`).bind(day).run();
    expect(await shop()).toBe(before);
    expect(mine(await weekOf(desk, tw().start), t)).toMatchObject({ status: 'released', paid: 79750, releases: [{ fromShopCash: false }] });
    expect((await admin.post(`/payroll-releases/${release.id}/not-from-shop`, { reason: 'Again' })).status).toBe(409);
  });

  it('lists each Payroll payment and whether it came from the shop’s cash', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await newStaff(admin, { kind: 'therapist', therapistClass: 'regular' });
    const old = await newStaff(admin, { kind: 'therapist', therapistClass: 'regular' });
    const [, mon] = tDays();
    await pastSales(mon!, t, [100000]);
    await punched(t, mon!, '14:00', '23:00');
    await desk.post(`/payroll/weeks/${tw().start}/generate`, { kind: 'therapist' });
    const p = mine(await weekOf(desk, tw().start), t);
    await admin.post(`/payrolls/${p.id}/approve`);
    expect((await desk.post(`/payrolls/${p.id}/releases`, { amount: 30000 })).status).toBe(201);
    expect((await desk.post(`/payrolls/${p.id}/release`, { fromShopCash: false })).status).toBe(200);
    // Released before payments were recorded one by one.
    await env.DB.prepare(`INSERT INTO payrolls (id, week_start, staff_id, kind, status, gross, gov_sss, gov_phic, gov_pagibig, ca_deduction, net, breakdown_json, generated_at, released_at) VALUES ('old-pay', '2026-03-02', ?, 'therapist', 'released', 12345, 0, 0, 0, 0, 12345, '[]', '2026-03-10T04:00:00Z', '2026-03-10T04:00:00Z')`)
      .bind(old)
      .run();

    type R = { rows: { payrollId: string; date: string; from: string; amount: number }[]; totals: { amount: number }; summary: { value: number }[] };
    const get = async (q: string) => (await json<{ report: R }>(await admin.get(`/reports/payroll-payments?${q}`))).report;
    const now = `from=${tw().start}&to=${businessDayOf(new Date())}&staff=${t}`;
    const all = await get(now);
    expect(all.rows.map((r) => [r.payrollId, r.from, r.amount]).sort()).toEqual([[p.id, 'Other money', p.net - 30000], [p.id, 'Shop’s cash', 30000]]);
    expect(all.totals.amount).toBe(p.net);
    const other = await get(`${now}&source=other`);
    expect(other.rows.map((r) => r.amount)).toEqual([p.net - 30000]);
    // The two totals stay whichever is shown.
    expect(other.summary.map((f) => f.value)).toEqual([30000, p.net - 30000]);
    expect((await get(`${now}&source=shop`)).rows.map((r) => r.amount)).toEqual([30000]);
    expect((await get('from=2026-03-01&to=2026-03-31')).rows).toMatchObject([{ payrollId: 'old-pay', date: '2026-03-10', from: 'Other money', amount: 12345 }]);
    expect((await desk.get(`/reports/payroll-payments?${now}`)).status).toBe(403);
  });

  it('waits for every day of the week to be closed, and regenerates drafts with new CAs', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await newStaff(admin, { kind: 'therapist', therapistClass: 'lmt', qualification: 'doh' });
    const [, mon] = tDays();
    await pastSales(mon!, t, [30000]);
    await env.DB.prepare(`UPDATE business_days SET closed_at = NULL WHERE date = ?`).bind(mon).run();

    const open = await desk.post(`/payroll/weeks/${tw().start}/generate`, { kind: 'therapist' });
    expect(open.status).toBe(409);
    expect((await json<{ message: string }>(open)).message).toMatch(/not closed/);
    await env.DB.prepare(`UPDATE business_days SET closed_at = ? WHERE date = ?`).bind(new Date().toISOString(), mon).run();
    expect((await desk.post(`/payroll/weeks/${tw().start}/generate`, { kind: 'therapist' })).status).toBe(200);

    // A CA taken now goes into the existing draft at once, and removing it puts it back.
    const { id } = await json<{ id: string }>(await desk.post('/cash-advances', { staffId: t, amount: 5000 }));
    expect(mine(await weekOf(desk, tw().start), t)).toMatchObject({ caDeduction: 5000, net: 30000 - 20250 - 5000 });
    const { cashOuts } = await json<{ cashOuts: { id: string }[] }>(await desk.get(`/cash-outs?day=${businessDayOf(new Date())}`));
    expect((await desk.send('DELETE', `/cash-outs/${cashOuts[0]!.id}`)).status).toBe(409);
    expect((await desk.send('DELETE', `/cash-advances/${id}`)).status).toBe(200);
    expect(mine(await weekOf(desk, tw().start), t)).toMatchObject({ caDeduction: 0, net: 9750 });
  });

  it('splits out Holiday Commission, and keeps Adjustment reasons from the Receptionist', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await newStaff(admin, { kind: 'therapist', therapistClass: 'regular' });
    const [, mon] = tDays();
    await pastSales(mon!, t, [25000]); // ₱500 Swedish at the 50% Holiday rate
    await env.DB.prepare(`UPDATE sales SET is_holiday = 1, commission_bp = 5000 WHERE therapist_id = ?`).bind(t).run();
    await desk.post(`/payroll/weeks/${tw().start}/generate`, { kind: 'therapist' });
    const id = mine(await weekOf(desk, tw().start), t).id;

    expect((await desk.post(`/payrolls/${id}/adjustments`, { label: 'Bonus', amount: 5000, reason: 'Covered the desk' })).status).toBe(403);
    expect((await admin.post(`/payrolls/${id}/adjustments`, { label: 'Bonus', amount: 5000, reason: 'Covered the desk' })).status).toBe(201);

    type Full = Payroll & { lines: { earnings: Record<string, number> }; adjustments: { label: string; reason?: string }[] };
    const { payroll } = await json<{ payroll: Full }>(await desk.get(`/payrolls/${id}`));
    expect(payroll.lines.earnings).toMatchObject({ commission: 15000, holidayExtra: 10000, adjustments: 5000 });
    expect(payroll.gross).toBe(30000);
    expect(payroll.adjustments).toEqual([{ id: expect.any(String), label: 'Bonus', amount: 5000 }]);
  });

  it('refuses CAs for On-call Therapists', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await newStaff(admin, { kind: 'therapist', therapistClass: 'regular', isOnCall: true });
    expect((await desk.post('/cash-advances', { staffId: t, amount: 100 })).status).toBe(409);
  });
});

describe('receptionist payroll', () => {
  it('gives a Cash Advance only out of last week’s draft Payroll, which takes it back in full', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const r = await newStaff(admin, { kind: 'receptionist', dailyRate: 69200 });
    const [, mon] = lastDays();
    await punched(r, mon!, '14:00', '23:00');
    type Balance = { staffId: string; balance: number; cap: { open: boolean; cap: number; reason: string | null } };
    const row = async () => (await json<{ balances: Balance[] }>(await admin.get('/cash-advances/balances'))).balances.find((b) => b.staffId === r)!;

    // Nothing earned on a computed payroll yet: no advance, not even a small one.
    expect((await row()).cap).toMatchObject({ open: false, reason: 'not_generated' });
    expect(await json(await admin.post('/cash-advances', { staffId: r, amount: 1000 }))).toMatchObject({ error: 'no_payroll' });

    await admin.post(`/payroll/weeks/${last().start}/generate`, { kind: 'receptionist' });
    const draft = mine(await weekOf(admin), r);
    expect(draft.caDeduction).toBe(0);
    expect((await row()).cap).toMatchObject({ open: true, cap: draft.net });
    // The desk can't give the Receptionist one; above the net pay is refused.
    expect((await desk.post('/cash-advances', { staffId: r, amount: 1000 })).status).toBe(403);
    expect(await json(await admin.post('/cash-advances', { staffId: r, amount: draft.net + 1 }))).toMatchObject({ error: 'above_cap' });
    expect(await json(await admin.post('/cash-advances', { staffId: r, amount: 10000, fromDrawer: false }))).toMatchObject({ againstWeekStart: last().start });

    // That draft takes it back in full, and the rest of the net pay is what can still be advanced.
    let p = mine(await weekOf(admin), r);
    expect(p).toMatchObject({ caDeduction: 10000, net: draft.net - 10000 });
    expect((await row()).cap).toMatchObject({ open: true, cap: draft.net - 10000 });
    // Generating again keeps it; the repayment can't go below this week's advances.
    await admin.post(`/payroll/weeks/${last().start}/generate`, { kind: 'receptionist' });
    p = mine(await weekOf(admin), r);
    expect(p).toMatchObject({ caDeduction: 10000, net: draft.net - 10000 });
    expect(await json(await admin.send('PUT', `/payrolls/${p.id}/ca-repayment`, { amount: 5000 }))).toMatchObject({ error: 'below_advances' });

    // Approved: no advance until it is fully paid and next week's payroll is generated.
    expect((await admin.post(`/payrolls/${p.id}/approve`)).status).toBe(200);
    expect(await json(await admin.post('/cash-advances', { staffId: r, amount: 1000 }))).toMatchObject({ error: 'payroll_unreleased' });
    expect((await admin.post(`/payrolls/${p.id}/release`, { fromShopCash: false })).status).toBe(200);
    expect(await json(await admin.post('/cash-advances', { staffId: r, amount: 1000 }))).toMatchObject({ error: 'no_payroll' });
    // Nothing runs on: the balance is back to zero.
    expect((await json<{ balance: number }>(await admin.get(`/cash-advances?staffId=${r}`))).balance).toBe(0);
  });

  it('is for the Super Admin only, and repays the standing CA Repayment or a chosen amount', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const r = await newStaff(admin, { kind: 'receptionist', dailyRate: 69200 });
    const [, mon, tue] = lastDays();
    await punched(r, mon!, '14:10', '23:00'); // 10 min late: 677.58
    await punched(r, tue!, '14:00', '23:30'); // 30 min OT: 692.00 + 54.06

    expect((await desk.post('/cash-advances', { staffId: r, amount: 10000 })).status).toBe(403);
    expect((await admin.send('PUT', '/cash-advances/opening', { staffId: r, amount: 400000 })).status).toBe(200);

    expect((await desk.post(`/payroll/weeks/${last().start}/generate`, { kind: 'receptionist' })).status).toBe(403);
    expect((await admin.post(`/payroll/weeks/${last().start}/generate`, { kind: 'receptionist' })).status).toBe(200);
    expect((await weekOf(desk)).payrolls.some((p) => p.kind === 'receptionist')).toBe(false);

    const p = mine(await weekOf(admin), r);
    expect(p).toMatchObject({ gross: 67758 + 69200 + 5406, basic: 67758 + 69200, govSss: 21250, govPhic: 10563, govPagibig: 5000, caDeduction: 50000 });
    expect((await admin.send('PUT', `/payrolls/${p.id}/ca-repayment`, { amount: 500000 })).status).toBe(400);
    expect((await admin.send('PUT', `/payrolls/${p.id}/ca-repayment`, { amount: 100000 })).status).toBe(200);
    expect(mine(await weekOf(admin), r).net).toBe(142364 - 36813 - 100000);

    expect((await admin.post(`/payrolls/${p.id}/approve`)).status).toBe(200);
    expect((await admin.post(`/payrolls/${p.id}/release`)).status).toBe(200);
    const { balance } = await json<{ balance: number }>(await admin.get(`/cash-advances?staffId=${r}`));
    expect(balance).toBe(300000);

    // 13th Month: a twelfth of the basic pay in approved Payrolls.
    const year = Number(mon!.slice(0, 4));
    expect((await desk.post('/bonuses/thirteenth-month', { year })).status).toBe(403);
    expect((await admin.post('/bonuses/thirteenth-month', { year })).status).toBe(200);
    const { bonuses } = await json<{ bonuses: { staffId: string; kind: string; basis: number; amount: number }[] }>(await admin.get(`/bonuses?year=${year}`));
    expect(bonuses.find((b) => b.staffId === r && b.kind === 'thirteenth_month')).toMatchObject({ basis: 136958, amount: 11413 });
  });

  it('breaks the week into Payslip lines, with Adjustments and the standing CA Repayment', async () => {
    const admin = await loggedIn('super_admin');
    const r = await newStaff(admin, { kind: 'receptionist', dailyRate: 69200 });
    const [sun, mon, tue] = lastDays();
    await punched(r, sun!, '14:00', '23:00'); // Rest Day: 692 + 207.60 premium
    await punched(r, mon!, '14:10', '23:00'); // late 10 min: −14.42
    await punched(r, tue!, '14:00', '23:30'); // OT 30 min: 54.06
    expect((await admin.send('PUT', '/cash-advances/opening', { staffId: r, amount: 60000 })).status).toBe(200);
    expect((await admin.send('PATCH', `/settings/staff/${r}`, { caRepayment: 75000 })).status).toBe(200);

    await admin.post(`/payroll/weeks/${last().start}/generate`, { kind: 'receptionist' });
    const p = mine(await weekOf(admin), r);
    // ₱750 standing, but only ₱600 is owed.
    expect(p.caDeduction).toBe(60000);

    expect((await admin.post(`/payrolls/${p.id}/adjustments`, { label: 'Underpaid Oct 26', amount: 20000 })).status).toBe(400);
    const add = await admin.post(`/payrolls/${p.id}/adjustments`, { label: 'Underpaid Oct 26', amount: 20000, reason: 'Missed OT last week' });
    expect(add.status).toBe(201);
    // A recompute keeps it.
    await admin.post(`/payroll/weeks/${last().start}/generate`, { kind: 'receptionist' });

    type Lines = { earnings: Record<string, number>; deductions: Record<string, number>; totalEarned: number; totalDeductions: number; daysPresent: number };
    type Full = Payroll & { lines: Lines; adjustments: { id: string; label: string; amount: number; reason?: string }[] };
    const { payroll } = await json<{ payroll: Full }>(await admin.get(`/payrolls/${mine(await weekOf(admin), r).id}`));
    expect(payroll.lines.daysPresent).toBe(3);
    expect(payroll.lines.earnings).toMatchObject({ basic: 69200 * 3, restDayPremium: 20760, overtime: 5406, adjustments: 20000 });
    expect(payroll.lines.deductions).toMatchObject({ late: 1442, ca: 60000 });
    expect(payroll.gross).toBe(69200 * 3 + 20760 - 1442 + 5406 + 20000);
    expect(payroll.basic).toBe(69200 * 2 + 67758);
    expect(payroll.lines.totalEarned - payroll.lines.totalDeductions).toBe(payroll.net);
    expect(payroll.adjustments).toEqual([expect.objectContaining({ label: 'Underpaid Oct 26', amount: 20000, reason: 'Missed OT last week' })]);

    // Removing it takes it back off; none once approved.
    expect((await admin.send('DELETE', `/payrolls/${payroll.id}/adjustments/${payroll.adjustments[0]!.id}`)).status).toBe(200);
    expect(mine(await weekOf(admin), r).net).toBe(payroll.net - 20000);
    await admin.post(`/payrolls/${payroll.id}/approve`);
    expect((await admin.post(`/payrolls/${payroll.id}/adjustments`, { label: 'Late fix', amount: 100, reason: 'test' })).status).toBe(409);
  });

  it('refuses to generate while a DTR entry has no clock-out', async () => {
    const admin = await loggedIn('super_admin');
    const r = await newStaff(admin, { kind: 'receptionist', dailyRate: 69200 });
    const [, mon] = lastDays();
    await punched(r, mon!, '14:00', '23:00');
    await env.DB.prepare(`UPDATE dtr SET clock_out = NULL WHERE staff_id = ?`).bind(r).run();
    const res = await admin.post(`/payroll/weeks/${last().start}/generate`, { kind: 'receptionist' });
    expect(res.status).toBe(409);
    expect((await json<{ message: string }>(res)).message).toMatch(/clock-out/);
  });
});

describe('My Pay', () => {
  it('shows the Receptionist their own approved and released Payslips and CA history, nothing else', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const other = await loggedIn('receptionist');
    const r = await newStaff(admin, { kind: 'receptionist', dailyRate: 69200 });
    const t = await newStaff(admin, { kind: 'therapist', therapistClass: 'regular' });

    // Not linked yet: nothing to show.
    expect(await json(await desk.get('/me/pay'))).toEqual({ staff: null, payslips: [], pastPayslips: [], ca: null, bonuses: [] });
    // A login belongs to one staff member, and only a Receptionist login can be linked.
    expect((await admin.send('PATCH', `/settings/staff/${r}`, { userId: admin.id })).status).toBe(400);
    expect((await admin.send('PATCH', `/settings/staff/${r}`, { userId: desk.id })).status).toBe(200);
    expect((await admin.send('PATCH', `/settings/staff/${t}`, { userId: desk.id })).status).toBe(400);
    // Once the login is disabled, the staff member can still be saved and deactivated with it linked.
    const deskUser = (await json<{ user: { id: string } }>(await desk.get('/auth/me'))).user.id;
    await env.DB.prepare(`UPDATE users SET status = 'disabled' WHERE id = ?`).bind(deskUser).run();
    expect((await admin.send('PATCH', `/settings/staff/${r}`, { userId: desk.id, active: false })).status).toBe(200);
    expect((await admin.send('PATCH', `/settings/staff/${r}`, { userId: desk.id, active: true })).status).toBe(200);
    await env.DB.prepare(`UPDATE users SET status = 'active' WHERE id = ?`).bind(deskUser).run();

    const [, mon] = lastDays();
    await punched(r, mon!, '14:00', '23:00');
    await admin.send('PUT', '/cash-advances/opening', { staffId: r, amount: 100000 });
    await admin.post(`/payroll/weeks/${last().start}/generate`, { kind: 'receptionist' });
    const p = mine(await weekOf(admin), r);
    await admin.post(`/payrolls/${p.id}/adjustments`, { label: 'Allowance', amount: 5000, reason: 'Private note' });

    // A draft is not theirs to see yet; an approved one is, as not yet released.
    type MyPay = { payslips: { id: string; status: string; paid: number }[]; ca: { entries: { entry: string; amount: number; weekStart: string | null }[]; totalTaken: number; totalRepaid: number; balance: number } };
    expect((await json<MyPay>(await desk.get('/me/pay'))).payslips).toEqual([]);
    expect((await desk.get(`/me/payslips/${p.id}`)).status).toBe(404);
    await admin.post(`/payrolls/${p.id}/approve`);
    expect((await json<MyPay>(await desk.get('/me/pay'))).payslips).toEqual([expect.objectContaining({ id: p.id, status: 'approved', paid: 0 })]);
    expect((await desk.get(`/me/payslips/${p.id}`)).status).toBe(200);
    // Sent back to draft, it is gone again.
    await admin.post(`/payrolls/${p.id}/unapprove`, { reason: 'Check the hours' });
    expect((await json<MyPay>(await desk.get('/me/pay'))).payslips).toEqual([]);
    await admin.post(`/payrolls/${p.id}/approve`);
    await admin.post('/cash/opening', { amount: 10_000_000 });
    await admin.post(`/payrolls/${p.id}/release`);

    const pay = await json<MyPay>(await desk.get('/me/pay'));
    expect(pay.payslips).toEqual([expect.objectContaining({ id: p.id, status: 'released', paid: p.net + 5000 })]);
    expect(pay.ca).toMatchObject({ totalTaken: 100000, totalRepaid: 50000, balance: 50000 });
    expect(pay.ca.entries.map((e) => [e.entry, e.amount, e.weekStart])).toEqual([
      ['opening', 100000, null],
      ['repayment', 50000, last().start],
    ]);

    type Slip = { payroll: { net: number; lines: { earnings: Record<string, number> }; adjustments: { label: string; reason?: string }[] } };
    const slip = await json<Slip>(await desk.get(`/me/payslips/${p.id}`));
    expect(slip.payroll.lines.earnings).toMatchObject({ basic: 69200, adjustments: 5000 });
    expect(slip.payroll.adjustments).toEqual([{ id: expect.any(String), label: 'Allowance', amount: 5000 }]);

    // Someone else's login sees none of it; the Super Admin has no staff record of her own.
    expect((await other.get(`/me/payslips/${p.id}`)).status).toBe(404);
    expect((await json<MyPay>(await admin.get('/me/pay'))).payslips).toEqual([]);
  });
});

describe('the Receptionist takes their own pay from the shop’s cash', () => {
  const transfers = async (c: Client) => {
    const today = businessDayOf(new Date());
    return (await json<{ transfers: { kind: string; amount: number; payrollId: string | null; paidToName: string | null; createdByName: string }[] }>(await c.get(`/cash/transfers?from=${today}&to=${today}`))).transfers;
  };
  const salesCash = async (c: Client) => (await json<{ salesCash: number }>(await c.get('/cash/summary'))).salesCash;

  async function payroll() {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const r = await newStaff(admin, { kind: 'receptionist', dailyRate: 69200 });
    await admin.send('PATCH', `/settings/staff/${r}`, { userId: desk.id });
    const [, mon] = lastDays();
    await punched(r, mon!, '14:00', '23:00');
    await admin.post(`/payroll/weeks/${last().start}/generate`, { kind: 'receptionist' });
    const p = mine(await weekOf(admin), r);
    return { admin, desk, p };
  }
  type Slip = { payroll: { status: string; paid: number; releases: { id: string; amount: number }[] }; removable: string[] };

  it('in parts or in full once approved, with their password, showing in Cash history', async () => {
    const { admin, desk, p } = await payroll();
    const other = await loggedIn('receptionist');
    const take = (amount: number, password = PASSWORD, c = desk) => c.post(`/me/payslips/${p.id}/take`, { amount, password });
    await admin.post('/cash/opening', { amount: p.net - 10000 });
    expect((await take(10000)).status).toBe(404); // still a draft
    await admin.post(`/payrolls/${p.id}/approve`);

    expect((await take(10000, 'not my password')).status).toBe(400);
    expect((await take(10000, PASSWORD, other)).status).toBe(404); // not theirs
    expect((await take(p.net + 1)).status).toBe(409); // more than is owed
    const short = await take(p.net); // more than the shop has
    expect(short.status).toBe(409);
    expect((await json<{ message: string }>(short)).message).toMatch(/the rest later/);
    expect(await salesCash(desk)).toBe(p.net - 10000);

    expect(await json(await take(20000))).toMatchObject({ released: false, left: p.net - 20000 });
    expect(await salesCash(desk)).toBe(p.net - 30000);
    expect((await transfers(desk)).find((t) => t.payrollId === p.id)).toMatchObject({ kind: 'payroll', amount: 20000, paidToName: expect.any(String), createdByName: expect.any(String) });
    expect((await json<{ payslips: { status: string; paid: number }[] }>(await desk.get('/me/pay'))).payslips[0]).toMatchObject({ status: 'approved', paid: 20000 });

    await admin.post('/cash/opening', { amount: 1_000_000 });
    expect(await json(await take(p.net - 20000))).toMatchObject({ released: true, left: 0 });
    expect(mine(await weekOf(admin), p.staffId).status).toBe('released');
    expect((await take(1)).status).toBe(409);
  });

  it('takes back a mistake until the day is closed; after that only the Super Admin can', async () => {
    const { admin, desk, p } = await payroll();
    const other = await loggedIn('receptionist');
    await admin.post('/cash/opening', { amount: 1_000_000 });
    await admin.post(`/payrolls/${p.id}/approve`);
    const slip = async () => json<Slip>(await desk.get(`/me/payslips/${p.id}`));
    await desk.post(`/me/payslips/${p.id}/take`, { amount: p.net, password: PASSWORD });
    const [first] = (await slip()).payroll.releases;
    expect((await slip()).removable).toEqual([first!.id]);
    expect((await other.send('DELETE', `/me/pay-releases/${first!.id}`)).status).toBe(404);
    expect((await desk.send('DELETE', `/me/pay-releases/${first!.id}`)).status).toBe(200);
    // Owed again, and the cash is back.
    expect((await slip()).payroll).toMatchObject({ status: 'approved', paid: 0, releases: [] });
    expect(await salesCash(desk)).toBe(1_000_000);
    expect((await transfers(desk)).filter((t) => t.payrollId === p.id)).toEqual([]);

    // One the owner recorded is theirs to remove.
    await admin.post(`/payrolls/${p.id}/releases`, { amount: 1000 });
    const byOwner = (await slip()).payroll.releases[0]!;
    expect((await slip()).removable).toEqual([]);
    expect((await desk.send('DELETE', `/me/pay-releases/${byOwner.id}`)).status).toBe(403);
    expect((await desk.post(`/payroll-releases/${byOwner.id}/remove`, { reason: 'Wrong amount' })).status).toBe(403);
    expect((await admin.post(`/payroll-releases/${byOwner.id}/remove`, {})).status).toBe(400);
    expect((await admin.post(`/payroll-releases/${byOwner.id}/remove`, { reason: 'Wrong amount' })).status).toBe(200);

    // On a closed day the desk can't, and the owner's removal moves that day's expected cash.
    await desk.post(`/me/payslips/${p.id}/take`, { amount: 5000, password: PASSWORD });
    const late = (await slip()).payroll.releases[0]!;
    const day = businessDayOf(new Date());
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO business_days (date, opened_at, closed_at, expected_cash, expected_gcash, counted_cash, variance) VALUES (?1, ?2, ?2, 995000, 0, 1000000, 5000)
       ON CONFLICT (date) DO UPDATE SET closed_at = ?2, expected_cash = 995000, expected_gcash = 0, counted_cash = 1000000, variance = 5000`,
    ).bind(day, now).run();
    try {
      expect((await slip()).removable).toEqual([]);
      expect((await desk.send('DELETE', `/me/pay-releases/${late.id}`)).status).toBe(409);
      expect((await admin.post(`/payroll-releases/${late.id}/remove`, { reason: 'Never taken' })).status).toBe(200);
      expect(await env.DB.prepare(`SELECT expected_cash, variance FROM business_days WHERE date = ?`).bind(day).first()).toEqual({ expected_cash: 1_000_000, variance: 0 });
      expect((await slip()).payroll).toMatchObject({ status: 'approved', paid: 0 });
    } finally {
      await env.DB.prepare(`UPDATE business_days SET closed_at = NULL, expected_cash = NULL, expected_gcash = NULL, counted_cash = NULL, variance = NULL WHERE date = ?`).bind(day).run();
    }
  });
});

describe('Year-end Bonus', () => {
  it('is the year’s Commission times the chosen percentage, kept once paid', async () => {
    const admin = await loggedIn('super_admin');
    const t = await newStaff(admin, { kind: 'therapist', therapistClass: 'regular' });
    const [, mon] = tDays();
    await pastSales(mon!, t, [30000, 21000]);
    const year = Number(mon!.slice(0, 4));

    expect((await admin.post('/bonuses/year-end', { year, bp: 813 })).status).toBe(200);
    const list = async () => (await json<{ bonuses: { id: string; staffId: string; amount: number; bp: number }[] }>(await admin.get(`/bonuses?year=${year}`))).bonuses.find((b) => b.staffId === t)!;
    // 510.00 × 8.13% = 41.463
    expect(await list()).toMatchObject({ amount: 4146, bp: 813 });
    // Mark paid waits for a period reaching December; tests run any day of the year.
    await env.DB.prepare(`UPDATE bonuses SET period_end = ? WHERE staff_id = ?`).bind(`${year}-12-13`, t).run();
    expect((await admin.post(`/bonuses/${(await list()).id}/paid`)).status).toBe(200);
    expect((await admin.post('/bonuses/year-end', { year, bp: 1000 })).status).toBe(200);
    expect((await list()).amount).toBe(4146);
  });
});

describe('Clock-in Screen', () => {
  it('confirms the time recorded and shows no pay figures', async () => {
    const admin = await loggedIn('super_admin');
    const t = await newStaff(admin, { kind: 'therapist', therapistClass: 'regular' });
    await admin.post(`/settings/staff/${t}/pin`, { pin: '4321' });
    await pastSales(businessDayOf(new Date()), t, [15000]);
    const res = await json<Record<string, unknown>>(await admin.post('/clock/punch', { staffId: t, pin: '4321', action: 'in' }));
    expect(res).toMatchObject({ staffId: t, action: 'in', at: expect.any(String), firstName: expect.any(String) });
    expect(res).not.toHaveProperty('earnings');
  });
});

describe('Cash Advance corrections', () => {
  const shop = async (c: Client) => (await json<{ salesCash: number }>(await c.get('/cash/summary'))).salesCash;
  const owes = async (c: Client, staffId: string) => (await json<{ balance: number }>(await c.get(`/cash-advances?staffId=${staffId}`))).balance;
  /** A Receptionist with last week's Payroll generated and still a draft, so a Cash Advance can come out of it. */
  const receptionistWithDraft = async (admin: Client) => {
    const r = await newStaff(admin, { kind: 'receptionist', dailyRate: 69200 });
    const [, mon] = lastDays();
    await punched(r, mon!, '14:00', '23:00');
    expect((await admin.post(`/payroll/weeks/${last().start}/generate`, { kind: 'receptionist' })).status).toBe(200);
    return r;
  };

  it('records a Cash Advance as not from the shop’s cash, giving Sales Cash back and keeping what is owed', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const r = await receptionistWithDraft(admin);
    const before = await shop(desk);
    const { id } = await json<{ id: string }>(await admin.post('/cash-advances', { staffId: r, amount: 20000, note: 'Cash missing at Day Close' }));
    expect(await shop(desk)).toBe(before - 20000);

    expect((await desk.post(`/cash-advances/${id}/not-from-shop`, { reason: 'Already counted short' })).status).toBe(403);
    expect((await admin.post(`/cash-advances/${id}/not-from-shop`, { reason: '' })).status).toBe(400);
    expect((await admin.post(`/cash-advances/${id}/not-from-shop`, { reason: 'Already counted short' })).status).toBe(200);
    expect(await shop(desk)).toBe(before);
    expect(await owes(admin, r)).toBe(20000);
    expect((await env.DB.prepare(`SELECT count(*) AS n FROM cash_outs`).first<{ n: number }>())!.n).toBe(0);
    expect(await json(await admin.post(`/cash-advances/${id}/not-from-shop`, { reason: 'Again' }))).toMatchObject({ error: 'not_from_shop' });
  });

  it('moves a closed day’s expected cash and variance with it', async () => {
    const admin = await loggedIn('super_admin');
    const r = await receptionistWithDraft(admin);
    const { id } = await json<{ id: string }>(await admin.post('/cash-advances', { staffId: r, amount: 20000 }));
    const { day } = (await env.DB.prepare(`SELECT business_day AS day FROM cash_outs`).first<{ day: string }>())!;
    // Closed counting ₱3,000 short of the ₱10,000 expected after the advance.
    await env.DB.prepare(`UPDATE business_days SET closed_at = '2026-01-01T12:00:00Z', expected_cash = 1000000, counted_cash = 700000, variance = -300000 WHERE date = ?`).bind(day).run();
    expect((await admin.post(`/cash-advances/${id}/not-from-shop`, { reason: 'Already counted short' })).status).toBe(200);
    const d = (await env.DB.prepare(`SELECT expected_cash AS e, variance AS v FROM business_days WHERE date = ?`).bind(day).first<{ e: number; v: number }>())!;
    expect(d).toEqual({ e: 1020000, v: -320000 });
  });

  it('lets the Super Admin write off what someone owes, with the reason, even after they leave', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const r = await newStaff(admin, { kind: 'receptionist', dailyRate: 69200 });
    expect((await admin.send('PUT', '/cash-advances/opening', { staffId: r, amount: 500000 })).status).toBe(200);
    await env.DB.prepare(`UPDATE staff SET active = 0 WHERE id = ?`).bind(r).run();

    expect((await desk.post('/cash-advances/write-off', { staffId: r, amount: 100000, reason: 'Left the job' })).status).toBe(403);
    expect((await admin.post('/cash-advances/write-off', { staffId: r, amount: 100000, reason: '' })).status).toBe(400);
    expect(await json(await admin.post('/cash-advances/write-off', { staffId: r, amount: 500001, reason: 'Left the job' }))).toMatchObject({ error: 'more_than_owed' });
    expect((await admin.post('/cash-advances/write-off', { staffId: r, amount: 200000, reason: 'Left the job' })).status).toBe(201);
    expect(await owes(admin, r)).toBe(300000);

    const { ledger } = await json<{ ledger: { entry: string; amount: number; note: string | null }[] }>(await admin.get(`/cash-advances?staffId=${r}`));
    expect(ledger).toContainEqual(expect.objectContaining({ entry: 'write_off', amount: 200000, note: 'Left the job' }));
    // Still listed while owing, marked as gone.
    const { balances } = await json<{ balances: { staffId: string; balance: number; active: boolean }[] }>(await admin.get('/cash-advances/balances'));
    expect(balances.find((b) => b.staffId === r)).toMatchObject({ balance: 300000, active: false });

    expect((await admin.post('/cash-advances/write-off', { staffId: r, amount: 300000, reason: 'Left the job' })).status).toBe(201);
    expect(await owes(admin, r)).toBe(0);
  });
});

describe('Receptionist days not paid, and Final pay', () => {
  type Day = { date: string; worked: boolean; total: number; notPaid?: string };
  const payslip = async (c: Client, id: string) => json<{ payroll: Payroll & { days: Day[] } }>(await c.get(`/payrolls/${id}`));

  it('lets the Super Admin leave a day of a draft unpaid, with the reason, kept when the week is generated again', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const r = await newStaff(admin, { kind: 'receptionist', dailyRate: 69200 });
    const [, mon, tue] = lastDays();
    await punched(r, mon!, '14:00', '23:00');
    await punched(r, tue!, '14:00', '18:00'); // a few hours only
    await admin.post(`/payroll/weeks/${last().start}/generate`, { kind: 'receptionist' });
    const p = mine(await weekOf(admin), r);
    const full = p.gross;

    expect((await desk.send('PUT', `/payrolls/${p.id}/unpaid-days/${tue}`, { reason: 'Came in for an hour only' })).status).toBe(404);
    expect((await admin.send('PUT', `/payrolls/${p.id}/unpaid-days/${tue}`, { reason: '' })).status).toBe(400);
    expect((await admin.send('PUT', `/payrolls/${p.id}/unpaid-days/2020-01-01`, { reason: 'Came in for an hour only' })).status).toBe(422);
    expect((await admin.send('PUT', `/payrolls/${p.id}/unpaid-days/${tue}`, { reason: 'Came in for an hour only' })).status).toBe(200);

    let slip = await payslip(admin, p.id);
    expect(slip.payroll.gross).toBe(69200);
    expect(slip.payroll.gross).toBeLessThan(full);
    expect(slip.payroll.days.find((d) => d.date === tue)).toMatchObject({ worked: false, total: 0, notPaid: 'Came in for an hour only' });
    // The time record stays.
    expect((await env.DB.prepare(`SELECT count(*) AS n FROM dtr WHERE staff_id = ?`).bind(r).first<{ n: number }>())!.n).toBe(2);

    await admin.post(`/payroll/weeks/${last().start}/generate`, { kind: 'receptionist' });
    const again = mine(await weekOf(admin), r);
    expect(again.gross).toBe(69200);

    expect((await admin.send('DELETE', `/payrolls/${again.id}/unpaid-days/${tue}`)).status).toBe(200);
    slip = await payslip(admin, again.id);
    expect(slip.payroll.gross).toBe(full);
    expect(slip.payroll.days.find((d) => d.date === tue)!.notPaid).toBeUndefined();

    await admin.post(`/payrolls/${again.id}/approve`);
    expect(await json(await admin.send('PUT', `/payrolls/${again.id}/unpaid-days/${tue}`, { reason: 'Too late' }))).toMatchObject({ error: 'not_draft' });
  });

  it('pays a Receptionist who has left before the week is over, up to her last working day', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const r = await newStaff(admin, { kind: 'receptionist', dailyRate: 69200 });
    const week = payWeekOf(businessDayOf(new Date()));
    await punched(r, week.start, '14:00', '23:00');

    const final = (body: Record<string, unknown>) => admin.post(`/payroll/weeks/${week.start}/final-pay`, { staffId: r, lastDay: week.start, ...body });
    // Not offered, nor allowed, while she is still active.
    expect((await json<{ finalPay: unknown[] }>(await admin.get(`/payroll/weeks/${week.start}`))).finalPay).toEqual([]);
    expect(await json(await final({}))).toMatchObject({ error: 'still_active' });
    await env.DB.prepare(`UPDATE staff SET active = 0 WHERE id = ?`).bind(r).run();

    expect((await json<{ finalPay: { staffId: string }[] }>(await admin.get(`/payroll/weeks/${week.start}`))).finalPay).toEqual([expect.objectContaining({ staffId: r, lastWorked: week.start })]);
    expect((await json<{ finalPay?: unknown[] }>(await desk.get(`/payroll/weeks/${week.start}`))).finalPay ?? []).toEqual([]);
    expect((await desk.post(`/payroll/weeks/${week.start}/final-pay`, { staffId: r, lastDay: week.start })).status).toBe(403);
    expect((await final({ lastDay: week.end })).status).toBe(week.end > businessDayOf(new Date()) ? 422 : 201);
    // Normal generation still waits for the week to end.
    expect(await json(await admin.post(`/payroll/weeks/${week.start}/generate`, { kind: 'receptionist' }))).toMatchObject({ error: 'week_not_over' });

    const res = await final({});
    expect(res.status).toBe(201);
    const { id } = await json<{ id: string }>(res);
    const slip = await payslip(admin, id);
    expect(slip.payroll).toMatchObject({ status: 'draft', gross: 69200 * 1.3 });
    expect(slip.payroll.days.filter((d) => d.notPaid === 'After the last working day')).toHaveLength(6);

    expect((await admin.post(`/payrolls/${id}/approve`)).status).toBe(200);
    expect((await json<{ finalPay: unknown[] }>(await admin.get(`/payroll/weeks/${week.start}`))).finalPay).toEqual([]);
    expect(await json(await final({}))).toMatchObject({ error: 'not_draft' });
  });
});
