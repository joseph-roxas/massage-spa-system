import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { businessDayOf, REPORTS } from '@spa/domain';
import { loggedIn, PERSON, type Client } from './helpers';

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

type Report = { columns: { key: string }[]; rows: Record<string, string | number | null>[]; totals: Record<string, string | number | null> };
const today = () => businessDayOf(new Date());

let n = 0;
async function therapist(admin: Client): Promise<{ id: string; name: string }> {
  const name = `R${++n}-${crypto.randomUUID().slice(0, 4)}`;
  const { id } = await json<{ id: string }>(await admin.post('/settings/staff', { ...PERSON, firstName: name, lastName: 'Test', displayName: name, kind: 'therapist', therapistClass: 'regular' }));
  await admin.post(`/settings/staff/${id}/pin`, { pin: '1234' });
  await admin.post('/clock/punch', { staffId: id, pin: '1234', action: 'in' });
  return { id, name };
}

async function served(desk: Client, therapistId: string, serviceId = 'thai-60'): Promise<string> {
  const { id } = await json<{ id: string }>(await desk.post('/bookings', { kind: 'walk_in', serviceId }));
  const s = await json<{ room: { roomId: number; flexMode: string | null } }>(await desk.get(`/bookings/${id}/suggest`));
  await desk.post(`/bookings/${id}/start`, { therapistId, roomId: s.room.roomId, flexMode: s.room.flexMode, overrideReason: 'test picks the therapist' });
  await desk.post(`/bookings/${id}/done`);
  return id;
}

const report = async (c: Client, name: string, from = today(), to = today()) => c.get(`/reports/${name}?from=${from}&to=${to}`);

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`UPDATE dtr SET clock_out = ? WHERE clock_out IS NULL`).bind(new Date().toISOString()),
    env.DB.prepare(`UPDATE vouchers SET redeemed_sale_id = NULL`),
    env.DB.prepare(`DELETE FROM payments`),
    env.DB.prepare(`DELETE FROM sale_addons`),
    env.DB.prepare(`DELETE FROM sales`),
    env.DB.prepare(`DELETE FROM cash_outs`),
    env.DB.prepare(`DELETE FROM bookings`),
    env.DB.prepare(`DELETE FROM business_days`),
  ]);
});

