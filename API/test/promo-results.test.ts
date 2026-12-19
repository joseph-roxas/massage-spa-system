import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { businessDayOf, lastCompletedPayWeek, weekdayOf, type Report } from '@spa/domain';
import { loggedIn, PERSON, type Client } from './helpers';

const json = async <T>(res: Response): Promise<T> => (await res.json()) as T;
const addDays = (day: string, by: number) => new Date(Date.parse(`${day}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);
const today = () => businessDayOf(new Date());
const at = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00+08:00`).toISOString();

let k = 0;
async function therapist(admin: Client) {
  const name = `P${++k}`;
  const { id } = await json<{ id: string }>(await admin.post('/settings/staff', { ...PERSON, firstName: name, lastName: 'Test', displayName: name, kind: 'therapist', therapistClass: 'regular' }));
  return id;
}

const terms = { name: 'Slow hours', serviceId: 'swedish-60', percentBp: 1000, startTime: '14:00', endTime: '18:00', active: true };
const addPromo = async (admin: Client, p: Record<string, unknown>) => (await json<{ id: string }>(await admin.post('/catalogue/promos', { ...terms, ...p }))).id;

/** A Swedish (₱500, Commission ₱150) on a past day, at full price or ₱50 off with a Promo. */
function sale(day: string, staffId: string, time: string, promo?: string) {
  const [bookingId, saleId] = [crypto.randomUUID(), crypto.randomUUID()];
  const due = promo ? 45000 : 50000;
  return [
    env.DB.prepare(`INSERT INTO bookings (id, business_day, kind, status, service_id, duration_min, therapist_id, room_id, started_at, done_at, created_at) VALUES (?, ?, 'walk_in', 'done', 'swedish-60', 60, ?, 1, ?, ?, ?)`).bind(bookingId, day, staffId, at(day, time), at(day, '22:00'), at(day, time)),
    env.DB.prepare(
      `INSERT INTO sales (id, booking_id, business_day, service_id, therapist_id, regular_price, discount_type, discount_ref, discount_bp, discount_amount, service_amount, amount_due, commission_bp, commission_amount, created_at) VALUES (?, ?, ?, 'swedish-60', ?, 50000, ?, ?, ?, ?, ?, ?, 3000, 15000, ?)`,
    ).bind(saleId, bookingId, day, staffId, promo ? 'promo' : 'none', promo ?? null, promo ? 1000 : 0, 50000 - due, due, due, at(day, '22:00')),
  ];
}
const summaryDay = (day: string, guests: number) =>
  env.DB.prepare(`INSERT INTO daily_summaries (date, cash, commission, guests, therapists, updated_at) VALUES (?, ?, ?, ?, 2, ?)`).bind(day, guests * 50000, guests * 15000, guests, at(day, '23:00'));

beforeEach(async () => {
  await env.DB.batch(['payments', 'sale_addons', 'sales', 'bookings', 'daily_summaries', 'business_days', 'holidays', 'promos'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
});

describe('Promo weekdays and runs', () => {
  it('runs every day unless days are chosen, and keeps them when an edit leaves them out', async () => {
    const admin = await loggedIn('super_admin');
    const dates = { validFrom: today(), validTo: addDays(today(), 30) };
    const every = await addPromo(admin, dates);
    const some = await addPromo(admin, { ...dates, weekdays: [4, 2, 3, 2] });
    const days = async () => new Map((await json<{ promos: { id: string; weekdays: number[] }[] }>(await admin.get('/catalogue/promos'))).promos.map((p) => [p.id, p.weekdays]));
    expect((await days()).get(every)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect((await days()).get(some)).toEqual([2, 3, 4]);
    expect((await admin.send('PUT', `/catalogue/promos/${some}`, { ...terms, ...dates, name: 'Renamed' })).status).toBe(200);
    expect((await days()).get(some)).toEqual([2, 3, 4]);
    expect((await admin.post('/catalogue/promos', { ...terms, ...dates, weekdays: [] })).status).toBe(400);
    expect((await admin.post('/catalogue/promos', { ...terms, ...dates, weekdays: [7] })).status).toBe(400);
  });

  it('fixes the first day and weekdays once used, and the last day once the run is over', async () => {
    const admin = await loggedIn('super_admin');
    const staffId = await therapist(admin);
    const from = addDays(today(), -10);
    const used = addDays(today(), -3);
    const body = { ...terms, validFrom: from, validTo: addDays(today(), 10) };
    const id = await addPromo(admin, body);
    const put = async (change: Record<string, unknown>) => admin.send('PUT', `/catalogue/promos/${id}`, { ...body, ...change });
    expect((await put({ validFrom: addDays(from, -1) })).status).toBe(200);
    expect((await put({})).status).toBe(200);
    await env.DB.batch(sale(used, staffId, '15:00', id));

    expect(await json(await put({ validFrom: addDays(from, 1) }))).toMatchObject({ error: 'promo_used' });
    expect(await json(await put({ weekdays: [2] }))).toMatchObject({ error: 'promo_used' });
    expect(await json(await put({ validTo: addDays(used, -1) }))).toMatchObject({ error: 'promo_used' });
    // Longer or shorter is fine while it runs.
    expect((await put({ validTo: addDays(today(), 20) })).status).toBe(200);
    expect((await put({ validTo: used })).status).toBe(200);
    // Now it is over.
    expect(await json(await put({ validTo: addDays(today(), 20) }))).toMatchObject({ error: 'promo_used' });
    expect((await put({ validTo: used, name: 'Slow hours 1', active: false })).status).toBe(200);
  });
});

describe('Promo results', () => {
  type Result = Report & { insights: { title: string; lead?: string; points?: string[]; table?: { rows: string[][] } }[] };
  const results = async (c: Client, from: string, to = today()) => (await json<{ report: Result }>(await c.get(`/reports/promo-results?from=${from}&to=${to}`))).report;

  it('compares a run with the weeks before it and says whether it paid', async () => {
    const admin = await loggedIn('super_admin');
    const staffId = await therapist(admin);
    const from = addDays(today(), -28);
    // A steady 2 Guests a day for 20 weeks, then 3 a day for the 4 weeks of the run, one of them with the Promo.
    await env.DB.batch(Array.from({ length: 140 }, (_, i) => summaryDay(addDays(from, -1 - i), 2)));
    const id = await addPromo(admin, { validFrom: from, validTo: addDays(today(), -1) });
    for (let i = 0; i < 28; i++) {
      const day = addDays(from, i);
      await env.DB.batch([...sale(day, staffId, '15:00', id), ...sale(day, staffId, '16:00'), ...sale(day, staffId, '20:00')]);
    }
    // Today isn't finished, so it isn't counted.
    await env.DB.batch(sale(today(), staffId, '15:00', id));

    const report = await results(admin, from);
    expect(report.rows).toEqual([expect.objectContaining({ name: 'Slow hours', terms: '10% off Swedish Massage, 2:00pm to 6:00pm, every day', days: 28, used: 28, discounts: 140000, guests: '3.0', normal: '2.0 (+50%)', verdict: 'Worth it' })]);
    const [run] = report.insights;
    // 28 more Guests, each leaving ₱350 after Commission, against 28 Discounts of ₱50.
    expect(run!.lead).toBe('Worth it. About 1.0 more guests came each day than normal (+50%). They brought in about ₱9,800 after commission, more than the ₱1,400 of discounts.');
    // Two of the three started in its hours; the weeks before have no times.
    expect(run!.table!.rows[2]!.slice(0, 4)).toEqual(['Guests in its hours', '2.0', '—', '—']);

    // A run outside the dates isn't listed, and only the Super Admin sees the report.
    expect((await results(admin, addDays(from, -100), addDays(from, -50))).rows).toEqual([]);
    const desk = await loggedIn('receptionist');
    expect((await desk.get(`/reports/promo-results?from=${from}&to=${today()}`)).status).toBe(403);
  });

  it('counts only its weekdays, compares its hours once there are times, and holds back on a short run', async () => {
    const admin = await loggedIn('super_admin');
    const staffId = await therapist(admin);
    const from = addDays(today(), -14);
    const weekday = weekdayOf(from);
    const id = await addPromo(admin, { validFrom: from, validTo: addDays(today(), 30), weekdays: [weekday] });
    for (let i = -28; i < 14; i++) {
      const day = addDays(from, i);
      await env.DB.batch(i >= 0 && weekdayOf(day) === weekday ? [...sale(day, staffId, '15:00', id), ...sale(day, staffId, '16:00')] : sale(day, staffId, '15:00'));
    }
    const report = await results(admin, from);
    expect(report.rows[0]).toMatchObject({ days: 2, used: 2, guests: '2.0', normal: '1.0 (+100%)', verdict: 'Too early to tell' });
    expect(report.insights[0]!.lead).toBe('Too early to tell: it has 2 days of results and needs at least 14.');
    expect(report.insights[0]!.table!.rows[2]!.slice(0, 4)).toEqual(['Guests in its hours', '2.0', '1.0', '+100%']);
  });
});

describe('Therapists’ pay on the Cash summary', () => {
  it('shows the week’s net pay by who got it', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    type Summary = { salesCash: number; seesPay: boolean; payrollReleased: boolean; payProgress: Record<string, unknown> | null };
    const summary = async (c: Client) => json<Summary>(await c.get('/cash/summary'));
    expect(await summary(desk)).toMatchObject({ seesPay: true, payProgress: null });

    const week = lastCompletedPayWeek(today(), 'therapist').start;
    const now = new Date().toISOString();
    const pay = async (status: string, net: number, parts: number[]) => {
      const [id, staffId] = [crypto.randomUUID(), await therapist(admin)];
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO payrolls (id, week_start, staff_id, kind, status, gross, gov_sss, gov_phic, gov_pagibig, ca_deduction, net, breakdown_json, generated_at) VALUES (?, ?, ?, 'therapist', ?, ?, 0, 0, 0, 0, ?, '[]', ?)`).bind(id, week, staffId, status, net, net, now),
        ...parts.map((amount) => env.DB.prepare(`INSERT INTO payroll_releases (id, payroll_id, amount, business_day, created_at) VALUES (?, ?, ?, ?, ?)`).bind(crypto.randomUUID(), id, amount, today(), now)),
      ]);
    };
    await pay('released', 200000, [50000, 150000]);
    await pay('released', 100000, []); // released before parts were recorded
    await pay('approved', 300000, [100000]);
    await pay('draft', 150000, []);

    const seen = await summary(desk);
    expect(seen.payProgress).toEqual({
      net: { count: 4, amount: 750000 },
      full: { count: 2, amount: 300000 },
      part: { count: 1, amount: 100000, of: 300000 },
      unpaid: { count: 1, amount: 150000 },
      drafts: 1,
      needed: 350000,
      short: 350000 - Math.max(0, seen.salesCash),
    });
  });
});
