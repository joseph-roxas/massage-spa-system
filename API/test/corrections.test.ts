import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { businessDayOf, payWeekOf } from '@spa/domain';
import { loggedIn, PERSON, type Client } from './helpers';

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

type Figures = { expectedCash: number; expectedGcash: number; countedCash: number | null; variance: number | null };
type Answer = {
  token: string;
  effect: {
    sale: { before: { amountDue: number; commissionAmount: number } | null; after: { discountType: string; amountDue: number; commissionAmount: number } | null } | null;
    move: { cash: number; gcash: number };
    day: { before: Figures; after: Figures } | null;
    onCall: { displayName: string; before: number; after: number } | null;
  };
};
type Owed = { owed: { staffId: string; day: string; amount: number }[] };

const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => businessDayOf(new Date());
const pastDay = () => addDays(today(), -3);
const at = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00+08:00`).toISOString();

let n = 0;
async function therapist(admin: Client, isOnCall = false) {
  const name = `K${++n}`;
  const { id } = await json<{ id: string }>(await admin.post('/settings/staff', { ...PERSON, firstName: name, lastName: 'Test', displayName: name, kind: 'therapist', therapistClass: 'regular', isOnCall }));
  return id;
}

/** A Swedish (1hr, ₱500, Commission ₱150) served at 3:00pm on a closed past day, by default at full price in cash. */
async function soldOn(day: string, staffId: string, options: { promo?: string; due?: number } = {}) {
  const [bookingId, saleId, paymentId] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  const due = options.due ?? 50000;
  await env.DB.batch([
    env.DB.prepare(`INSERT OR REPLACE INTO business_days (date, opened_at, closed_at, expected_cash, expected_gcash, counted_cash, variance) VALUES (?, ?, ?, ?, 0, ?, 0)`).bind(day, at(day, '14:00'), at(day, '23:30'), due, due),
    env.DB.prepare(`INSERT INTO bookings (id, business_day, kind, status, service_id, duration_min, therapist_id, room_id, started_at, done_at, created_at) VALUES (?, ?, 'walk_in', 'done', 'swedish-60', 60, ?, 1, ?, ?, ?)`).bind(bookingId, day, staffId, at(day, '15:00'), at(day, '16:00'), at(day, '15:00')),
    env.DB.prepare(
      `INSERT INTO sales (id, booking_id, business_day, service_id, therapist_id, regular_price, discount_type, discount_ref, discount_bp, discount_amount, service_amount, amount_due, commission_bp, commission_amount, created_at) VALUES (?, ?, ?, 'swedish-60', ?, 50000, ?, ?, ?, ?, ?, ?, 3000, 15000, ?)`,
    ).bind(saleId, bookingId, day, staffId, options.promo ? 'promo' : 'none', options.promo ?? null, options.promo ? 1000 : 0, 50000 - due, due, due, at(day, '16:00')),
    env.DB.prepare(`INSERT INTO payments (id, sale_id, business_day, method, amount, created_at) VALUES (?, ?, ?, 'cash', ?, ?)`).bind(paymentId, saleId, day, due, at(day, '16:00')),
  ]);
  return { bookingId, saleId, paymentId };
}
const paidAtClose = (day: string, staffId: string, amount: number) =>
  env.DB.prepare(`INSERT INTO cash_outs (id, business_day, category, amount, purpose, staff_id, created_at) VALUES (?, ?, 'on_call_commission', ?, 'On-call pay', ?, ?)`).bind(crypto.randomUUID(), day, amount, staffId, at(day, '23:30')).run();

const saleRow = (id: string) => env.DB.prepare(`SELECT discount_type, discount_bp, amount_due, commission_amount FROM sales WHERE id = ?`).bind(id).first();
const dayRow = (day: string) => env.DB.prepare(`SELECT expected_cash, counted_cash, variance FROM business_days WHERE date = ?`).bind(day).first();

beforeEach(async () => {
  await env.DB.batch(
    ['voucher_payments', 'payments', 'sale_addons', 'sales', 'on_call_differences', 'cash_outs', 'payroll_releases', 'cash_transfers', 'business_days', 'bookings'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
});

describe('A corrected Sale that was sold with a Promo', () => {
  const promo = async (admin: Client) => {
    const day = pastDay();
    const { id } = await json<{ id: string }>(await admin.post('/catalogue/promos', { name: 'Test hours', serviceId: 'swedish-60', percentBp: 1000, startTime: '14:00', endTime: '18:00', validFrom: day, validTo: day, active: true }));
    return id;
  };

  it('keeps the Promo and percentage it was sold with, after the Promo is re-dated and switched off', async () => {
    const admin = await loggedIn('super_admin');
    const id = await promo(admin);
    const day = pastDay();
    const { bookingId, saleId } = await soldOn(day, await therapist(admin), { promo: id, due: 45000 });
    await env.DB.prepare(`UPDATE promos SET valid_from = '2027-06-01', valid_to = '2027-06-30', active = 0, percent_bp = 2500 WHERE id = ?`).bind(id).run();
    // Nothing else runs on that Service either way.
    await env.DB.prepare(`UPDATE promos SET active = 0 WHERE id = 'happy-hours'`).run();

    expect((await admin.post('/sales/correct-start', { bookingId, startedAt: at(day, '15:10'), reason: 'Started later' })).status).toBe(200);
    expect(await saleRow(saleId)).toEqual({ discount_type: 'promo', discount_bp: 1000, amount_due: 45000, commission_amount: 15000 });
    expect(await dayRow(day)).toEqual({ expected_cash: 45000, counted_cash: 45000, variance: 0 });

    // Past the Promo's hours it no longer qualifies.
    expect((await admin.post('/sales/correct-start', { bookingId, startedAt: at(day, '19:00'), reason: 'Started at 7' })).status).toBe(200);
    expect(await saleRow(saleId)).toMatchObject({ discount_type: 'none', amount_due: 50000 });
    expect(await dayRow(day)).toEqual({ expected_cash: 50000, counted_cash: 45000, variance: -5000 });
    await env.DB.prepare(`UPDATE promos SET active = 1 WHERE id = 'happy-hours'`).run();
  });

  it('keeps the Promo’s service, discount and hours fixed once it has a Sale', async () => {
    const admin = await loggedIn('super_admin');
    const id = await promo(admin);
    const day = pastDay();
    const body = { name: 'Test hours', serviceId: 'swedish-60', percentBp: 1000, startTime: '14:00', endTime: '18:00', validFrom: day, validTo: day, active: true };
    const used = async () => (await json<{ promos: { id: string; used: boolean }[] }>(await admin.get('/catalogue/promos'))).promos.find((p) => p.id === id)?.used;
    expect(await used()).toBe(false);
    expect((await admin.send('PUT', `/catalogue/promos/${id}`, { ...body, startTime: '13:00' })).status).toBe(200);
    expect((await admin.send('PUT', `/catalogue/promos/${id}`, body)).status).toBe(200);

    await soldOn(day, await therapist(admin), { promo: id, due: 45000 });
    expect(await used()).toBe(true);
    for (const change of [{ startTime: '13:00' }, { endTime: '19:00' }, { percentBp: 1500 }, { serviceId: 'thai-60' }]) {
      expect(await json(await admin.send('PUT', `/catalogue/promos/${id}`, { ...body, ...change }))).toMatchObject({ error: 'promo_used' });
    }
    expect((await admin.send('PUT', `/catalogue/promos/${id}`, { ...body, name: 'Renamed', validTo: addDays(day, 30), active: false })).status).toBe(200);
  });
});

describe('On-call pay after a correction', () => {
  const toAroma = (bookingId: string) => ({ bookingId, serviceId: 'aroma-90', reason: 'Was really the 90-minute Aroma' });

  it('keeps what Day Close paid and lets the desk pay the difference from today, apart from today’s pay', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin, true);
    const day = pastDay();
    const { bookingId, saleId } = await soldOn(day, t);
    await paidAtClose(day, t, 15000);

    // A preview shows it all and writes nothing.
    const preview = await json<Answer>(await admin.post('/sales/correct-service', { ...toAroma(bookingId), reason: undefined, preview: true }));
    expect(preview.effect).toMatchObject({ move: { cash: 20000, gcash: 0 }, sale: { before: { amountDue: 50000, commissionAmount: 15000 }, after: { amountDue: 70000, commissionAmount: 19500 } }, day: { after: { expectedCash: 70000, countedCash: 50000, variance: -20000 } }, onCall: { before: 0, after: 4500 } });
    expect(await saleRow(saleId)).toMatchObject({ amount_due: 50000 });
    expect(await dayRow(day)).toMatchObject({ expected_cash: 50000 });
    expect(await json<Owed>(await desk.get('/on-call-pay'))).toEqual({ owed: [] });

    expect((await admin.post('/sales/correct-service', { ...toAroma(bookingId), previewed: preview.token })).status).toBe(200);
    expect(await dayRow(day)).toEqual({ expected_cash: 70000, counted_cash: 50000, variance: -20000 });
    const { owed } = await json<Owed>(await desk.get('/on-call-pay'));
    expect(owed).toEqual([expect.objectContaining({ staffId: t, day, amount: 4500 })]);

    // Today: the same Therapist served a Guest too (Commission ₱150).
    const now = today();
    const live = await soldOn(now, t);
    await env.DB.prepare(`UPDATE business_days SET closed_at = NULL, expected_cash = NULL, counted_cash = NULL, variance = NULL WHERE date = ?`).bind(now).run();
    expect(live.saleId).toBeTruthy();
    expect(await json(await desk.post('/on-call-pay', { staffId: t, day, amount: 9999 }))).toMatchObject({ error: 'amount_changed' });
    const { id } = await json<{ id: string }>(await desk.post('/on-call-pay', { staffId: t, day, amount: 4500 }));
    expect(await json(await desk.post('/on-call-pay', { staffId: t, day, amount: 4500 }))).toMatchObject({ error: 'nothing_owed' });
    type Close = { owed: { staffId: string; amount: number }[]; totals: { expectedCash: number } };
    const close = await json<Close>(await desk.get(`/days/${now}/close-preview`));
    expect(close.owed).toEqual([expect.objectContaining({ staffId: t, amount: 15000 })]);
    // ₱500 carried in, ₱500 today, less ₱45 for the earlier day and ₱150 for today.
    expect(close.totals.expectedCash).toBe(50000 + 50000 - 4500 - 15000);
    // What Day Close paid that day is untouched.
    expect(await env.DB.prepare(`SELECT sum(amount) AS s FROM cash_outs WHERE business_day = ?`).bind(day).first()).toEqual({ s: 15000 });

    // Pressed by mistake: removed while today is open, it is owed again.
    expect((await desk.send('DELETE', `/cash-outs/${id}`)).status).toBe(200);
    expect((await json<Owed>(await desk.get('/on-call-pay'))).owed).toEqual([expect.objectContaining({ amount: 4500 })]);
  });

  it('shows an overpayment but never collects it, and nets a later correction against it', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin, true);
    const day = pastDay();
    const { bookingId } = await soldOn(day, t);
    await paidAtClose(day, t, 15000);
    const down = await json<Answer>(await admin.post('/sales/correct-service', { bookingId, serviceId: 'foot-30', reason: 'Was a short foot massage' }));
    expect(down.effect.onCall!.after).toBeLessThan(0);
    expect((await json<Owed>(await desk.get('/on-call-pay'))).owed).toEqual([]);
    const up = await json<Answer>(await admin.post('/sales/correct-service', toAroma(bookingId)));
    expect(up.effect.onCall!.after).toBe(4500);
  });

  it('is paid by Day Close instead when the day is reopened and closed again', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin, true);
    const day = pastDay();
    const { bookingId } = await soldOn(day, t);
    await paidAtClose(day, t, 15000);
    await admin.post('/sales/correct-service', toAroma(bookingId));
    expect((await admin.post(`/days/${day}/reopen`, { reason: 'Fix it' })).status).toBe(200);
    expect((await json<Owed>(await desk.get('/on-call-pay'))).owed).toEqual([]);
    expect(await json(await desk.post('/on-call-pay', { staffId: t, day, amount: 4500 }))).toMatchObject({ error: 'day_open' });
    const closed = await json<{ onCallPaid: { amount: number }[] }>(await admin.post(`/days/${day}/close`, { countedCash: 50500 }));
    expect(closed.onCallPaid).toEqual([expect.objectContaining({ amount: 4500 })]);
    expect((await json<Owed>(await desk.get('/on-call-pay'))).owed).toEqual([]);
  });

  it('is left alone for a Therapist on weekly Payroll', async () => {
    const admin = await loggedIn('super_admin');
    const { bookingId } = await soldOn(pastDay(), await therapist(admin));
    const { effect } = await json<Answer>(await admin.post('/sales/correct-service', toAroma(bookingId)));
    expect(effect.onCall).toBeNull();
  });
});

describe('Saving what the preview showed', () => {
  it('refuses when the day has changed since the preview', async () => {
    const admin = await loggedIn('super_admin');
    const day = pastDay();
    const { bookingId, saleId } = await soldOn(day, await therapist(admin));
    const body = { bookingId, serviceId: 'aroma-90', reason: 'Was really the Aroma' };
    const { token } = await json<Answer>(await admin.post('/sales/correct-service', { ...body, preview: true }));
    expect((await admin.post(`/days/${day}/counted`, { countedCash: 60000, reason: 'Recount' })).status).toBe(200);
    expect(await json(await admin.post('/sales/correct-service', { ...body, previewed: token }))).toMatchObject({ error: 'preview_stale' });
    expect(await saleRow(saleId)).toMatchObject({ amount_due: 50000 });
    const again = await json<Answer>(await admin.post('/sales/correct-service', { ...body, preview: true }));
    expect((await admin.post('/sales/correct-service', { ...body, previewed: again.token })).status).toBe(200);
  });

  it('corrects both lines of a split payment at once', async () => {
    const admin = await loggedIn('super_admin');
    const day = pastDay();
    const { saleId, paymentId } = await soldOn(day, await therapist(admin));
    const second = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(`UPDATE payments SET amount = 30000 WHERE id = ?`).bind(paymentId),
      env.DB.prepare(`INSERT INTO payments (id, sale_id, business_day, method, amount, gcash_ref, created_at) VALUES (?, ?, ?, 'gcash', 20000, 'R1', ?)`).bind(second, saleId, day, at(day, '16:01')),
    ]);
    const lines = [
      { paymentId, method: 'gcash' },
      { paymentId: second, method: 'cash' },
    ];
    const preview = await json<Answer>(await admin.post('/sales/correct-payment', { kind: 'sale', lines, preview: true }));
    expect(preview.effect.move).toEqual({ cash: -10000, gcash: 10000 });
    // The reference is needed to save, not to look; and nothing is half saved.
    expect((await admin.post('/sales/correct-payment', { kind: 'sale', lines: [lines[1], lines[0]], reason: 'Swapped' })).status).toBe(400);
    expect(await dayRow(day)).toMatchObject({ expected_cash: 50000 });
    expect((await admin.post('/sales/correct-payment', { kind: 'sale', lines: [{ ...lines[0], gcashRef: 'R2' }, lines[1]], reason: 'Swapped', previewed: preview.token })).status).toBe(200);
    expect(await dayRow(day)).toEqual({ expected_cash: 40000, counted_cash: 50000, variance: 10000 });
    const { corrections } = await json<{ corrections: { label: string; reason: string }[] }>(await admin.get(`/sales/day-detail?day=${day}`));
    expect(corrections.filter((x) => x.label === 'Payment method corrected' && x.reason === 'Swapped')).toHaveLength(2);
  });

  it('previews a handover removal without removing it', async () => {
    const admin = await loggedIn('super_admin');
    const day = pastDay();
    await soldOn(day, await therapist(admin));
    const id = crypto.randomUUID();
    await env.DB.prepare(`INSERT INTO cash_transfers (id, kind, amount, business_day, created_at) VALUES (?, 'handover', 20000, ?, ?)`).bind(id, day, at(day, '22:00')).run();
    const { effect, token } = await json<Answer>(await admin.post(`/cash/handovers/${id}/remove`, { preview: true }));
    expect(effect).toMatchObject({ sale: null, onCall: null, day: { after: { expectedCash: 70000, countedCash: 50000, variance: -20000 } } });
    expect(await dayRow(day)).toMatchObject({ expected_cash: 50000 });
    expect((await admin.post(`/cash/handovers/${id}/remove`, { reason: 'No money given', previewed: token })).status).toBe(200);
    expect(await dayRow(day)).toEqual({ expected_cash: 70000, counted_cash: 50000, variance: -20000 });
  });
});

describe('A draft Payroll already generated', () => {
  it('takes in a corrected Commission, and an approved one still blocks it', async () => {
    const admin = await loggedIn('super_admin');
    const t = await therapist(admin);
    const week = payWeekOf(addDays(today(), -7), 'therapist');
    const day = addDays(week.start, 2);
    const { bookingId } = await soldOn(day, t);
    expect((await admin.post(`/payroll/weeks/${week.start}/generate`, { kind: 'therapist' })).status).toBe(200);
    const gross = () => env.DB.prepare(`SELECT gross FROM payrolls WHERE staff_id = ? AND week_start = ?`).bind(t, week.start).first();
    expect(await gross()).toEqual({ gross: 15000 });
    expect((await admin.post('/sales/correct-service', { bookingId, serviceId: 'aroma-90', reason: 'Was really the Aroma' })).status).toBe(200);
    expect(await gross()).toEqual({ gross: 19500 });
    await env.DB.prepare(`UPDATE payrolls SET status = 'approved' WHERE staff_id = ?`).bind(t).run();
    expect(await json(await admin.post('/sales/correct-service', { bookingId, serviceId: 'thai-60', reason: 'Changed again' }))).toMatchObject({ error: 'payroll_locked' });
  });
});