describe('reports', () => {
  it('adds up a day of sales, per therapist and by FOC', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin);
    // Thai ₱500 paid cash; Thai ₱500 Senior → ₱400 by GCash.
    const b1 = await served(desk, t.id);
    expect((await desk.post('/sales', { bookingId: b1, payments: [{ method: 'cash', amount: 50000 }] })).status).toBe(201);
    const b2 = await served(desk, t.id);
    expect((await desk.post('/sales', { bookingId: b2, statutory: { kind: 'senior', idNumber: 'SC-1' }, payments: [{ method: 'gcash', amount: 40000, gcashRef: '123' }] })).status).toBe(201);
    await desk.post('/cash-outs', { category: 'petty_cash', amount: 10000, purpose: 'Rice' });

    // The Front Desk shows the Cash part of today's Sales on its own: GCash is not in the drawer.
    const board = await json<{ today: { sales: number; cash: number } }>(await desk.get('/front-desk'));
    expect(board.today).toMatchObject({ sales: 90000, cash: 50000 });

    const daily = (await json<{ report: Report }>(await report(desk, 'daily-sales'))).report;
    expect(daily.rows).toEqual([
      expect.objectContaining({ date: today(), guests: 2, discounts: 10000, services: 90000, totalSales: 90000, cash: 50000, gcash: 40000, paidOut: 0, handedOver: 0 }),
    ]);

    const people = (await json<{ report: Report }>(await report(admin, 'therapist-sales'))).report;
    expect(people.rows.find((r) => r.name === t.name)).toMatchObject({ days: 1, services: 2, regular: 100000, paid: 90000, commission: 30000, focs: 0 });
    // Ranked by sales at Regular Price, not Commission, so an LMT's higher rate doesn't lift them.
    const regulars = people.rows.map((r) => Number(r.regular));
    expect(regulars).toEqual([...regulars].sort((x, y) => y - x));

    const focs = (await json<{ report: Report }>(await report(admin, 'foc'))).report;
    expect(focs.rows).toEqual([expect.objectContaining({ group: 'Senior Citizen (20%)', count: 1, discount: 10000, paid: 40000 })]);

    const times = (await json<{ report: Report }>(await report(admin, 'service-times'))).report;
    expect(times.totals.total).toBe(2);

    const g = (await json<{ report: Report }>(await report(desk, 'guests'))).report;
    expect(g.rows[0]).toMatchObject({ guests: 2, walkIns: 2, scheduled: 0, senior: 1, pwd: 0 });
  });

  it('lists a Voucher used in Payments by its serial, without counting its money again', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin);
    expect((await admin.post('/vouchers/import', { serviceId: 'thai-60', numbers: '7101', state: 'unused' })).status).toBe(201);
    const { vouchers } = await json<{ vouchers: { serial: string }[] }>(await admin.get('/vouchers?q=7101'));
    const serial = vouchers[0]!.serial;
    expect((await desk.post('/sales', { bookingId: await served(desk, t.id), voucherSerial: serial, payments: [] })).status).toBe(201);
    expect((await desk.post('/sales', { bookingId: await served(desk, t.id), payments: [{ method: 'cash', amount: 50000 }] })).status).toBe(201);

    const payments = async (extra = '') => (await json<{ report: Report }>(await desk.get(`/reports/payments?from=${today()}&to=${today()}${extra}`))).report;
    const all = await payments();
    expect(all.rows).toHaveLength(2);
    expect(all.rows.find((r) => r.method === 'Voucher')).toMatchObject({ ref: serial, amount: null, cash: null, gcash: null });
    expect(all.totals).toMatchObject({ amount: 50000, cash: 50000, gcash: 0 });
    expect((await payments('&method=voucher')).rows).toEqual([expect.objectContaining({ ref: serial })]);
    expect((await payments('&method=cash')).rows).toEqual([expect.objectContaining({ method: 'Cash', ref: null })]);
  });

  it('counts a Senior or PWD once a day, however many Services they had', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin);
    for (const idNumber of ['sc-7', ' SC-7 ', 'SC-8']) {
      const b = await served(desk, t.id);
      await desk.post('/sales', { bookingId: b, statutory: { kind: 'senior', idNumber }, payments: [{ method: 'cash', amount: 40000 }] });
    }
    const b = await served(desk, t.id);
    await desk.post('/sales', { bookingId: b, statutory: { kind: 'pwd', idNumber: 'PWD-1' }, payments: [{ method: 'cash', amount: 40000 }] });
    const g = (await json<{ report: Report }>(await report(admin, 'guests'))).report;
    expect(g.rows[0]).toMatchObject({ guests: 4, senior: 2, pwd: 1 });
  });

  it('gives one Payroll line per person, for the Pay Weeks ending in the range', async () => {
    const admin = await loggedIn('super_admin');
    const t = await therapist(admin);
    const week = (id: string, start: string, status: string, gross: number, deferred = 0) =>
      env.DB.prepare(
        `INSERT INTO payrolls (id, week_start, staff_id, kind, status, gross, gov_sss, gov_phic, gov_pagibig, ca_deduction, gov_deferred, net, breakdown_json, generated_at) VALUES (?, ?, ?, 'therapist', ?, ?, 10000, 5000, 4000, 0, ?, ?, '[]', 'x')`,
      ).bind(id, start, t.id, status, gross, deferred, gross - 19000 + deferred);
    await env.DB.batch([
      week('pr-may', '2026-05-25', 'released', 300000), // ends May 31
      week('pr-jun1', '2026-06-01', 'released', 300000),
      week('pr-jun8', '2026-06-08', 'approved', 200000, 4000),
      week('pr-jun29', '2026-06-29', 'draft', 300000), // ends Jul 5
      env.DB.prepare(`INSERT INTO payroll_releases (id, payroll_id, amount, business_day, created_at) VALUES ('rel-1', 'pr-jun8', 50000, '2026-06-15', 'x')`),
    ]);
    const p = (await json<{ report: Report }>(await report(admin, 'payroll', '2026-06-01', '2026-06-30'))).report;
    expect(p.rows.filter((r) => r.name === t.name)).toEqual([
      expect.objectContaining({ kind: 'Therapist', weeks: 2, gross: 500000, sss: 20000, phic: 10000, pagibig: 8000, deferred: 4000, net: 466000, paid: 331000, unpaid: 135000 }),
    ]);
  });

  it('narrows Payroll to one person, and splits it by month when asked', async () => {
    const admin = await loggedIn('super_admin');
    const [a, b] = [await therapist(admin), await therapist(admin)];
    const week = (id: string, staffId: string, start: string, gross: number) =>
      env.DB.prepare(
        `INSERT INTO payrolls (id, week_start, staff_id, kind, status, gross, gov_sss, gov_phic, gov_pagibig, ca_deduction, net, breakdown_json, generated_at) VALUES (?, ?, ?, 'therapist', 'released', ?, 0, 0, 0, 0, ?, '[]', 'x')`,
      ).bind(id, start, staffId, gross, gross);
    await env.DB.batch([
      week('m-a-jul', a.id, '2026-07-06', 100000), // ends Jul 12
      week('m-a-aug1', a.id, '2026-07-27', 200000), // ends Aug 2
      week('m-a-aug2', a.id, '2026-08-03', 300000), // ends Aug 9
      week('m-b-aug', b.id, '2026-08-03', 400000),
    ]);
    const get = async (q: string) => (await json<{ report: Report }>(await admin.get(`/reports/payroll?from=2026-07-01&to=2026-08-31${q}`))).report;

    const one = await get(`&staff=${a.id}`);
    expect(one.rows).toEqual([expect.objectContaining({ name: a.name, weeks: 3, gross: 600000 })]);

    const monthly = await get(`&staff=${a.id}&by=month`);
    expect(monthly.columns[0]!.key).toBe('month');
    expect(monthly.rows.map((r) => [r.month, r.weeks, r.gross])).toEqual([
      ['July 2026', 1, 100000],
      ['August 2026', 2, 500000],
    ]);

    // Everyone by month: a subtotal after each month.
    const all = await get('&by=month');
    const mine = all.rows.filter((r) => r.name === a.name || r.name === b.name || r.rowKind === 'subtotal');
    expect(mine.map((r) => (r.rowKind === 'subtotal' ? 'subtotal' : r.month))).toEqual(['July 2026', 'subtotal', 'August 2026', 'August 2026', 'subtotal']);
    expect(mine.filter((r) => r.month === 'August 2026').map((r) => r.gross).sort()).toEqual([400000, 500000]);
  });

  it('gives the Receptionist any dates, but only the reports meant for the desk', async () => {
    const desk = await loggedIn('receptionist');
    expect((await report(desk, 'daily-sales')).status).toBe(200);
    expect((await report(desk, 'daily-sales', '2026-01-01', today())).status).toBe(200);
    expect((await report(desk, 'therapist-detail', '2026-01-01', today())).status).toBe(200);
    expect((await report(desk, 'therapist-changes', '2026-01-01', today())).status).toBe(200);
    expect((await report(desk, 'therapist-sales')).status).toBe(403);
    expect((await report(desk, 'expenses')).status).toBe(403);
  });

  it('runs every report for the Super Admin over a range, and refuses bad ranges', async () => {
    const admin = await loggedIn('super_admin');
    for (const name of REPORTS) expect((await report(admin, name, '2026-01-01', today())).status, name).toBe(200);
    expect((await report(admin, 'daily-sales', today(), '2026-01-01')).status).toBe(400);
    expect((await report(admin, 'daily-sales', '2020-01-01', today())).status).toBe(400);
    expect((await report(admin, 'nope')).status).toBe(404);
  });
});

