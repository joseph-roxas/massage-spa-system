import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { businessDayOf, toManila } from '@spa/domain';
import { client, loggedIn, PERSON, seedUser, type Client } from './helpers';

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

type Quote = { regularPrice: number; discount: { type: string; amount: number }; serviceAmount: number; amountDue: number; focKind: string };
type Preview = {
  blockers: { bookingId: string; problem: string }[];
  owed: { staffId: string; amount: number }[];
  totals: { cashIn: number; gcashIn: number; cashOut: number; expectedCash: number; expectedGcash: number };
};

let n = 0;
async function therapist(admin: Client, opts: { isOnCall?: boolean } = {}): Promise<string> {
  const name = `S${++n}`;
  const { id } = await json<{ id: string }>(
    await admin.post('/settings/staff', { ...PERSON, firstName: name, lastName: 'Test', displayName: name, kind: 'therapist', therapistClass: 'regular', ...opts }),
  );
  await admin.post(`/settings/staff/${id}/pin`, { pin: '1234' });
  await admin.post('/clock/punch', { staffId: id, pin: '1234', action: 'in' });
  return id;
}

/** A walk-in served by `therapistId` and finished, ready for checkout. */
async function served(desk: Client, therapistId: string, serviceId = 'swedish-60'): Promise<string> {
  const { id } = await json<{ id: string }>(await desk.post('/bookings', { kind: 'walk_in', serviceId }));
  const s = await json<{ therapist: { staffId: string } | null; room: { roomId: number; flexMode: string | null } }>(await desk.get(`/bookings/${id}/suggest`));
  const start = await desk.post(`/bookings/${id}/start`, {
    therapistId,
    roomId: s.room.roomId,
    flexMode: s.room.flexMode,
    overrideReason: s.therapist?.staffId === therapistId ? undefined : 'test picks the therapist',
  });
  expect(start.status).toBe(200);
  expect((await desk.post(`/bookings/${id}/done`)).status).toBe(200);
  return id;
}

const today = () => businessDayOf(new Date());
const cash = (amount: number) => [{ method: 'cash', amount }];

beforeEach(async () => {
  // Each test runs a fresh Business Day. No Holidays: on one, or the day after, the Commission would be higher.
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM holidays`),
    env.DB.prepare(`UPDATE dtr SET clock_out = ? WHERE clock_out IS NULL`).bind(new Date().toISOString()),
    env.DB.prepare(`DELETE FROM voucher_payments`),
    env.DB.prepare(`UPDATE vouchers SET redeemed_sale_id = NULL`),
    env.DB.prepare(`DELETE FROM payments`),
    env.DB.prepare(`DELETE FROM sale_addons`),
    env.DB.prepare(`DELETE FROM sales`),
    env.DB.prepare(`DELETE FROM cash_outs`),
    env.DB.prepare(`DELETE FROM payroll_releases`),
    env.DB.prepare(`DELETE FROM cash_transfers`),
    env.DB.prepare(`DELETE FROM business_days`),
    env.DB.prepare(`DELETE FROM bookings`),
    env.DB.prepare(`DELETE FROM vouchers`),
    env.DB.prepare(`DELETE FROM voucher_endorsements`),
    env.DB.prepare(`DELETE FROM voucher_sales`),
  ]);
});

describe('checkout', () => {
  it('takes the Owner’s Set-aside off before Commission, and keeps it in the sale', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin);
    const booking = await served(desk, t, 'aroma-90');
    expect((await desk.post('/sales', { bookingId: booking, payments: cash(70000) })).status).toBe(201);
    const { sales } = await json<{ sales: { bookingId: string; amountDue: number; setAside: number; commissionAmount: number }[] }>(await desk.get(`/sales?day=${today()}`));
    expect(sales.find((s) => s.bookingId === booking)).toMatchObject({ amountDue: 70000, setAside: 5000, commissionAmount: 19500 });
  });

  it('gives the largest Discount and pays Commission on the Regular Price', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin);
    const booking = await served(desk, t);

    const checkout = { bookingId: booking, statutory: { kind: 'senior', idNumber: 'SC-12345' } };
    const q = await json<Quote>(await desk.post('/sales/quote', { bookingId: booking, statutory: 'senior' }));
    // 20% Senior beats the 10% Happy Hours whenever both apply.
    expect(q).toMatchObject({ regularPrice: 50000, discount: { type: 'senior', amount: 10000 }, serviceAmount: 40000, amountDue: 40000 });

    const res = await desk.post('/sales', {
      ...checkout,
      bookletInvoiceNo: '000123',
      payments: [
        { method: 'cash', amount: 20000 },
        { method: 'gcash', amount: 20000, gcashRef: '1009 223 4456' },
      ],
    });
    expect(res.status).toBe(201);

    const { sales } = await json<{ sales: { bookingId: string; discountRef: string; commissionBp: number; commissionAmount: number; payments: unknown[] }[] }>(
      await desk.get(`/sales?day=${today()}`),
    );
    const sale = sales.find((s) => s.bookingId === booking)!;
    expect(sale.discountRef).toBe('SC-12345');
    expect(sale.commissionAmount).toBe((50000 * sale.commissionBp) / 10000);
    expect(sale.payments).toHaveLength(2);

    // Once only.
    expect((await desk.post('/sales', { bookingId: booking, payments: cash(50000) })).status).toBe(409);
  });

  it('lists running Promos with why each does not apply, and applies only the one picked', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO promos (id, name, service_id, percent_bp, start_time, end_time, valid_from, valid_to, active, created_at)
         VALUES ('all-day', 'All-day 15%', 'swedish-60', 1500, '00:00', '24:00', '2000-01-01', '2999-12-31', 1, '2026-11-04T00:00:00.000Z'),
                ('thai-only', 'Thai 5%', 'thai-60', 500, '00:00', '24:00', '2000-01-01', '2999-12-31', 1, '2026-11-04T00:00:00.000Z')`,
      ),
    ]);
    try {
      const booking = await served(desk, await therapist(admin));
      type Q = Quote & { promos: { id: string; problem: string | null }[] };

      const auto = await json<Q>(await desk.post('/sales/quote', { bookingId: booking }));
      expect(auto.discount).toMatchObject({ type: 'promo', promoId: 'all-day', amount: 7500 });
      expect(auto.promos.find((p) => p.id === 'all-day')!.problem).toBeNull();
      expect(auto.promos.find((p) => p.id === 'thai-only')!.problem).toMatch(/^Only for /);

      const none = await json<Q>(await desk.post('/sales/quote', { bookingId: booking, promoId: null }));
      expect(none.discount.type).toBe('none');
      expect((await desk.post('/sales/quote', { bookingId: booking, promoId: 'thai-only' })).status).toBe(409);

      expect((await desk.post('/sales', { bookingId: booking, promoId: null, payments: cash(50000) })).status).toBe(201);
    } finally {
      await env.DB.prepare(`DELETE FROM promos WHERE id IN ('all-day', 'thai-only')`).run();
    }
  });

  it('refuses payments that do not settle the amount due', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const booking = await served(desk, await therapist(admin), 'thai-60');

    const short = await desk.post('/sales', { bookingId: booking, payments: cash(40000) });
    expect(short.status).toBe(400);
    const noRef = await desk.post('/sales', { bookingId: booking, payments: [{ method: 'gcash', amount: 50000 }] });
    expect((await json<{ message: string }>(noRef)).message).toMatch(/reference/);
    expect((await desk.post('/sales', { bookingId: booking, payments: cash(50000) })).status).toBe(201);
  });

  it('lets only the Super Admin give a Complimentary Service, which is a Real FOC', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const booking = await served(desk, await therapist(admin), 'thai-60');

    const comp = { bookingId: booking, complimentaryReason: 'Owner’s guest', payments: [] };
    expect((await desk.post('/sales', comp)).status).toBe(403);
    expect((await admin.post('/sales', comp)).status).toBe(201);

    const { sales } = await json<{ sales: { amountDue: number; focKind: string; commissionAmount: number; reason: string }[] }>(await admin.get(`/sales?day=${today()}`));
    // The therapist still earns Commission on a Real FOC.
    expect(sales[0]).toMatchObject({ amountDue: 0, focKind: 'real', reason: 'Owner’s guest' });
    expect(sales[0]!.commissionAmount).toBeGreaterThan(0);
  });

  it('voids a mistaken checkout so it can be redone', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const booking = await served(desk, await therapist(admin), 'thai-60');
    const { id } = await json<{ id: string }>(await desk.post('/sales', { bookingId: booking, payments: cash(50000) }));
    expect((await desk.post(`/sales/${id}/void`, { reason: 'Wrong discount' })).status).toBe(200);
    expect((await desk.post('/sales', { bookingId: booking, statutory: { kind: 'pwd', idNumber: 'PWD-777' }, payments: cash(40000) })).status).toBe(201);
  });
});

describe('Added Services', () => {
  type Board = { rotation: { staffId: string; status: string }[]; bookings: { id: string; status: string; roomId: number | null; therapistId: string | null; parentBookingId: string | null }[] };
  const board = async (c: Client) => json<Board>(await c.get('/front-desk'));

  /** A walk-in in service with `therapistId`, not done yet. */
  async function inService(desk: Client, therapistId: string) {
    const { id } = await json<{ id: string }>(await desk.post('/bookings', { kind: 'walk_in', serviceId: 'swedish-60' }));
    const s = await json<{ therapist: { staffId: string } | null; room: { roomId: number; flexMode: string | null } }>(await desk.get(`/bookings/${id}/suggest`));
    await desk.post(`/bookings/${id}/start`, { therapistId, roomId: s.room.roomId, flexMode: s.room.flexMode, overrideReason: s.therapist?.staffId === therapistId ? undefined : 'test' });
    return id;
  }

  it('follows in the same room, starts when the first is done, and costs one Rotation place', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin);
    const other = await therapist(admin);
    const first = await inService(desk, t);
    // Not once it is over.
    const add = await desk.post(`/bookings/${first}/add-service`, { serviceId: 'foot-30' });
    expect(add.status).toBe(201);
    const { id: added } = await json<{ id: string }>(add);
    expect((await desk.post(`/bookings/${first}/add-service`, { serviceId: 'foot-30' })).status).toBe(409);

    let b = await board(desk);
    const room = b.bookings.find((x) => x.id === first)!.roomId;
    expect(b.bookings.find((x) => x.id === added)).toMatchObject({ status: 'waiting', roomId: room, therapistId: t, parentBookingId: first });

    // Done on the first starts the Added Service straight away; the therapist stays busy.
    expect(await json(await desk.post(`/bookings/${first}/done`))).toMatchObject({ startedNext: added });
    b = await board(desk);
    expect(b.bookings.find((x) => x.id === added)!.status).toBe('in_service');
    expect(b.rotation.find((r) => r.staffId === t)!.status).toBe('in_service');

    // Checking out waits for the whole stay.
    const item = (bookingId: string) => ({ bookingId });
    expect((await desk.post('/sales/stay', { items: [item(first)], payments: cash(50000) })).status).toBe(409);
    await desk.post(`/bookings/${added}/done`);
    // Behind the other therapist once, after the last service.
    expect((await board(desk)).rotation.map((r) => r.staffId)).toEqual([other, t]);

    expect((await desk.post('/sales/stay', { items: [item(first)], payments: cash(50000) })).status).toBe(400);
    const res = await desk.post('/sales/stay', {
      items: [{ bookingId: first, statutory: { kind: 'senior', idNumber: 'SC-1' } }, item(added)],
      payments: [
        { method: 'cash', amount: 50000 },
        { method: 'gcash', amount: 15000, gcashRef: 'G-77' },
      ],
    });
    expect(res.status).toBe(201);
    const { ids, amountDue } = await json<{ ids: string[]; amountDue: number }>(res);
    // 400.00 after the Senior discount, then 250.00 at the Regular Price.
    expect(amountDue).toBe(65000);
    const { sales } = await json<{ sales: { id: string; amountDue: number; discountType: string; payments: { method: string; amount: number }[] }[] }>(await desk.get(`/sales?day=${today()}`));
    const [s1, s2] = ids.map((id) => sales.find((x) => x.id === id)!);
    expect(s1).toMatchObject({ amountDue: 40000, discountType: 'senior', payments: [expect.objectContaining({ method: 'cash', amount: 40000 })] });
    expect(s2!.payments.map((p) => [p.method, p.amount])).toEqual([
      ['cash', 10000],
      ['gcash', 15000],
    ]);
  });

  it('cannot run into the therapist’s reservation, and can be cancelled before it starts', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin);
    const first = await inService(desk, t);
    // A guest booked with this therapist in 70 minutes: an Added Service after this hour runs into it, whatever the desk says.
    await desk.post('/bookings', { kind: 'scheduled', serviceId: 'swedish-60', guestName: 'Next', requestedTherapistId: t, scheduledAt: new Date(Date.now() + 70 * 60_000).toISOString() });
    const refused = await desk.post(`/bookings/${first}/add-service`, { serviceId: 'back-60', confirm: true });
    expect(refused.status).toBe(409);
    expect((await json<{ error: string }>(refused)).error).toBe('therapist_reserved');
    // Another Therapist can take it, and it can be called off.
    const other = await therapist(admin);
    const { id } = await json<{ id: string }>(await desk.post(`/bookings/${first}/add-service`, { serviceId: 'back-60', therapistId: other }));
    expect((await desk.post(`/bookings/${id}/cancel`, { reason: 'changed mind' })).status).toBe(200);
  });
});

describe('Day Close', () => {
  it('runs a day end to end: unfinished guests block it, then it locks the day', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin);
    const b1 = await served(desk, t, 'thai-60');
    const day = today();

    expect((await desk.post('/cash-outs', { category: 'laundry', days: [{ day: businessDayOf(new Date()), amount: 15000 }] })).status).toBe(201);

    let preview = await json<Preview>(await desk.get(`/days/${day}/close-preview`));
    expect(preview.blockers).toEqual([expect.objectContaining({ bookingId: b1, problem: 'Done but not checked out' })]);
    expect((await desk.post(`/days/${day}/close`, { countedCash: 0 })).status).toBe(409);

    await desk.post('/sales', { bookingId: b1, payments: cash(50000) });
    preview = await json<Preview>(await desk.get(`/days/${day}/close-preview`));
    expect(preview.blockers).toEqual([]);
    expect(preview.totals).toMatchObject({ cashIn: 50000, cashOut: 15000, expectedCash: 35000 });

    // Logging out with the day open warns the Receptionist, who may still log out anyway.
    expect((await desk.post('/auth/logout')).status).toBe(409);
    const leaving = await loggedIn('receptionist');
    expect((await leaving.post('/auth/logout', { force: true })).status).toBe(200);

    const closed = await json<{ expectedCash: number; variance: number }>(await desk.post(`/days/${day}/close`, { countedCash: 34000, note: 'Short 10' }));
    expect(closed).toMatchObject({ expectedCash: 35000, variance: -1000 });

    // Locked: no new walk-ins, sales, or Cash-outs.
    expect((await desk.post('/bookings', { kind: 'walk_in', serviceId: 'thai-60' })).status).toBe(409);
    expect((await desk.post('/cash-outs', { category: 'petty_cash', amount: 100, purpose: 'More rice' })).status).toBe(409);

    // Only the Super Admin reopens.
    expect((await desk.post(`/days/${day}/reopen`, { reason: 'Late guest' })).status).toBe(403);
    expect((await admin.post(`/days/${day}/reopen`, { reason: 'Late guest' })).status).toBe(200);
    expect((await desk.post('/bookings', { kind: 'walk_in', serviceId: 'thai-60' })).status).toBe(201);
  });

  it('pays On-call Therapists their Commission from the drawer at close', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const onCall = await therapist(admin, { isOnCall: true });
    const b = await served(desk, onCall, 'thai-60');
    await desk.post('/sales', { bookingId: b, payments: cash(50000) });
    const day = today();

    const preview = await json<Preview & { owed: { amount: number }[] }>(await desk.get(`/days/${day}/close-preview`));
    const owed = preview.owed[0]!.amount;
    expect(preview.owed).toEqual([expect.objectContaining({ staffId: onCall })]);
    expect(preview.totals.expectedCash).toBe(50000 - owed);

    expect((await desk.post(`/days/${day}/close`, { countedCash: 50000 - owed })).status).toBe(200);
    const { cashOuts } = await json<{ cashOuts: { category: string; staffId: string; amount: number }[] }>(await desk.get(`/cash-outs?day=${day}`));
    expect(cashOuts).toEqual([expect.objectContaining({ category: 'on_call_commission', staffId: onCall, amount: owed })]);
  });

  it('blocks today until an earlier day left open is closed', async () => {
    const desk = await loggedIn('receptionist');
    await env.DB.prepare(`INSERT INTO business_days (date, opened_at) VALUES ('2026-01-05', ?)`).bind(new Date().toISOString()).run();
    const res = await desk.post('/bookings', { kind: 'walk_in', serviceId: 'thai-60' });
    expect(res.status).toBe(409);
    expect((await json<{ error: string }>(res)).error).toBe('previous_day_open');
    expect((await json<{ unclosed: string[] }>(await desk.get('/days/current'))).unclosed).toEqual(['2026-01-05']);

    // An empty day closes with nothing to count.
    expect((await desk.post('/days/2026-01-05/close', { countedCash: 0 })).status).toBe(200);
    expect((await desk.post('/bookings', { kind: 'walk_in', serviceId: 'thai-60' })).status).toBe(201);
  });

  it('finishes and checks out guests left on an earlier day, then closes it', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t1 = await therapist(admin);
    const t2 = await therapist(admin);
    const doneGuest = await served(desk, t1, 'thai-60');
    const { id: inService } = await json<{ id: string }>(await desk.post('/bookings', { kind: 'walk_in', serviceId: 'thai-60' }));
    const s = await json<{ room: { roomId: number; flexMode: string | null } }>(await desk.get(`/bookings/${inService}/suggest`));
    await desk.post(`/bookings/${inService}/start`, { therapistId: t2, roomId: s.room.roomId, flexMode: s.room.flexMode, overrideReason: 'test picks the therapist' });
    const { id: waiting } = await json<{ id: string }>(await desk.post('/bookings', { kind: 'walk_in', serviceId: 'thai-60' }));
    // The day was never closed and it is now the next morning.
    const past = '2026-01-06';
    await env.DB.batch([
      env.DB.prepare(`UPDATE business_days SET date = ?`).bind(past),
      env.DB.prepare(`UPDATE bookings SET business_day = ?`).bind(past),
    ]);

    const preview = await json<Preview>(await desk.get(`/days/${past}/close-preview`));
    expect(preview.blockers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ bookingId: doneGuest, status: 'done', therapistName: expect.any(String) }),
        expect.objectContaining({ bookingId: inService, status: 'in_service' }),
        expect.objectContaining({ bookingId: waiting, status: 'waiting' }),
      ]),
    );

    expect((await desk.post('/sales', { bookingId: doneGuest, payments: cash(50000) })).status).toBe(201);
    expect((await desk.post(`/bookings/${inService}/done`)).status).toBe(200);
    expect((await desk.post('/sales', { bookingId: inService, payments: cash(50000) })).status).toBe(201);
    expect((await desk.post(`/bookings/${waiting}/cancel`, { reason: 'Left without service' })).status).toBe(200);

    // The sales count toward the day they were served, and that day now closes.
    const { sales } = await json<{ sales: unknown[] }>(await admin.get(`/sales?day=${past}`));
    expect(sales).toHaveLength(2);
    expect((await desk.post(`/days/${past}/close`, { countedCash: 100000 })).status).toBe(200);
    expect((await desk.post('/bookings', { kind: 'walk_in', serviceId: 'thai-60' })).status).toBe(201);
  });

  it('lets the Super Admin log out with the day open', async () => {
    const desk = await loggedIn('receptionist');
    await desk.post('/bookings', { kind: 'walk_in', serviceId: 'thai-60' });
    const u = await seedUser({ role: 'super_admin' });
    const admin = client();
    await admin.post('/auth/login', { email: u.email, password: u.password });
    expect((await admin.post('/auth/logout')).status).toBe(200);
  });
});

describe('Early Close and Cash-outs', () => {
  it('records an Early Close with a reason, which the Super Admin may reject', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    expect((await desk.post('/days/current/early-close', { reason: '' })).status).toBe(400);
    const res = await desk.post('/days/current/early-close', { reason: 'No guests, heavy rain' });
    const time = toManila(new Date()).time;
    if (time >= '23:00' || time < '06:00') {
      expect(res.status).toBe(409);
      return;
    }
    expect(res.status).toBe(200);
    expect((await desk.post(`/days/${today()}/early-close/reject`, { reason: 'Not agreed' })).status).toBe(403);
    expect((await admin.post(`/days/${today()}/early-close/reject`, { reason: 'Not agreed' })).status).toBe(200);
    const { day } = await json<{ day: { earlyCloseStatus: string } }>(await admin.get('/days/current'));
    expect(day.earlyCloseStatus).toBe('rejected');
  });

  it('records and removes Cash-outs, but on-call pay only through Day Close', async () => {
    const desk = await loggedIn('receptionist');
    expect((await desk.post('/cash-outs', { category: 'on_call_commission', amount: 100, purpose: 'Pay Ana' })).status).toBe(400);
    const { id } = await json<{ id: string }>(await desk.post('/cash-outs', { category: 'petty_cash', amount: 4500, purpose: 'Tissue rolls' }));
    expect((await json<{ cashOuts: unknown[] }>(await desk.get(`/cash-outs?day=${today()}`))).cashOuts).toHaveLength(1);
    expect((await desk.send('DELETE', `/cash-outs/${id}`)).status).toBe(200);
    expect((await json<{ cashOuts: unknown[] }>(await desk.get(`/cash-outs?day=${today()}`))).cashOuts).toHaveLength(0);
  });

  it('offers only Petty cash (from the fund), Laundry and GCash Tips (from Sales Cash) on the form', async () => {
    const desk = await loggedIn('receptionist');
    for (const category of ['supplies', 'food', 'transport', 'other'])
      expect((await desk.post('/cash-outs', { category, amount: 100, purpose: 'Something' })).status).toBe(400);
    await desk.post('/cash-outs', { category: 'petty_cash', amount: 5000, purpose: 'Rice 1 kg' });
    await desk.post('/cash-outs', { category: 'laundry', days: [{ day: businessDayOf(new Date()), amount: 120000 }], purpose: 'Weekly laundry' });
    const { cashOuts } = await json<{ cashOuts: { category: string; source: string }[] }>(await desk.get(`/cash-outs?day=${today()}`));
    expect(cashOuts.map((x) => [x.category, x.source])).toEqual([
      ['petty_cash', 'petty'],
      ['laundry', 'sales'],
    ]);
  });

  it('records a tip paid by GCash: cash out, GCash in, and never a sale, an expense or Commission', async () => {
    const desk = await loggedIn('receptionist');
    const admin = await loggedIn('super_admin');
    const month = today().slice(0, 7);
    const money = async () => {
      const month$ = await json<{ totals: { cashOuts: number } }>(await admin.get(`/expenses?month=${month}`));
      const report = await json<{ report: { rows: { category: string }[]; totals: { amount: number } } }>(await admin.get(`/reports/expenses?from=${today()}&to=${today()}`));
      const dashboard = await json<{ kpis?: unknown }>(await admin.get(`/dashboard?month=${month}`));
      const finance = await json<Record<string, unknown>>(await admin.get(`/finance/income-statement?from=${today()}&to=${today()}`));
      return { month$, report, dashboard, finance };
    };
    await admin.post('/cash/opening', { amount: 100000 });
    const t = await therapist(admin);
    const b = await served(desk, t, 'thai-60');
    await desk.post('/sales', { bookingId: b, payments: cash(50000) });
    const before = await money();
    const tip = { category: 'gcash_tip', amount: 20000, staffId: t, gcashRef: '900123' };

    expect((await desk.post('/cash-outs', { ...tip, gcashRef: ' ' })).status).toBe(400);
    expect((await desk.post('/cash-outs', { ...tip, staffId: 'nobody' })).status).toBe(404);
    expect((await desk.post('/cash-outs', { ...tip, amount: 150001 })).status).toBe(409);
    const { id } = await json<{ id: string }>(await desk.post('/cash-outs', tip));

    expect(await money()).toEqual(before);
    const s = await json<{ salesCash: number }>(await desk.get('/cash/summary'));
    expect(s.salesCash).toBe(130000);
    const preview = async () => (await json<Preview>(await desk.get(`/days/${today()}/close-preview`))).totals;
    expect(await preview()).toMatchObject({ cashIn: 50000, gcashIn: 0, cashOut: 20000, expectedCash: 130000, expectedGcash: 20000 });

    // Typed wrong: removed and recorded again while the day is open.
    expect((await desk.send('DELETE', `/cash-outs/${id}`)).status).toBe(200);
    expect(await preview()).toMatchObject({ expectedCash: 150000, expectedGcash: 0 });
    await desk.post('/cash-outs', tip);
    expect((await desk.post(`/days/${today()}/close`, { countedCash: 130000 })).status).toBe(200);
    const d = await json<{ day: Record<string, unknown>; gcashTips: { amount: number; purpose: string }[] }>(await admin.get(`/sales/day-detail?day=${today()}`));
    expect(d.day).toMatchObject({ variance: 0, expectedGcash: 20000 });
    expect(d.gcashTips).toEqual([expect.objectContaining({ amount: 20000, purpose: expect.stringContaining('Ref 900123') })]);
  });
});