describe('Minimum wage what-if', () => {
  type WhatIf = Report & { summary?: { label: string; value: string | number }[]; insights?: { title: string; lead?: string }[] };
  const whatIf = async (c: Client, q: string) => (await json<{ report: WhatIf }>(await c.get(`/reports/minimum-wage?${q}`))).report;

  it('tops up each slow day, leaves good days alone, and takes past weeks as a whole', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin);
    const now = new Date().toISOString();
    const dtrRow = (day: string, relief = 0) =>
      env.DB.prepare(`INSERT INTO dtr (id, staff_id, business_day, clock_in, clock_out, source, created_at, is_relief) VALUES (?, ?, ?, ?, ?, 'pin', ?, ?)`).bind(crypto.randomUUID(), t.id, day, `${day}T06:00:00.000Z`, `${day}T15:00:00.000Z`, now, relief);
    const saved = await env.DB.prepare(`SELECT value_json FROM pay_rules WHERE key = 'go_live_date'`).first<{ value_json: string }>();
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO pay_rules (key, value_json, updated_at) VALUES ('go_live_date', '"2025-03-03"', ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json`).bind(now),
      dtrRow('2025-03-04'), // no guests at all
      dtrRow('2025-03-05', 1), // a Relief Shift, already paid the minimum
      dtrRow('2025-03-06'),
      env.DB.prepare(`INSERT INTO past_therapist_weeks (id, week_start, staff_id, gross, days_worked, net, created_at) VALUES (?, '2025-02-10', ?, 200000, 5, 200000, ?)`).bind(crypto.randomUUID(), t.id, now),
    ]);
    // Mar 6: ₱900 of Commission, above the minimum.
    const b = await served(desk, t.id);
    await desk.post('/sales', { bookingId: b, payments: [{ method: 'cash', amount: 50000 }] });
    await env.DB.prepare(`UPDATE sales SET business_day = '2025-03-06', commission_amount = 90000 WHERE booking_id = ?`).bind(b).run();

    const live = await whatIf(admin, `from=2025-03-03&to=2025-03-31&wage=60000&staff=${t.id}`);
    expect(live.rows).toEqual([expect.objectContaining({ name: t.name, days: 2, commission: 90000, average: 45000, topUp: 60000, total: 150000, weekly: 0 })]);

    // 5 days at ₱600 is ₱3,000; the week earned ₱2,000.
    const all = await whatIf(admin, `from=2025-02-01&to=2025-03-31&wage=60000&staff=${t.id}&by=month`);
    expect(all.rows.map((r) => [r.name, r.days, r.topUp, r.weekly])).toEqual([
      ['February 2025', 5, 100000, 5],
      ['March 2025', 2, 60000, 0],
    ]);
    expect(all.totals).toMatchObject({ days: 7, commission: 290000, topUp: 160000, total: 450000 });

    // The whole shop also shows what is left of the profit.
    const shop = await whatIf(admin, 'from=2025-03-03&to=2025-03-31&wage=60000');
    const figure = (label: string) => Number(shop.summary!.find((f) => f.label === label)!.value);
    expect(figure('Profit after the top-up')).toBe(figure('Profit now') - Number(shop.totals.topUp));

    // Explained in plain words: one Therapist, then the whole shop.
    expect(live.insights![0]!.lead).toBe(`${t.name} earned ₱450 a day on average over 2 days. Guaranteeing ₱600 would have added ₱600.`);
    expect(shop.insights!.map((i) => i.title)).toEqual(expect.arrayContaining(['In short', 'What to do next', 'Check these before deciding']));

    expect((await desk.get('/reports/minimum-wage?from=2025-03-03&to=2025-03-31')).status).toBe(403);
    await env.DB.batch([
      saved
        ? env.DB.prepare(`UPDATE pay_rules SET value_json = ? WHERE key = 'go_live_date'`).bind(saved.value_json)
        : env.DB.prepare(`DELETE FROM pay_rules WHERE key = 'go_live_date'`),
      env.DB.prepare(`DELETE FROM past_therapist_weeks WHERE staff_id = ?`).bind(t.id),
    ]);
  });
});