type Issued = { id: string; total: number; serials: string[] };
type Bundle = { soldOn: string; buyerName: string; vouchers: { serial: string; redeemedAt: string | null; free: boolean }[]; thisIsFree: boolean };

/** Cards for one Service, endorsed by the Super Admin and received at the shop. */
async function cardsAtShop(admin: Client, desk: Client, serviceId: string, fromNo: number, toNo: number): Promise<string[]> {
  const res = await admin.post('/voucher-endorsements', { serviceId, fromNo, toNo, endorsedOn: today() });
  expect(res.status).toBe(201);
  const { id } = await json<{ id: string }>(res);
  expect((await desk.post(`/voucher-endorsements/${id}/receive`, {})).status).toBe(200);
  const { vouchers } = await json<{ vouchers: { serial: string }[] }>(await desk.get(`/vouchers?serviceId=${serviceId}&status=in_shop`));
  return vouchers.map((v) => v.serial);
}

const sell = (desk: Client, serviceId: string, qty: number, serials: string[], payments: unknown[] = cash(qty * 50000)) =>
  desk.post('/voucher-sales', { serviceId, qty, serials, buyerName: 'Ana Cruz', buyerPhone: '0917 000 0000', payments });

describe('vouchers', () => {
  it('sells a 5+1 Bundle of picked cards; whichever is used last is the Real FOC', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const cards = await cardsAtShop(admin, desk, 'swedish-60', 271, 280);
    expect(cards[0]).toBe('NTL-SM-0271');
    const six = cards.slice(0, 6);

    expect((await sell(desk, 'swedish-60', 5, cards.slice(0, 5))).status).toBe(400); // the free one must be picked too
    expect((await sell(desk, 'swedish-60', 5, [...cards.slice(0, 5), 'NTL-SM-0999'])).status).toBe(409);
    expect((await desk.post('/voucher-sales', { serviceId: 'swedish-60', qty: 5, serials: six, payments: cash(250000) })).status).toBe(400); // buyer required
    const res = await sell(desk, 'swedish-60', 5, six);
    expect(res.status).toBe(201);
    const sold = await json<Issued>(res);
    expect(sold).toMatchObject({ total: 250000, serials: six });
    expect((await sell(desk, 'swedish-60', 1, [six[0]!])).status).toBe(409); // already sold

    const t = await therapist(admin);
    // The highest serial goes first: still a Prepaid FOC. Typed back loosely.
    const b1 = await served(desk, t);
    const q = await json<Quote & { voucherBundle: Bundle }>(
      await desk.post('/sales/quote', { bookingId: b1, statutory: 'senior', voucherSerial: ' ntlsm0276 ' }),
    );
    expect(q).toMatchObject({ discount: { type: 'voucher', amount: 50000 }, serviceAmount: 0, amountDue: 0, focKind: 'prepaid' });
    expect(q.voucherBundle).toMatchObject({ buyerName: 'Ana Cruz', soldOn: today(), thisIsFree: false });
    expect(q.voucherBundle.vouchers).toHaveLength(6);
    expect((await desk.post('/sales', { bookingId: b1, voucherSerial: 'ntl-sm 0276', payments: [] })).status).toBe(201);

    // Single use.
    const b2 = await served(desk, t);
    const again = await desk.post('/sales', { bookingId: b2, voucherSerial: 'NTL-SM-0276', payments: [] });
    expect(again.status).toBe(409);
    expect((await json<{ message: string }>(again)).message).toMatch(/already been used/);

    for (const serial of six.slice(1, 5)) {
      const b = await served(desk, t);
      expect((await desk.post('/sales', { bookingId: b, voucherSerial: serial, payments: [] })).status).toBe(201);
    }
    const last = await json<Quote & { voucherBundle: Bundle }>(await desk.post('/sales/quote', { bookingId: b2, voucherSerial: six[0] }));
    expect(last).toMatchObject({ focKind: 'real', voucherBundle: { thisIsFree: true } });
    expect(last.voucherBundle.vouchers.filter((v) => v.redeemedAt)).toHaveLength(5);
    expect((await desk.post('/sales', { bookingId: b2, voucherSerial: six[0], payments: [] })).status).toBe(201);

    const { sales } = await json<{ sales: { bookingId: string; focKind: string; discountRef: string; commissionAmount: number }[] }>(await desk.get(`/sales?day=${today()}`));
    expect(sales.find((s) => s.bookingId === b2)).toMatchObject({ focKind: 'real', discountRef: six[0] });
    // Commission is still earned on a redeemed Voucher.
    expect(sales.find((s) => s.bookingId === b2)!.commissionAmount).toBeGreaterThan(0);

    const history = await json<{ voucherSales: { used: number; vouchers: { serial: string; free: boolean }[] }[] }>(
      await desk.get(`/voucher-sales?from=${today()}&to=${today()}&q=ntlsm0273`),
    );
    expect(history.voucherSales).toHaveLength(1);
    expect(history.voucherSales[0]!.used).toBe(6);
    expect(history.voucherSales[0]!.vouchers.at(-1)).toMatchObject({ serial: six[0], free: true });
    expect((await json<{ voucherSales: unknown[] }>(await desk.get(`/voucher-sales?from=${today()}&to=${today()}&q=Cruz`))).voucherSales).toHaveLength(1);
    expect((await json<{ voucherSales: unknown[] }>(await desk.get(`/voucher-sales?from=${today()}&to=${today()}&q=Nobody`))).voucherSales).toHaveLength(0);
  });

  it('pages Voucher sales by 5 and cards by 10, and filters sales by how many are used', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const cards = await cardsAtShop(admin, desk, 'thai-60', 1, 12);
    type Paged = { total: number; page: number; pages: number; pageSize: number };
    const sales = async (query = '') => json<Paged & { voucherSales: { id: string; status: string; used: number }[] }>(await desk.get(`/voucher-sales?from=${today()}&to=${today()}${query}`));
    expect(await sales()).toMatchObject({ total: 0, page: 1, pages: 1, voucherSales: [] });

    const ids: string[] = [];
    // One sale of two cards, one of a single card, then five more; the last is cancelled.
    ids.push((await json<Issued>(await sell(desk, 'thai-60', 2, cards.slice(0, 2)))).id);
    for (let i = 2; i < 8; i++) ids.push((await json<Issued>(await sell(desk, 'thai-60', 1, [cards[i]!]))).id);
    expect((await desk.post(`/voucher-sales/${ids[6]}/void`, { reason: 'typed the wrong card' })).status).toBe(200);
    const t = await therapist(admin);
    for (const serial of [cards[0], cards[2]]) {
      const b = await served(desk, t, 'thai-60');
      expect((await desk.post('/sales', { bookingId: b, voucherSerial: serial, payments: [] })).status).toBe(201);
    }

    const first = await sales();
    expect(first).toMatchObject({ total: 7, page: 1, pages: 2, pageSize: 5 });
    expect(first.voucherSales).toHaveLength(5);
    const second = await sales('&page=2');
    expect(second.voucherSales).toHaveLength(2);
    expect(new Set([...first.voucherSales, ...second.voucherSales].map((s) => s.id))).toEqual(new Set(ids));
    expect((await sales('&page=9')).page).toBe(2); // past the end shows the last page

    const found = async (use: string) => (await sales(`&use=${use}`)).voucherSales.map((s) => s.id);
    expect(await found('partly_used')).toEqual([ids[0]]);
    expect(await found('used_up')).toEqual([ids[1]]);
    expect(new Set(await found('unused'))).toEqual(new Set(ids.slice(2, 6))); // not the cancelled one
    expect(await sales('&use=unused&q=ntltm0002')).toMatchObject({ total: 0 });
    expect((await desk.get(`/voucher-sales?from=${today()}&to=${today()}&use=nonsense`)).status).toBe(400);

    // The second card of the first sale is used too: the sale moves to used up.
    const b = await served(desk, t, 'thai-60');
    expect((await desk.post('/sales', { bookingId: b, voucherSerial: cards[1], payments: [] })).status).toBe(201);
    expect(await found('partly_used')).toEqual([]);
    expect(new Set(await found('used_up'))).toEqual(new Set(ids.slice(0, 2)));

    const list = async (query: string) => json<Paged & { vouchers: { serial: string }[] }>(await desk.get(`/vouchers?serviceId=thai-60${query}`));
    const page1 = await list('&page=1');
    expect(page1).toMatchObject({ total: 12, pages: 2, pageSize: 10 });
    expect(page1.vouchers.map((v) => v.serial)).toEqual(cards.slice(0, 10));
    expect((await list('&page=2')).vouchers.map((v) => v.serial)).toEqual(cards.slice(10));
    expect((await list('')).vouchers).toHaveLength(12); // selling and checkout still get every match
  });

  it('counts every unsold card per Service, past the 500 a list returns', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const counts = async () => {
      const { counts } = await json<{ counts: { serviceId: string; count: number }[] }>(await desk.get('/vouchers/unsold-counts'));
      return Object.fromEntries(counts.map((c) => [c.serviceId, c.count]));
    };
    expect(await counts()).toEqual({});
    const swedish = await cardsAtShop(admin, desk, 'swedish-60', 1, 200);
    await cardsAtShop(admin, desk, 'swedish-60', 201, 400);
    await cardsAtShop(admin, desk, 'thai-60', 1, 150);
    expect(await counts()).toEqual({ 'swedish-60': 400, 'thai-60': 150 });
    // A sold card is no longer unsold.
    expect((await sell(desk, 'swedish-60', 1, [swedish[0]!])).status).toBe(201);
    expect(await counts()).toEqual({ 'swedish-60': 399, 'thai-60': 150 });
  });

  it('redeems only for the exact Service, and a voided checkout frees the Voucher', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const [serial] = await cardsAtShop(admin, desk, 'thai-60', 1, 1);
    const t = await therapist(admin);

    const swedish = await served(desk, t);
    const unsold = await desk.post('/sales/quote', { bookingId: swedish, voucherSerial: serial });
    expect((await json<{ message: string }>(unsold)).message).toMatch(/never sold/);

    const sold = await json<Issued>(await sell(desk, 'thai-60', 1, [serial!]));
    const wrong = await desk.post('/sales/quote', { bookingId: swedish, voucherSerial: serial });
    expect(wrong.status).toBe(409);
    expect((await json<{ message: string }>(wrong)).message).toMatch(/is for Thai/);

    const thai = await served(desk, t, 'thai-60');
    const { id } = await json<{ id: string }>(await desk.post('/sales', { bookingId: thai, voucherSerial: serial, payments: [] }));
    expect((await desk.post(`/sales/${id}/void`, { reason: 'wrong guest' })).status).toBe(200);
    expect((await json<{ status: string }>(await desk.get(`/vouchers/${serial}`))).status).toBe('unused');
    expect((await desk.post('/sales', { bookingId: thai, voucherSerial: serial, payments: [] })).status).toBe(201);

    // A sale whose Voucher is used can no longer be cancelled.
    expect((await desk.post(`/voucher-sales/${sold.id}/void`, { reason: 'mistake' })).status).toBe(409);
  });

  it('sells a Standard card for any Service or combo at its Regular Price, with no 5+1', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    type Card = { serial: string; serviceId: string | null; serviceName: string | null; isStandard: boolean; status: string };
    const card = async (serial: string) => json<Card>(await desk.get(`/vouchers/${serial}`));
    const sellStandard = (serviceId: string, serials: string[], amount: number) =>
      desk.post('/voucher-sales', { serviceId, standard: true, qty: serials.length, serials, buyerName: 'Ana Cruz', payments: cash(amount) });

    // The same card numbers as a Service's own cards: only the code differs.
    const [printed] = await cardsAtShop(admin, desk, 'swedish-60', 1, 1);
    const range = { serviceId: null, fromNo: 1, toNo: 8, endorsedOn: today() };
    expect((await desk.post('/voucher-endorsements', range)).status).toBe(403);
    const { id } = await json<{ id: string }>(await admin.post('/voucher-endorsements', range));
    expect((await admin.post('/voucher-endorsements', range)).status).toBe(409);
    const { endorsements } = await json<{ endorsements: { id: string; serviceName: string; firstSerial: string }[] }>(await desk.get('/voucher-endorsements'));
    expect(endorsements.find((e) => e.id === id)).toMatchObject({ serviceName: 'Standard', firstSerial: 'NTL-GV-0001' });
    const board = await json<{ toReceive: { voucherRanges: unknown[] } }>(await desk.get('/front-desk'));
    expect(board.toReceive.voucherRanges).toEqual([{ serviceName: 'Standard', cards: 8 }]);
    expect((await desk.post(`/voucher-endorsements/${id}/receive`, {})).status).toBe(200);

    const { vouchers } = await json<{ vouchers: Card[] }>(await desk.get('/vouchers?standard=1&status=in_shop'));
    expect(vouchers).toHaveLength(8);
    expect(vouchers[0]).toMatchObject({ serial: 'NTL-GV-0001', serviceId: null, serviceName: null, isStandard: true });
    const serials = vouchers.map((v) => v.serial);
    const counts = async () => (await json<{ counts: { serviceId: string | null; count: number }[] }>(await desk.get('/vouchers/unsold-counts'))).counts;
    expect(await counts()).toEqual(expect.arrayContaining([{ serviceId: null, count: 8 }, { serviceId: 'swedish-60', count: 1 }]));

    // The two kinds of cards are not mixed up.
    expect((await sell(desk, 'swedish-60', 1, [serials[0]!])).status).toBe(409);
    expect((await sellStandard('swedish-60', [printed!], 50000)).status).toBe(409);
    expect((await sellStandard('no-such-service', [serials[0]!], 50000)).status).toBe(400);

    // Six paid, none free. Foot Massage has no cards of its own, yet a Standard one can be sold for it.
    const six = await json<Issued>(await sellStandard('swedish-60', serials.slice(0, 6), 300000));
    expect(six).toMatchObject({ total: 300000, serials: serials.slice(0, 6) });
    const foot = await json<Issued>(await sellStandard('foot-60', [serials[6]!], 45000));
    const combo = await json<Issued>(await sellStandard('c1', [serials[7]!], 70000));
    expect([foot.total, combo.total]).toEqual([45000, 70000]);
    expect(await card(serials[7]!)).toMatchObject({ serviceId: 'c1', status: 'unused' });

    // Swedish card 2 can still be endorsed though Standard card 2 was sold for a Swedish.
    expect((await admin.post('/voucher-endorsements', { ...range, serviceId: 'swedish-60', fromNo: 2, toNo: 2 })).status).toBe(201);
    expect((await admin.post('/voucher-endorsements', { ...range, fromNo: 2, toNo: 2 })).status).toBe(409);

    // Cancelled the same day, the card can be sold for something else.
    expect((await desk.post(`/voucher-sales/${combo.id}/void`, { reason: 'picked the wrong combo' })).status).toBe(200);
    expect(await card(serials[7]!)).toMatchObject({ serviceId: null, status: 'in_shop' });
    expect((await sellStandard('c2', [serials[7]!], 100000)).status).toBe(201);

    // Used only for what it was sold for; the message says what that is. The last of six is paid for, not a Real FOC.
    const t = await therapist(admin);
    const swedish = await served(desk, t);
    const wrong = await desk.post('/sales/quote', { bookingId: swedish, voucherSerial: serials[7] });
    expect((await json<{ message: string }>(wrong)).message).toContain('is for Swedish + body scrub');
    await env.DB.prepare(`UPDATE vouchers SET status = 'redeemed', redeemed_at = '2026-01-01T00:00:00Z' WHERE voucher_sale_id = ? AND serial <> ?`).bind(six.id, serials[0]).run();
    const quote = await json<{ voucherBundle: Bundle }>(await desk.post('/sales/quote', { bookingId: swedish, voucherSerial: serials[0] }));
    expect(quote.voucherBundle.thisIsFree).toBe(false);
    expect((await desk.post('/sales', { bookingId: swedish, voucherSerial: serials[0], payments: [] })).status).toBe(201);
  });

  it('keeps the Standard card code apart from every Service’s', async () => {
    const admin = await loggedIn('super_admin');
    const setCode = (prefix: string) => admin.send('PUT', '/settings/pay-rules/standard_voucher', { value: { prefix } });
    expect((await setCode('NTL-SM')).status).toBe(409);
    expect((await setCode('')).status).toBe(400);
    expect((await setCode('ntl-any')).status).toBe(200);
    expect((await json<{ standardPrefix: string }>(await admin.get('/vouchers/unsold-counts'))).standardPrefix).toBe('NTL-ANY');
    expect((await admin.send('PATCH', '/catalogue/services/foot-60', { voucherPrefix: 'NTL-ANY' })).status).toBe(409);
    expect((await setCode('NTL-GV')).status).toBe(200);
  });

  it('refuses Services not sold as Vouchers, and payments that do not match', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const cards = await cardsAtShop(admin, desk, 'thai-60', 1, 2);
    expect((await sell(desk, 'foot-60', 1, [cards[0]!], cash(45000))).status).toBe(400);
    expect((await sell(desk, 'thai-60', 2, cards, cash(50000))).status).toBe(400);
  });

  it('puts Voucher sales in the drawer at Day Close, and a cancelled sale puts its cards back', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const cards = await cardsAtShop(admin, desk, 'thai-60', 1, 2);
    await sell(desk, 'thai-60', 1, [cards[0]!], [{ method: 'gcash', amount: 50000, gcashRef: 'G1' }]);
    const wrong = await json<Issued>(await sell(desk, 'thai-60', 1, [cards[1]!]));
    expect((await desk.post(`/voucher-sales/${wrong.id}/void`, { reason: 'typed the wrong service' })).status).toBe(200);
    expect((await json<{ status: string }>(await desk.get(`/vouchers/${cards[1]}`))).status).toBe('in_shop');

    const p = await json<Preview & { vouchersSold: number }>(await desk.get(`/days/${today()}/close-preview`));
    expect(p.totals).toMatchObject({ cashIn: 0, expectedGcash: 50000 });
    expect(p.vouchersSold).toBe(50000);
  });

  it('lets only the Super Admin endorse cards, never the same card twice; the shop receives them once', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const range = { serviceId: 'aroma-90', fromNo: 93, toNo: 142, endorsedOn: today() };
    expect((await desk.post('/voucher-endorsements', range)).status).toBe(403);
    expect((await admin.post('/voucher-endorsements', { ...range, serviceId: 'foot-60' })).status).toBe(400);
    const { id } = await json<{ id: string }>(await admin.post('/voucher-endorsements', range));
    expect((await admin.post('/voucher-endorsements', { ...range, fromNo: 140, toNo: 150 })).status).toBe(409); // overlaps one not yet received

    const { endorsements } = await json<{ endorsements: { id: string; receivedAt: string | null; count: number; firstSerial: string }[] }>(
      await desk.get('/voucher-endorsements'),
    );
    expect(endorsements[0]).toMatchObject({ id, receivedAt: null, count: 50, firstSerial: 'NTL-AM-0093' });
    expect((await desk.post(`/voucher-endorsements/${id}/receive`, { note: '0101 is torn' })).status).toBe(200);
    expect((await desk.post(`/voucher-endorsements/${id}/receive`, {})).status).toBe(409);
    expect((await admin.send('DELETE', `/voucher-endorsements/${id}`)).status).toBe(409);
    expect((await admin.post('/voucher-endorsements', { ...range, fromNo: 142, toNo: 150 })).status).toBe(409); // overlaps cards at the shop

    const torn = await json<{ id: string }>(await desk.get('/vouchers/NTL-AM-0101'));
    expect((await desk.post(`/vouchers/${torn.id}/void`, { reason: 'Torn card' })).status).toBe(403);
    expect((await admin.post(`/vouchers/${torn.id}/void`, { reason: 'Torn card' })).status).toBe(200);
    const { vouchers } = await json<{ vouchers: unknown[] }>(await desk.get('/vouchers?serviceId=aroma-90&status=in_shop'));
    expect(vouchers).toHaveLength(49);
    // The list filters by Service and by the owner's status groups.
    const shown = async (query: string) => (await json<{ vouchers: { status: string }[] }>(await desk.get(`/vouchers?serviceId=aroma-90&${query}`))).vouchers;
    expect(await shown('show=unsold')).toHaveLength(49);
    expect(await shown('show=voided')).toHaveLength(1);
    expect(await shown('show=sold')).toHaveLength(0);
    expect((await desk.get('/vouchers?show=nonsense')).status).toBe(400);
  });

  it('lets only the Super Admin count cards at go-live, by card number, never the same card twice', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const body = { serviceId: 'ventosa-90', numbers: '1-2', state: 'unused', isFree: true, buyerName: 'Old guest', soldOn: '2026-02-01' };
    expect((await desk.post('/vouchers/import', body)).status).toBe(403);
    expect((await admin.post('/vouchers/import', body)).status).toBe(201);
    expect((await admin.post('/vouchers/import', { ...body, numbers: '2' })).status).toBe(409);
    expect((await admin.post('/vouchers/import', { ...body, numbers: '7-3' })).status).toBe(400);
    expect((await admin.post('/vouchers/import', { serviceId: 'ventosa-90', numbers: '8 9, 30', state: 'in_shop' })).status).toBe(201);

    const v = await json<{ imported: boolean; voucherSaleId: string | null; status: string; isFree: boolean }>(await desk.get('/vouchers/ntl-vm-0001'));
    expect(v).toMatchObject({ imported: true, voucherSaleId: null, status: 'unused', isFree: true });
    expect((await json<{ status: string }>(await desk.get('/vouchers/NTLVM0030'))).status).toBe('in_shop');

    // An imported free one redeems as a Real FOC, with its paper record shown.
    const b = await served(desk, await therapist(admin), 'ventosa-90');
    const q = await json<Quote & { voucherBundle: Bundle }>(await desk.post('/sales/quote', { bookingId: b, voucherSerial: 'NTL-VM-0001' }));
    expect(q).toMatchObject({ focKind: 'real', voucherBundle: { buyerName: 'Old guest', soldOn: '2026-02-01', thisIsFree: true } });
  });
});

type Summary = { day: string; salesCash: number; pettyCash: number; reminder: string; waiting: { id: string; amount: number }[] };

describe('Sales Cash, petty cash and handovers', () => {
  it('keeps petty cash apart from Sales Cash, at most ₱800', async () => {
    const desk = await loggedIn('receptionist');
    const admin = await loggedIn('super_admin');
    const b = await served(desk, await therapist(admin), 'thai-60');
    await desk.post('/sales', { bookingId: b, payments: cash(50000) });

    expect((await desk.post('/cash-outs', { category: 'petty_cash', amount: 30000, purpose: 'Rice 5 kg' })).status).toBe(201);
    expect((await desk.post('/cash-outs', { category: 'petty_cash', amount: 60000, purpose: 'Too much' })).status).toBe(409);
    let s = await json<Summary>(await desk.get('/cash/summary'));
    // The Top-up is offered any day petty cash is short, not only on Saturday.
    expect(s).toMatchObject({ salesCash: 50000, pettyCash: 50000, topUpDue: 30000 });

    expect((await desk.post('/cash/petty-topups', { amount: 40000 })).status).toBe(409); // only 300 needed
    expect((await desk.post('/cash/petty-topups', { amount: 30000 })).status).toBe(201);
    s = await json<Summary>(await desk.get('/cash/summary'));
    expect(s).toMatchObject({ salesCash: 20000, pettyCash: 80000, topUpDue: 0 });

    // Day Close expects Sales Cash only: the petty Cash-out is not in it, the Top-up is.
    const p = await json<Preview>(await desk.get(`/days/${today()}/close-preview`));
    expect(p.totals).toMatchObject({ cashIn: 50000, cashOut: 0, expectedCash: 20000 });
  });

  it('lists what petty cash was used for since the last Top-up', async () => {
    type Used = { pettyUsed: { lastTopUp: { amount: number } | null; items: { purpose: string; amount: number }[]; total: number; notRefilled: number } };
    const desk = await loggedIn('receptionist');
    const admin = await loggedIn('super_admin');
    const b = await served(desk, await therapist(admin), 'thai-60');
    await desk.post('/sales', { bookingId: b, payments: cash(50000) });
    const used = async () => (await json<Used>(await desk.get('/cash/summary'))).pettyUsed;
    const buy = async (purpose: string, amount: number) => expect((await desk.post('/cash-outs', { category: 'petty_cash', amount, purpose })).status).toBe(201);

    await buy('Rice 5 kg', 30000);
    await desk.post('/cash-outs', { category: 'laundry', purpose: 'Laundry', breakdown: [{ day: today(), amount: 5000 }] });
    // Laundry comes from Sales Cash, so it is not here.
    expect(await used()).toMatchObject({ lastTopUp: null, items: [{ purpose: 'Rice 5 kg', amount: 30000 }], total: 30000, notRefilled: 0 });

    // A Top-up of less than was needed starts the list again and says what it left short.
    expect((await desk.post('/cash/petty-topups', { amount: 20000 })).status).toBe(201);
    expect(await used()).toMatchObject({ lastTopUp: { amount: 20000 }, items: [], total: 0, notRefilled: 10000 });

    await buy('Ballpens', 5000);
    await buy('Tape', 2500);
    expect(await used()).toMatchObject({ items: [{ purpose: 'Tape', amount: 2500 }, { purpose: 'Ballpens', amount: 5000 }], total: 7500, notRefilled: 10000 });
  });

  it('shows on Daily sales what came in, what was paid out of cash, what was handed over and what is left', async () => {
    const desk = await loggedIn('receptionist');
    const admin = await loggedIn('super_admin');
    await admin.post('/cash/opening', { amount: 500000 });
    const b = await served(desk, await therapist(admin), 'thai-60');
    await desk.post('/sales', { bookingId: b, payments: cash(50000) });
    // Spending from petty cash isn't paid out of Sales Cash; refilling it is.
    await desk.post('/cash-outs', { category: 'petty_cash', amount: 30000, purpose: 'Rice 5 kg' });
    await desk.post('/cash/petty-topups', { amount: 30000 });
    await desk.post('/cash/handovers', { amount: 200000, note: 'The rest stays for payroll' });

    type Daily = { columns: { key: string; definition?: string }[]; rows: Record<string, number | string | null>[]; totals: Record<string, number | string | null> };
    const { report } = await json<{ report: Daily }>(await desk.get(`/reports/daily-sales?from=${today()}&to=${today()}`));
    const inShop = (await json<Summary>(await desk.get('/cash/summary'))).salesCash;
    expect(inShop).toBe(320000);
    expect(report.rows).toEqual([expect.objectContaining({ date: today(), guests: 1, services: 50000, totalSales: 50000, cash: 50000, paidOut: 30000, handedOver: 200000, toHandOver: inShop })]);
    expect(report.totals.toHandOver).toBe(inShop);
    expect(report.columns.map((c) => c.key)).toEqual(['date', 'guests', 'discounts', 'services', 'vouchers', 'totalSales', 'gcash', 'cash', 'paidOut', 'toHandOver', 'handedOver', 'closeNote']);
    expect(report.columns.every((c) => c.definition)).toBe(true);
    expect(report.columns.filter((c) => (c as { bold?: boolean }).bold).map((c) => c.key)).toEqual(['totalSales']);
  });

  it('lists the cash built up since the last handover, adding up to what is in the shop, and flags a short handover', async () => {
    const desk = await loggedIn('receptionist');
    const admin = await loggedIn('super_admin');
    await admin.post('/cash/opening', { amount: 500000 });
    const t = await therapist(admin);
    await desk.post('/sales', { bookingId: await served(desk, t, 'thai-60'), payments: cash(50000) });
    expect((await desk.post('/cash/handovers', { amount: 550000 })).status).toBe(201);

    const second = await desk.post('/sales', { bookingId: await served(desk, await therapist(admin), 'thai-60'), payments: cash(50000) });
    expect(second.status).toBe(201);
    await desk.post('/cash-outs', { category: 'petty_cash', amount: 10000, purpose: 'Rice' });
    await desk.post('/cash/petty-topups', { amount: 10000 });
    type Since = { salesCash: number; sinceHandover: { days: { day: string; cash: number }[]; paidOut: number; homeFare: number; countDifference: number; carried: number } };
    let s = await json<Since>(await desk.get('/cash/summary'));
    expect(s.salesCash).toBe(40000);
    expect(s.sinceHandover).toEqual({ days: [{ day: today(), cash: 50000 }], paidOut: 10000, homeFare: 0, countDifference: 0, carried: 0 });

    expect((await desk.post('/cash/handovers', { amount: 35000, note: 'Kept 50 for change' })).status).toBe(201);
    s = await json<Since>(await desk.get('/cash/summary'));
    expect(s.sinceHandover).toEqual({ days: [], paidOut: 0, homeFare: 0, countDifference: 0, carried: 5000 });

    // Only the short handover is flagged, with what was in the shop and the reason.
    const { report } = await json<{ report: { rows: Record<string, string | number | null>[] } }>(await desk.get(`/reports/daily-sales?from=${today()}&to=${today()}`));
    const row = report.rows.find((r) => r.date === today())!;
    expect(row.handedOver).toBe(585000);
    expect(row['handedOver:warn']).toBe('₱350.00 handed over; ₱400.00 was in the shop. Reason: Kept 50 for change');
    // There is no Short column any more.
    expect('short' in row).toBe(false);
  });

  it('runs Cash to hand over from the day before, less the day’s Handed over', async () => {
    const desk = await loggedIn('receptionist');
    const admin = await loggedIn('super_admin');
    await admin.post('/cash/opening', { amount: 500000 });
    // The opening count was yesterday's, so ₱5,000 was left to hand over at its end.
    const d = new Date(`${today()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    const yesterday = d.toISOString().slice(0, 10);
    await env.DB.prepare(`UPDATE cash_transfers SET business_day = ?, created_at = ?`).bind(yesterday, `${yesterday}T08:00:00.000Z`).run();
    expect((await desk.post('/cash/handovers', { amount: 300000, note: 'Rest kept for payroll' })).status).toBe(201);

    const { report } = await json<{ report: { rows: Record<string, string | number | null>[]; totals: Record<string, string | number | null> } }>(
      await desk.get(`/reports/daily-sales?from=${yesterday}&to=${today()}`),
    );
    const before = report.rows.find((r) => r.date === yesterday)!;
    const row = report.rows.find((r) => r.date === today())!;
    expect(before).toMatchObject({ handedOver: 0, toHandOver: 500000 });
    expect(row).toMatchObject({ handedOver: 300000, toHandOver: 200000 });
    expect('short' in row).toBe(false);
    expect(report.totals.toHandOver).toBe(200000);
  });

  it('shows each Pay Week on the Cash summary: the Therapists’ and the Receptionist’s', async () => {
    const desk = await loggedIn('receptionist');
    const s = await json<{ payWeek: { start: string }; receptionistPayWeek: { start: string; end: string }; receptionistPaid: boolean }>(await desk.get('/cash/summary'));
    expect(new Date(`${s.receptionistPayWeek.start}T00:00:00Z`).getUTCDay()).toBe(0);
    expect(new Date(`${s.payWeek.start}T00:00:00Z`).getUTCDay()).toBe(1);
    expect(s.receptionistPaid).toBe(false);
  });

  it('hands Sales Cash to the owner, who confirms receipt and who received it', async () => {
    const desk = await loggedIn('receptionist');
    const admin = await loggedIn('super_admin');
    expect((await desk.post('/cash/opening', { amount: 500000 })).status).toBe(403);
    expect((await admin.post('/cash/opening', { amount: 500000 })).status).toBe(201);
    const b = await served(desk, await therapist(admin), 'thai-60');
    await desk.post('/sales', { bookingId: b, payments: cash(50000) });
    expect((await json<Summary>(await desk.get('/cash/summary'))).salesCash).toBe(550000);

    expect((await desk.post('/cash/handovers', { amount: 600000 })).status).toBe(409); // more than in the shop
    // Less than the shop should hold needs a reason.
    const short = await desk.post('/cash/handovers', { amount: 500000 });
    expect(short.status).toBe(400);
    expect((await json<{ message: string }>(short)).message).toContain('500.00 less');
    const { id } = await json<{ id: string }>(await desk.post('/cash/handovers', { amount: 550000 }));
    let s = await json<Summary>(await desk.get('/cash/summary'));
    expect(s.salesCash).toBe(0);
    expect(s.waiting.map((w) => w.id)).toEqual([id]);

    const receipt = { receivedAmount: 549000, receivedOn: today(), receivedByName: 'Marites (sister)', note: 'Short 10' };
    expect((await desk.post(`/cash/handovers/${id}/receive`, receipt)).status).toBe(403);
    expect((await admin.post(`/cash/handovers/${id}/receive`, receipt)).status).toBe(200);
    expect((await admin.post(`/cash/handovers/${id}/receive`, receipt)).status).toBe(409);
    expect((await desk.send('DELETE', `/cash/transfers/${id}`)).status).toBe(409);
    s = await json<Summary>(await desk.get('/cash/summary'));
    expect(s.waiting).toEqual([]);

    const { transfers } = await json<{ transfers: { kind: string; receivedByName: string | null; receivedAmount: number | null }[] }>(
      await admin.get(`/cash/transfers?from=${today()}&to=${today()}`),
    );
    expect(transfers.find((t) => t.kind === 'handover')).toMatchObject({ receivedByName: 'Marites (sister)', receivedAmount: 549000 });

    // Day Close counts everything in the shop: the opening count, today's cash, less the handover.
    const p = await json<Preview>(await desk.get(`/days/${today()}/close-preview`));
    expect(p.totals).toMatchObject({ carriedIn: 500000, cashIn: 50000, transfersOut: 550000, expectedCash: 0 });
  });

  it('lets only the Super Admin remove a handover that never happened once its day is closed, and the Day Close follows', async () => {
    const desk = await loggedIn('receptionist');
    const admin = await loggedIn('super_admin');
    await admin.post('/cash/opening', { amount: 100000 });
    const b = await served(desk, await therapist(admin), 'thai-60');
    await desk.post('/sales', { bookingId: b, payments: cash(50000) });
    const { id } = await json<{ id: string }>(await desk.post('/cash/handovers', { amount: 20000, note: 'Pressed by mistake' }));
    // The money never left the drawer, so the count is over by it.
    expect((await desk.post(`/days/${today()}/close`, { countedCash: 150000 })).status).toBe(200);

    const listed = async () =>
      (await json<{ transfers: { id: string; dayClosed: boolean }[] }>(await admin.get(`/cash/transfers?from=${today()}&to=${today()}`))).transfers.find((t) => t.id === id);
    expect((await listed())?.dayClosed).toBe(true);
    expect((await desk.send('DELETE', `/cash/transfers/${id}`)).status).toBe(409);
    expect((await desk.post(`/cash/handovers/${id}/remove`, { reason: 'No money given' })).status).toBe(403);
    expect((await admin.post(`/cash/handovers/${id}/remove`, { reason: '' })).status).toBe(400);

    expect((await admin.post(`/cash/handovers/${id}/remove`, { reason: 'No money given' })).status).toBe(200);
    expect(await listed()).toBeUndefined();
    const d = await json<{ day: Record<string, unknown>; corrections: { label: string; detail: string; reason: string }[] }>(await admin.get(`/sales/day-detail?day=${today()}`));
    expect(d.day).toMatchObject({ expectedCash: 150000, countedCash: 150000, variance: 0 });
    expect(d.day.closedAt).toBeTruthy();
    // The audit log outlives each test, so other tests' corrections of today are listed too.
    expect(d.corrections.filter((x) => x.label === 'Handover removed')).toEqual([expect.objectContaining({ detail: '₱200.00', reason: 'No money given' })]);
    const s = await json<Summary>(await admin.get('/cash/summary'));
    expect(s).toMatchObject({ salesCash: 150000, waiting: [] });
    expect((await admin.post(`/cash/handovers/${id}/remove`, { reason: 'No money given' })).status).toBe(404);
  });

  it('keeps a handover the owner already confirmed', async () => {
    const admin = await loggedIn('super_admin');
    await admin.post('/cash/opening', { amount: 20000 });
    const { id } = await json<{ id: string }>(await admin.post('/cash/handovers', { amount: 20000 }));
    await admin.post(`/cash/handovers/${id}/receive`, { receivedAmount: 20000, receivedOn: today() });
    expect((await admin.post(`/cash/handovers/${id}/remove`, { reason: 'No money given' })).status).toBe(409);
  });
});

describe('Correcting a start time', () => {
  it('re-prices a sale on a closed day into Happy Hours, and the Day Close follows', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin);
    // A past, closed day with one Swedish (1hr) recorded at 7:00pm at full price, though it really started at 3:00pm.
    const d = new Date(`${today()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 3);
    const day = d.toISOString().slice(0, 10);
    const at = (hhmm: string) => new Date(`${day}T${hhmm}:00+08:00`).toISOString();
    const [bookingId, saleId] = [crypto.randomUUID(), crypto.randomUUID()];
    await env.DB.batch([
      // The seeded promo ends on 2026-11-30; keep it running whatever day the test runs on.
      env.DB.prepare(`UPDATE promos SET valid_to = '2099-12-31' WHERE id = 'happy-hours'`),
      env.DB.prepare(`INSERT OR REPLACE INTO business_days (date, opened_at, closed_at, expected_cash, expected_gcash, counted_cash, variance) VALUES (?, ?, ?, 50000, 0, 50000, 0)`).bind(day, at('14:00'), at('23:30')),
      env.DB.prepare(`INSERT INTO bookings (id, business_day, kind, status, service_id, duration_min, therapist_id, room_id, started_at, done_at, created_at) VALUES (?, ?, 'walk_in', 'done', 'swedish-60', 60, ?, 1, ?, ?, ?)`).bind(bookingId, day, t, at('19:00'), at('20:00'), at('19:00')),
      env.DB.prepare(`INSERT INTO sales (id, booking_id, business_day, service_id, therapist_id, regular_price, discount_type, service_amount, amount_due, commission_bp, commission_amount, created_at) VALUES (?, ?, ?, 'swedish-60', ?, 50000, 'none', 50000, 50000, 3000, 15000, ?)`).bind(saleId, bookingId, day, t, at('20:00')),
      env.DB.prepare(`INSERT INTO payments (id, sale_id, business_day, method, amount, created_at) VALUES (?, ?, ?, 'cash', 50000, ?)`).bind(crypto.randomUUID(), saleId, day, at('20:00')),
    ]);
    const body = { bookingId, startedAt: at('15:00'), reason: 'Entered late; really started at 3pm' };

    expect((await desk.post('/sales/correct-start', body)).status).toBe(403);
    expect((await admin.post('/sales/correct-start', { ...body, startedAt: at('05:00') })).status).toBe(400);
    expect((await admin.post('/sales/correct-start', body)).status).toBe(200);

    const sale = await env.DB.prepare(`SELECT discount_type, amount_due, commission_amount FROM sales WHERE id = ?`).bind(saleId).first();
    expect(sale).toEqual({ discount_type: 'promo', amount_due: 45000, commission_amount: 15000 });
    const pay = await env.DB.prepare(`SELECT amount FROM payments WHERE sale_id = ?`).bind(saleId).first<{ amount: number }>();
    expect(pay?.amount).toBe(45000);
    const b = await env.DB.prepare(`SELECT started_at, done_at FROM bookings WHERE id = ?`).bind(bookingId).first();
    expect(b).toEqual({ started_at: at('15:00'), done_at: at('16:00') });
    // The day still shows what was counted; it now expected ₱50 less, so it reads ₱50 over until the count is corrected.
    type Detail = { day: { expectedCash: number; countedCash: number; variance: number }; services: { bookingId: string; startedAt: string; sale: { amountDue: number } | null }[] };
    let detail = await (await admin.get(`/sales/day-detail?day=${day}`)).json<Detail>();
    expect(detail.day).toMatchObject({ expectedCash: 45000, countedCash: 50000, variance: 5000 });
    expect(detail.services.find((s) => s.bookingId === bookingId)).toMatchObject({ startedAt: at('15:00'), sale: { amountDue: 45000 } });

    expect((await desk.post(`/days/${day}/counted`, { countedCash: 45000, reason: 'Recount' })).status).toBe(403);
    expect((await admin.post(`/days/${day}/counted`, { countedCash: 45000, reason: 'What was really in the drawer' })).status).toBe(200);
    detail = await (await admin.get(`/sales/day-detail?day=${day}`)).json<Detail>();
    expect(detail.day).toMatchObject({ countedCash: 45000, variance: 0 });
  });
});

describe('Correcting a service', () => {
  it('re-prices a sale on a closed day as the Service really served, and its Commission follows', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin);
    const d = new Date(`${today()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 2);
    const day = d.toISOString().slice(0, 10);
    const at = (hhmm: string) => new Date(`${day}T${hhmm}:00+08:00`).toISOString();
    const [bookingId, saleId, voucherBooking, voucherSale] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    await env.DB.batch([
      env.DB.prepare(`INSERT OR REPLACE INTO business_days (date, opened_at, closed_at, expected_cash, expected_gcash, counted_cash, variance) VALUES (?, ?, ?, 50000, 0, 70000, 20000)`).bind(day, at('14:00'), at('23:30')),
      env.DB.prepare(`INSERT INTO bookings (id, business_day, kind, status, service_id, duration_min, therapist_id, room_id, started_at, done_at, created_at) VALUES (?, ?, 'walk_in', 'done', 'swedish-60', 60, ?, 1, ?, ?, ?)`).bind(bookingId, day, t, at('19:00'), at('20:00'), at('19:00')),
      env.DB.prepare(`INSERT INTO sales (id, booking_id, business_day, service_id, therapist_id, regular_price, discount_type, service_amount, amount_due, commission_bp, commission_amount, created_at) VALUES (?, ?, ?, 'swedish-60', ?, 50000, 'none', 50000, 50000, 3000, 15000, ?)`).bind(saleId, bookingId, day, t, at('20:00')),
      env.DB.prepare(`INSERT INTO payments (id, sale_id, business_day, method, amount, created_at) VALUES (?, ?, ?, 'cash', 50000, ?)`).bind(crypto.randomUUID(), saleId, day, at('20:00')),
      env.DB.prepare(`INSERT INTO bookings (id, business_day, kind, status, service_id, duration_min, therapist_id, room_id, started_at, done_at, created_at) VALUES (?, ?, 'walk_in', 'done', 'swedish-60', 60, ?, 2, ?, ?, ?)`).bind(voucherBooking, day, t, at('15:00'), at('16:00'), at('15:00')),
      env.DB.prepare(`INSERT INTO sales (id, booking_id, business_day, service_id, therapist_id, regular_price, discount_type, discount_amount, service_amount, amount_due, focKind, commission_bp, commission_amount, created_at) VALUES (?, ?, ?, 'swedish-60', ?, 50000, 'voucher', 50000, 0, 0, 'voucher', 3000, 15000, ?)`.replace('focKind', 'foc_kind')).bind(voucherSale, voucherBooking, day, t, at('16:00')),
    ]);
    const body = { bookingId, serviceId: 'aroma-90', reason: 'Was really the 90-minute Aroma' };

    expect((await desk.post('/sales/correct-service', body)).status).toBe(403);
    expect((await admin.post('/sales/correct-service', { ...body, bookingId: voucherBooking })).status).toBe(409);
    expect((await admin.post('/sales/correct-service', body)).status).toBe(200);

    // ₱700 at full price; Commission 30% of ₱700 less the ₱50 Set-aside.
    const sale = await env.DB.prepare(`SELECT service_id, regular_price, amount_due, commission_amount FROM sales WHERE id = ?`).bind(saleId).first();
    expect(sale).toEqual({ service_id: 'aroma-90', regular_price: 70000, amount_due: 70000, commission_amount: 19500 });
    const pay = await env.DB.prepare(`SELECT amount FROM payments WHERE sale_id = ?`).bind(saleId).first<{ amount: number }>();
    expect(pay?.amount).toBe(70000);
    const b = await env.DB.prepare(`SELECT service_id, started_at, done_at FROM bookings WHERE id = ?`).bind(bookingId).first();
    expect(b).toEqual({ service_id: 'aroma-90', started_at: at('19:00'), done_at: at('20:30') });
    // The Day Close expected ₱200 more, so the ₱200 it was over is explained.
    const closed = await env.DB.prepare(`SELECT expected_cash, counted_cash, variance FROM business_days WHERE date = ?`).bind(day).first();
    expect(closed).toEqual({ expected_cash: 70000, counted_cash: 70000, variance: 0 });
  });
});

describe('Removing added time', () => {
  it('takes the latest steps off a sale on a closed day, and its payment, Commission and Day Close follow', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin);
    const d = new Date(`${today()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    const day = d.toISOString().slice(0, 10);
    const at = (hhmm: string) => new Date(`${day}T${hhmm}:00+08:00`).toISOString();
    const [bookingId, saleId] = [crypto.randomUUID(), crypto.randomUUID()];
    // A Swedish (1hr) entered as 3 hours: four 30-minute steps at ₱250 added, ₱1,500 paid in cash; really 2 hours.
    const step = (i: number) =>
      env.DB.prepare(`INSERT INTO booking_top_ups (id, booking_id, minutes, price, part, created_at) VALUES (?, ?, 30, 25000, NULL, ?)`).bind(crypto.randomUUID(), bookingId, at(`19:${10 + i}`));
    await env.DB.batch([
      env.DB.prepare(`INSERT OR REPLACE INTO business_days (date, opened_at, closed_at, expected_cash, expected_gcash, counted_cash, variance) VALUES (?, ?, ?, 150000, 0, 150000, 0)`).bind(day, at('14:00'), at('23:30')),
      env.DB.prepare(`INSERT INTO bookings (id, business_day, kind, status, service_id, duration_min, therapist_id, room_id, started_at, done_at, created_at) VALUES (?, ?, 'walk_in', 'done', 'swedish-60', 180, ?, 1, ?, ?, ?)`).bind(bookingId, day, t, at('19:00'), at('22:00'), at('19:00')),
      step(0), step(1), step(2), step(3),
      env.DB.prepare(`INSERT INTO sales (id, booking_id, business_day, service_id, therapist_id, regular_price, top_ups_total, discount_type, service_amount, amount_due, commission_bp, commission_amount, created_at) VALUES (?, ?, ?, 'swedish-60', ?, 150000, 100000, 'none', 150000, 150000, 3000, 45000, ?)`).bind(saleId, bookingId, day, t, at('22:00')),
      env.DB.prepare(`INSERT INTO payments (id, sale_id, business_day, method, amount, created_at) VALUES (?, ?, ?, 'cash', 150000, ?)`).bind(crypto.randomUUID(), saleId, day, at('22:00')),
    ]);
    type Detail = { services: { bookingId: string; addedMin: number }[] };
    const before = await (await admin.get(`/sales/day-detail?day=${day}`)).json<Detail>();
    expect(before.services.find((s) => s.bookingId === bookingId)?.addedMin).toBe(120);
    const body = { bookingId, minutes: 60, reason: 'Entered 3 hours; the guest had 2' };

    expect((await desk.post('/sales/remove-added-time', body)).status).toBe(403);
    expect((await admin.post('/sales/remove-added-time', { ...body, minutes: 45 })).status).toBe(400);
    expect((await admin.post('/sales/remove-added-time', { ...body, minutes: 150 })).status).toBe(400);
    expect((await admin.post('/sales/correct-service', { bookingId, serviceId: 'aroma-90', reason: 'Try it first' })).status).toBe(409);
    expect((await admin.post('/sales/remove-added-time', body)).status).toBe(200);

    // ₱500 + 2 × ₱250 = ₱1,000; Commission 30%.
    const sale = await env.DB.prepare(`SELECT regular_price, top_ups_total, amount_due, commission_amount FROM sales WHERE id = ?`).bind(saleId).first();
    expect(sale).toEqual({ regular_price: 100000, top_ups_total: 50000, amount_due: 100000, commission_amount: 30000 });
    const pay = await env.DB.prepare(`SELECT amount FROM payments WHERE sale_id = ?`).bind(saleId).first<{ amount: number }>();
    expect(pay?.amount).toBe(100000);
    const b = await env.DB.prepare(`SELECT duration_min, done_at FROM bookings WHERE id = ?`).bind(bookingId).first();
    expect(b).toEqual({ duration_min: 120, done_at: at('21:00') });
    const steps = await env.DB.prepare(`SELECT created_at FROM booking_top_ups WHERE booking_id = ? ORDER BY created_at`).bind(bookingId).all<{ created_at: string }>();
    expect(steps.results.map((s) => s.created_at)).toEqual([at('19:10'), at('19:11')]);
    // Expected ₱500 less; the count stays, so the day reads ₱500 over until the count is corrected.
    const closed = await env.DB.prepare(`SELECT expected_cash, counted_cash, variance FROM business_days WHERE date = ?`).bind(day).first();
    expect(closed).toEqual({ expected_cash: 100000, counted_cash: 150000, variance: 50000 });
    const audit = await env.DB.prepare(`SELECT reason FROM audit_log WHERE action = 'sale.remove_added_time' AND entity_id = ?`).bind(saleId).first<{ reason: string }>();
    expect(audit?.reason).toBe(body.reason);

    // Removing the rest leaves no added time to remove.
    expect((await admin.post('/sales/remove-added-time', body)).status).toBe(200);
    expect((await admin.post('/sales/remove-added-time', { ...body, minutes: 30 })).status).toBe(409);
  });
});

describe('An Added Service entered by mistake', () => {
  type Board = { rotation: { staffId: string; status: string }[]; bookings: { id: string; status: string }[] };
  type Attention = { items: { key: string; tone: string; title: string }[] };
  const board = async (c: Client) => json<Board>(await c.get('/front-desk'));
  const cancelledItem = async (admin: Client) => (await json<Attention>(await admin.get('/attention'))).items.find((i) => i.key === 'cancelled-added');

  it('is removed by the Super Admin once paid, even on a closed day, and counts nowhere', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin);
    const d = new Date(`${today()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    const day = d.toISOString().slice(0, 10);
    const at = (hhmm: string) => new Date(`${day}T${hhmm}:00+08:00`).toISOString();
    const [first, added, firstSale, addedSale] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    // A Swedish (₱500) with a 2-hour Swedish (₱1,000) added by mistake; the Guest paid ₱500 and the day closed ₱1,000 short.
    const booking = (id: string, parent: string | null, from: string, to: string, min: number) =>
      env.DB.prepare(`INSERT INTO bookings (id, business_day, kind, status, parent_booking_id, service_id, duration_min, therapist_id, room_id, started_at, done_at, created_at) VALUES (?, ?, 'walk_in', 'done', ?, 'swedish-60', ?, ?, 1, ?, ?, ?)`).bind(
        id, day, parent, min, t, at(from), at(to), at(from),
      );
    const sale = (id: string, bookingId: string, amount: number) =>
      env.DB.prepare(`INSERT INTO sales (id, booking_id, business_day, service_id, therapist_id, regular_price, discount_type, service_amount, amount_due, commission_bp, commission_amount, created_at) VALUES (?, ?, ?, 'swedish-60', ?, ?, 'none', ?, ?, 3000, ?, ?)`).bind(
        id, bookingId, day, t, amount, amount, amount, amount * 0.3, at('22:00'),
      );
    const paid = (saleId: string, amount: number) => env.DB.prepare(`INSERT INTO payments (id, sale_id, business_day, method, amount, created_at) VALUES (?, ?, ?, 'cash', ?, ?)`).bind(crypto.randomUUID(), saleId, day, amount, at('22:00'));
    await env.DB.batch([
      env.DB.prepare(`INSERT OR REPLACE INTO business_days (date, opened_at, closed_at, expected_cash, expected_gcash, counted_cash, variance) VALUES (?, ?, ?, 150000, 0, 50000, -100000)`).bind(day, at('14:00'), at('23:30')),
      booking(first, null, '19:00', '20:00', 60),
      booking(added, first, '20:00', '22:00', 120),
      sale(firstSale, first, 50000),
      sale(addedSale, added, 100000),
      paid(firstSale, 50000),
      paid(addedSale, 100000),
    ]);
    type Detail = { services: { bookingId: string; addedService: boolean }[] };
    const detail = await (await admin.get(`/sales/day-detail?day=${day}`)).json<Detail>();
    expect(detail.services.map((s) => [s.bookingId, s.addedService])).toEqual([[first, false], [added, true]]);
    const body = { bookingId: added, reason: 'Added to the wrong guest' };

    expect((await desk.post('/sales/remove-service', body)).status).toBe(403);
    // Paid, so the desk can't cancel it.
    expect((await desk.post(`/bookings/${added}/cancel`, { reason: 'Wrong guest' })).status).toBe(409);
    // The Guest's first service stays.
    expect((await admin.post('/sales/remove-service', { ...body, bookingId: first })).status).toBe(409);
    expect((await admin.post('/sales/remove-service', body)).status).toBe(200);

    const s = await env.DB.prepare(`SELECT status, void_reason FROM sales WHERE id = ?`).bind(addedSale).first();
    expect(s).toEqual({ status: 'voided', void_reason: body.reason });
    const b = await env.DB.prepare(`SELECT status, started_at, done_at FROM bookings WHERE id = ?`).bind(added).first();
    expect(b).toEqual({ status: 'cancelled', started_at: at('20:00'), done_at: at('22:00') });
    // Expected ₱1,000 less; the ₱500 counted stays, so the day is no longer short.
    const closed = await env.DB.prepare(`SELECT expected_cash, counted_cash, variance FROM business_days WHERE date = ?`).bind(day).first();
    expect(closed).toEqual({ expected_cash: 50000, counted_cash: 50000, variance: 0 });
    // The day's sales show only the real service.
    const { sales } = await json<{ sales: { id: string; status: string }[] }>(await admin.get(`/sales?day=${day}`));
    expect(sales.filter((x) => x.status === 'paid').map((x) => x.id)).toEqual([firstSale]);
    const audit = await env.DB.prepare(`SELECT reason FROM audit_log WHERE action = 'sale.remove_service' AND entity_id = ?`).bind(addedSale).first<{ reason: string }>();
    expect(audit?.reason).toBe(body.reason);
    // The Super Admin did it, so nothing waits on Needs Attention; and it can't be removed twice.
    expect(await cancelledItem(admin)).toBeUndefined();
    expect((await admin.post('/sales/remove-service', body)).status).toBe(409);
  });

  it('can be cancelled by the desk before payment, the last one first, and waits on Needs Attention', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin);
    const other = await therapist(admin);
    const { id: first } = await json<{ id: string }>(await desk.post('/bookings', { kind: 'walk_in', serviceId: 'swedish-60' }));
    const s = await json<{ therapist: { staffId: string } | null; room: { roomId: number; flexMode: string | null } }>(await desk.get(`/bookings/${first}/suggest`));
    await desk.post(`/bookings/${first}/start`, { therapistId: t, roomId: s.room.roomId, flexMode: s.room.flexMode, overrideReason: s.therapist?.staffId === t ? undefined : 'test' });
    const { id: second } = await json<{ id: string }>(await desk.post(`/bookings/${first}/add-service`, { serviceId: 'swedish-60' }));
    expect(await json(await desk.post(`/bookings/${first}/done`))).toMatchObject({ startedNext: second });
    const { id: third } = await json<{ id: string }>(await desk.post(`/bookings/${second}/add-service`, { serviceId: 'foot-30' }));

    // The first, already done, is not an Added Service.
    expect((await desk.post(`/bookings/${first}/cancel`, { reason: 'Wrong guest' })).status).toBe(409);
    // The last one first.
    expect(await json(await desk.post(`/bookings/${second}/cancel`, { reason: 'Wrong guest' }))).toMatchObject({ error: 'service_after' });
    expect((await desk.post(`/bookings/${third}/cancel`, { reason: 'Guest changed their mind' })).status).toBe(200);
    expect(await cancelledItem(admin)).toMatchObject({ tone: 'normal' });

    // Under way for 30 minutes: past the free minutes, so it reaches the Super Admin in red.
    await env.DB.prepare(`UPDATE bookings SET started_at = ? WHERE id = ?`).bind(new Date(Date.now() - 30 * 60_000).toISOString(), second).run();
    expect((await desk.post(`/bookings/${second}/cancel`, { reason: 'Entered by mistake' })).status).toBe(200);
    // Had the first ended before anyone clocked in, only the cancelled one keeps the therapist at the back.
    const early = new Date(Date.now() - 3 * 3600_000).toISOString();
    await env.DB.prepare(`UPDATE bookings SET started_at = ?, done_at = ? WHERE id = ?`).bind(early, early, first).run();
    const b = await board(desk);
    expect(b.bookings.find((x) => x.id === second)?.status).toBe('cancelled');
    // The therapist is free again, behind the other one: the Rotation place it cost stays.
    expect(b.rotation.find((r) => r.staffId === t)?.status).toBe('free');
    expect(b.rotation.map((r) => r.staffId)).toEqual([other, t]);

    // The stay checks out without it.
    const q = await json<Quote>(await desk.post('/sales/quote', { bookingId: first }));
    expect((await desk.post('/sales/stay', { items: [{ bookingId: first }], payments: cash(q.amountDue) })).status).toBe(201);

    expect(await cancelledItem(admin)).toMatchObject({ tone: 'urgent', title: '2 added services cancelled by the desk' });
    expect((await desk.get('/bookings/cancelled-added')).status).toBe(403);
    const { entries } = await json<{ entries: { id: string; ranMin: number; cancelReason: string }[] }>(await admin.get('/bookings/cancelled-added'));
    expect(entries.map((e) => [e.id, e.ranMin >= 30])).toEqual(expect.arrayContaining([[second, true], [third, false]]));
    expect((await admin.post('/bookings/cancelled-added/checked', { ids: entries.map((e) => e.id) })).status).toBe(200);
    expect(await cancelledItem(admin)).toBeUndefined();
  });
});

describe('A forgotten Added Service', () => {
  it('is added by the Super Admin after the last service of a paid stay, even on a closed day', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin);
    const other = await therapist(admin);
    const d = new Date(`${today()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    const day = d.toISOString().slice(0, 10);
    const at = (hhmm: string) => new Date(`${day}T${hhmm}:00+08:00`).toISOString();
    const [first, firstSale, otherGuest] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    // A C1 (₱700) paid in cash; the Guest also had 30 minutes of Back Massage (₱250) that was never recorded, so the day closed ₱250 over.
    await env.DB.batch([
      env.DB.prepare(`INSERT OR REPLACE INTO business_days (date, opened_at, closed_at, expected_cash, expected_gcash, counted_cash, variance, close_note) VALUES (?, ?, ?, 70000, 0, 95000, 25000, 'Over by the back massage')`).bind(day, at('14:00'), at('23:30')),
      env.DB.prepare(`INSERT INTO bookings (id, business_day, kind, status, service_id, duration_min, therapist_id, room_id, guest_name, started_at, done_at, created_at) VALUES (?, ?, 'walk_in', 'done', 'c1', 90, ?, 3, 'Guest A', ?, ?, ?)`).bind(first, day, t, at('18:16'), at('19:46'), at('18:16')),
      env.DB.prepare(`INSERT INTO sales (id, booking_id, business_day, service_id, therapist_id, regular_price, discount_type, service_amount, amount_due, commission_bp, commission_amount, created_at) VALUES (?, ?, ?, 'c1', ?, 70000, 'none', 70000, 70000, 3000, 21000, ?)`).bind(firstSale, first, day, t, at('19:50')),
      env.DB.prepare(`INSERT INTO payments (id, sale_id, business_day, method, amount, created_at) VALUES (?, ?, ?, 'cash', 70000, ?)`).bind(crypto.randomUUID(), firstSale, day, at('19:50')),
      // Another Guest in Room 3 from 8:00 PM.
      env.DB.prepare(`INSERT INTO bookings (id, business_day, kind, status, service_id, duration_min, therapist_id, room_id, guest_name, started_at, done_at, created_at) VALUES (?, ?, 'walk_in', 'done', 'swedish-60', 60, ?, 3, 'Guest B', ?, ?, ?)`).bind(otherGuest, day, other, at('20:30'), at('21:30'), at('20:30')),
    ]);
    const body = { afterBookingId: first, serviceId: 'back-30', reason: 'Desk forgot her 30 minutes' };

    expect((await desk.post('/sales/add-service', body)).status).toBe(403);
    // Room 3 had the other Guest at 8:30 PM.
    expect(await json(await admin.post('/sales/add-service', { ...body, startedAt: at('20:20') }))).toMatchObject({ error: 'busy' });
    // A preview writes nothing and shows what the day becomes.
    const preview = await json<{ amountDue: number; startedAt: string; day: { expectedCash: number; variance: number } }>(await admin.post('/sales/add-service', { ...body, preview: true }));
    expect(preview).toMatchObject({ amountDue: 25000, startedAt: at('19:46'), day: { expectedCash: 95000, variance: 0 } });
    expect((await admin.post('/sales/add-service', { ...body, reason: '' })).status).toBe(400);

    const res = await admin.post('/sales/add-service', body);
    expect(res.status).toBe(201);
    const { bookingId, saleId } = await json<{ bookingId: string; saleId: string }>(res);
    const b = await env.DB.prepare(`SELECT status, parent_booking_id, service_id, therapist_id, room_id, guest_name, started_at, done_at FROM bookings WHERE id = ?`).bind(bookingId).first();
    expect(b).toEqual({ status: 'done', parent_booking_id: first, service_id: 'back-30', therapist_id: t, room_id: 3, guest_name: 'Guest A', started_at: at('19:46'), done_at: at('20:16') });
    const sale = await env.DB.prepare(`SELECT status, amount_due, commission_amount FROM sales WHERE id = ?`).bind(saleId).first<{ status: string; amount_due: number; commission_amount: number }>();
    expect(sale).toMatchObject({ status: 'paid', amount_due: 25000 });
    expect(sale!.commission_amount).toBeGreaterThan(0);
    const pay = await env.DB.prepare(`SELECT method, amount FROM payments WHERE sale_id = ?`).bind(saleId).first();
    expect(pay).toEqual({ method: 'cash', amount: 25000 });
    // Expected ₱250 more; the count stays, so the day is no longer over.
    const closed = await env.DB.prepare(`SELECT expected_cash, counted_cash, variance FROM business_days WHERE date = ?`).bind(day).first();
    expect(closed).toEqual({ expected_cash: 95000, counted_cash: 95000, variance: 0 });

    // It now ends the stay: it shows as an Added Service, and nothing more goes after the C1.
    type Detail = { day: { closeNote: string | null }; services: { bookingId: string; addedService: boolean; last: boolean }[] };
    const detail = await json<Detail>(await admin.get(`/sales/day-detail?day=${day}`));
    expect(detail.day.closeNote).toBe('Over by the back massage');
    expect(detail.services.filter((s) => s.bookingId !== otherGuest).map((s) => [s.bookingId, s.addedService, s.last])).toEqual([
      [first, false, false],
      [bookingId, true, true],
    ]);
    expect(await json(await admin.post('/sales/add-service', body))).toMatchObject({ error: 'not_last' });
    // The Daily sales report shows the close note.
    const { report } = await json<{ report: { rows: { date: string; closeNote: string | null }[] } }>(await admin.get(`/reports/daily-sales?from=${day}&to=${day}`));
    expect(report.rows.find((r) => r.date === day)?.closeNote).toBe('Over by the back massage');
  });
});

describe('Laundry Breakdown', () => {
  it('records Laundry day by day and pays their total from Sales Cash', async () => {
    const desk = await loggedIn('receptionist');
    const d = new Date(`${today()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    const yesterday = d.toISOString().slice(0, 10);
    // An amount typed for Laundry is not enough: it needs its days.
    expect((await desk.post('/cash-outs', { category: 'laundry', amount: 30000, purpose: 'Laundry' })).status).toBe(400);
    expect((await desk.post('/cash-outs', { category: 'laundry', days: [{ day: '2026-01-01', amount: 100 }] })).status).toBe(400);
    expect((await desk.post('/cash-outs', { category: 'laundry', days: [{ day: yesterday, amount: 100 }, { day: yesterday, amount: 100 }] })).status).toBe(400);

    const res = await desk.post('/cash-outs', { category: 'laundry', days: [{ day: today(), amount: 22000 }, { day: yesterday, amount: 18000 }] });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ amount: 40000 });
    const { cashOuts } = await json<{ cashOuts: { id: string; category: string; amount: number; source: string; breakdown: { day: string; amount: number }[] | null }[] }>(await desk.get(`/cash-outs?day=${today()}`));
    expect(cashOuts.find((c) => c.category === 'laundry' && c.amount === 40000)).toMatchObject({
      source: 'sales',
      breakdown: [
        { day: yesterday, amount: 18000 },
        { day: today(), amount: 22000 },
      ],
    });
    const paid = await json<{ days: string[] }>(await desk.get('/cash-outs/laundry-paid-days'));
    expect(paid.days).toEqual(expect.arrayContaining([yesterday, today()]));
  });
});

describe('Correcting a room', () => {
  it('records the Room a finished service was really in, unless another guest was there then', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin);
    const day = '2026-11-10';
    const at = (hhmm: string) => new Date(`${day}T${hhmm}:00+08:00`).toISOString();
    const [mine, other] = [crypto.randomUUID(), crypto.randomUUID()];
    const insert = (id: string, room: number, from: string, to: string, guest: string) =>
      env.DB.prepare(`INSERT INTO bookings (id, business_day, kind, status, service_id, duration_min, therapist_id, room_id, guest_name, started_at, done_at, created_at) VALUES (?, ?, 'walk_in', 'done', 'swedish-60', 60, ?, ?, ?, ?, ?, ?)`).bind(
        id, day, t, room, guest, at(from), at(to), at(from),
      );
    await env.DB.batch([insert(mine, 2, '15:00', '16:00', 'Lia Santos'), insert(other, 4, '15:30', '16:30', 'Ben Cruz')]);
    const body = { bookingId: mine, roomId: 3, reason: 'Guest was in Room 3; left a watch' };

    expect((await desk.post('/sales/correct-room', body)).status).toBe(403);
    // Room 4 had another guest from 3:30pm.
    expect((await admin.post('/sales/correct-room', { ...body, roomId: 4 })).status).toBe(409);
    expect((await admin.post('/sales/correct-room', body)).status).toBe(200);
    const row = await env.DB.prepare(`SELECT room_id FROM bookings WHERE id = ?`).bind(mine).first<{ room_id: number }>();
    expect(row?.room_id).toBe(3);

    type Detail = { services: { bookingId: string; roomId: number; roomName: string }[] };
    const detail = await (await admin.get(`/sales/day-detail?day=${day}`)).json<Detail>();
    expect(detail.services.find((s) => s.bookingId === mine)).toMatchObject({ roomId: 3, roomName: 'Room 3' });
    const audit = await env.DB.prepare(`SELECT reason FROM audit_log WHERE action = 'booking.correct_room' AND entity_id = ?`).bind(mine).first<{ reason: string }>();
    expect(audit?.reason).toBe(body.reason);
  });
});

describe('Correcting a payment method', () => {
  type Line = { id: string; method: string; amount: number; gcashRef: string | null };
  type Detail = {
    day: { expectedCash: number; expectedGcash: number; countedCash: number; variance: number };
    services: { bookingId: string; sale: { payments: Line[] } | null }[];
    voucherSales: { id: string; serials: string[]; total: number; payments: Line[] }[];
    corrections: { label: string; detail: string | null; reason: string | null; byName: string | null; counted: { before: number | null; after: number | null } | null }[];
  };

  it('moves a closed day’s Cash to GCash when a sale was entered as the wrong method; Commission stays', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await therapist(admin);
    const d = new Date(`${today()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 2);
    const day = d.toISOString().slice(0, 10);
    const at = (hhmm: string) => new Date(`${day}T${hhmm}:00+08:00`).toISOString();
    const [bookingId, saleId, paymentId] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    // ₱750 paid by the companion's GCash but entered as cash: the count came up ₱750 short.
    await env.DB.batch([
      env.DB.prepare(`INSERT OR REPLACE INTO business_days (date, opened_at, closed_at, expected_cash, expected_gcash, counted_cash, variance) VALUES (?, ?, ?, 75000, 0, 0, -75000)`).bind(day, at('14:00'), at('23:30')),
      env.DB.prepare(`INSERT INTO bookings (id, business_day, kind, status, service_id, duration_min, therapist_id, room_id, started_at, done_at, created_at) VALUES (?, ?, 'walk_in', 'done', 'swedish-60', 60, ?, 1, ?, ?, ?)`).bind(bookingId, day, t, at('19:00'), at('20:00'), at('19:00')),
      env.DB.prepare(`INSERT INTO sales (id, booking_id, business_day, service_id, therapist_id, regular_price, discount_type, service_amount, amount_due, commission_bp, commission_amount, created_at) VALUES (?, ?, ?, 'swedish-60', ?, 75000, 'none', 75000, 75000, 3000, 22500, ?)`).bind(saleId, bookingId, day, t, at('20:00')),
      env.DB.prepare(`INSERT INTO payments (id, sale_id, business_day, method, amount, created_at) VALUES (?, ?, ?, 'cash', 75000, ?)`).bind(paymentId, saleId, day, at('20:00')),
    ]);
    const body = { kind: 'sale', paymentId, method: 'gcash', gcashRef: '1029 384 756', reason: 'Companion paid both by GCash' };

    expect((await desk.post('/sales/correct-payment', body)).status).toBe(403);
    expect((await admin.post('/sales/correct-payment', { ...body, gcashRef: ' ' })).status).toBe(400);
    expect((await admin.post('/sales/correct-payment', { ...body, method: 'cash', gcashRef: null })).status).toBe(400); // already cash
    expect((await admin.post('/sales/correct-payment', body)).status).toBe(200);

    let detail = await (await admin.get(`/sales/day-detail?day=${day}`)).json<Detail>();
    expect(detail.day).toMatchObject({ expectedCash: 0, expectedGcash: 75000, countedCash: 0, variance: 0 });
    expect(detail.services.find((s) => s.bookingId === bookingId)?.sale?.payments).toEqual([{ id: paymentId, method: 'gcash', amount: 75000, gcashRef: '1029 384 756' }]);
    const sale = await env.DB.prepare(`SELECT amount_due, commission_amount FROM sales WHERE id = ?`).bind(saleId).first();
    expect(sale).toEqual({ amount_due: 75000, commission_amount: 22500 });
    const audit = await env.DB.prepare(`SELECT reason, before_json FROM audit_log WHERE action = 'payment.correct_method' AND entity_id = ?`).bind(paymentId).first<{ reason: string; before_json: string }>();
    expect(audit?.reason).toBe(body.reason);
    expect(JSON.parse(audit!.before_json)).toEqual({ method: 'cash', gcashRef: null });

    // And back to cash: the reference goes, the count moves back.
    expect((await admin.post('/sales/correct-payment', { ...body, method: 'cash', gcashRef: 'ignored', reason: 'Was cash after all' })).status).toBe(200);
    detail = await (await admin.get(`/sales/day-detail?day=${day}`)).json<Detail>();
    expect(detail.day).toMatchObject({ expectedCash: 75000, expectedGcash: 0, variance: -75000 });
    expect(detail.services.find((s) => s.bookingId === bookingId)?.sale?.payments[0]).toMatchObject({ method: 'cash', gcashRef: null });

    // Every correction to the day is listed, oldest first, with what changed, the count and the reason.
    expect((await admin.post(`/days/${day}/counted`, { countedCash: 75000, reason: 'Recounted the drawer' })).status).toBe(200);
    detail = await (await admin.get(`/sales/day-detail?day=${day}`)).json<Detail>();
    expect(detail.corrections.map((x) => [x.label, x.detail, x.reason])).toEqual([
      ['Payment method corrected', 'Swedish Massage · Cash → GCash', 'Companion paid both by GCash'],
      ['Payment method corrected', 'Swedish Massage · GCash → Cash', 'Was cash after all'],
      ['Cash count corrected', 'Count ₱0.00 → ₱750.00', 'Recounted the drawer'],
    ]);
    expect(detail.corrections[2]).toMatchObject({ counted: { before: 0, after: 75000 } });
    expect(detail.corrections[0]!.byName).toBeTruthy();
    // Another day lists none of them.
    const other = await (await admin.get(`/sales/day-detail?day=${today()}`)).json<Detail>();
    expect(other.corrections.filter((x) => ['Companion paid both by GCash', 'Was cash after all', 'Recounted the drawer'].includes(x.reason ?? ''))).toEqual([]);
  });

  it('corrects a Voucher sale’s payment, which the open day’s Day Close then counts as GCash', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const cards = await cardsAtShop(admin, desk, 'thai-60', 11, 11);
    const { id } = await json<Issued>(await sell(desk, 'thai-60', 1, cards, cash(50000)));

    const detail = await (await admin.get(`/sales/day-detail?day=${today()}`)).json<Detail>();
    const sold = detail.voucherSales.find((v) => v.id === id)!;
    expect(sold).toMatchObject({ serials: cards, total: 50000, payments: [{ method: 'cash', amount: 50000, gcashRef: null }] });
    const body = { kind: 'voucher_sale', paymentId: sold.payments[0]!.id, method: 'gcash', gcashRef: 'V77', reason: 'Paid by GCash' };
    expect((await admin.post('/sales/correct-payment', { ...body, kind: 'sale' })).status).toBe(404);
    expect((await admin.post('/sales/correct-payment', body)).status).toBe(200);

    const p = await json<Preview>(await desk.get(`/days/${today()}/close-preview`));
    expect(p.totals).toMatchObject({ cashIn: 0, gcashIn: 50000 });
    const audit = await env.DB.prepare(`SELECT reason FROM audit_log WHERE action = 'voucher_payment.correct_method' AND entity_id = ?`).bind(body.paymentId).first<{ reason: string }>();
    expect(audit?.reason).toBe('Paid by GCash');
  });
});
