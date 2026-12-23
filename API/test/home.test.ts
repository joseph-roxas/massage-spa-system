import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { businessDayOf } from '@spa/domain';
import { loggedIn, PERSON, type Client } from './helpers';

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

let n = 0;
async function therapist(admin: Client): Promise<string> {
  const name = `H${++n}`;
  const { id } = await json<{ id: string }>(
    await admin.post('/settings/staff', { ...PERSON, firstName: name, lastName: 'Test', displayName: name, kind: 'therapist', therapistClass: 'regular' }),
  );
  await admin.post(`/settings/staff/${id}/pin`, { pin: '1234' });
  await admin.post('/clock/punch', { staffId: id, pin: '1234', action: 'in' });
  return id;
}

const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const today = () => businessDayOf(new Date());

type Board = { rotation: { staffId: string; status: string; outOnHome: boolean }[]; homeTrips: { id: string; status: string; guestFlag: unknown }[] };
type Preview = { blockers: { bookingId: string; status: string }[]; totals: { expectedCash: number; expectedGcash: number } };
type Sale = { id: string; homeTripId: string | null; serviceId: string; therapistId: string; regularPrice: number; setAside: number; discountType: string; amountDue: number; commissionAmount: number; payments: { method: string; amount: number }[] };

const preview = async (c: Client) => json<Preview>(await c.get(`/days/${today()}/close-preview`));
/** Opens today's Business Day: Petty cash comes from its own fund, so Sales Cash is untouched. */
const openToday = (c: Client) => c.post('/cash-outs', { category: 'petty_cash', amount: 100, purpose: 'Open the day' });

async function book(desk: Client, lines: { guestName: string; serviceId: string; therapistId: string; extraSteps?: number }[], extra: Record<string, unknown> = {}) {
  const res = await desk.post('/home-trips', { scheduledAt: inMinutes(60), contactName: 'Ana Cruz', contactPhone: '0917 000 0000', address: 'Unit 5, Sample Tower', saveGuest: true, differentGuest: true, lines, ...extra });
  expect(res.status).toBe(201);
  return (await json<{ id: string }>(res)).id;
}

async function aromaPrice(c: Client): Promise<number> {
  const { services } = await json<{ services: { id: string; currentPrice: number | null }[] }>(await c.get('/catalogue/services'));
  return services.find((s) => s.id === 'aroma-90')!.currentPrice!;
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`UPDATE dtr SET clock_out = ? WHERE clock_out IS NULL`).bind(new Date().toISOString()),
    env.DB.prepare(`UPDATE vouchers SET redeemed_sale_id = NULL`),
    env.DB.prepare(`UPDATE guests SET unpaid_flag_at = NULL, unpaid_flag_note = NULL`),
    env.DB.prepare(`DELETE FROM payments`),
    env.DB.prepare(`DELETE FROM booking_top_ups`),
    env.DB.prepare(`DELETE FROM sales`),
    env.DB.prepare(`DELETE FROM cash_outs`),
    env.DB.prepare(`DELETE FROM cash_transfers`),
    env.DB.prepare(`DELETE FROM bookings`),
    env.DB.prepare(`DELETE FROM home_trip_staff`),
    env.DB.prepare(`DELETE FROM home_trip_lines`),
    env.DB.prepare(`DELETE FROM home_trips`),
    env.DB.prepare(`DELETE FROM business_days`),
    // An opening count long ago, so the Cash page explains the Sales Cash since then.
    env.DB.prepare(`INSERT INTO cash_transfers (id, kind, amount, business_day, created_at) VALUES ('opening-cash', 'opening', 0, '2020-01-01', '2020-01-01T00:00:00Z')`),
  ]);
});

describe('Home Service', () => {
  it('keeps the Therapists for the booked time, then busy from leaving until back', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    await openToday(desk);
    const [a, b] = [await therapist(admin), await therapist(admin)];
    const id = await book(desk, [{ guestName: 'Ana Cruz', serviceId: 'swedish-60', therapistId: a }]);

    // A reservation at the shop over the trip is refused, and so is a second trip.
    const clash = await desk.post('/bookings', { kind: 'scheduled', serviceId: 'swedish-60', guestName: 'Other', requestedTherapistId: a, scheduledAt: inMinutes(70) });
    expect((await json<{ error: string }>(clash)).error).toBe('therapist_booked');
    const twice = await desk.post('/home-trips', { scheduledAt: inMinutes(90), contactName: 'B', contactPhone: '0918', address: 'Elsewhere', lines: [{ guestName: 'B', serviceId: 'thai-60', therapistId: a }] });
    expect((await json<{ error: string }>(twice)).error).toBe('therapist_booked');

    const before = await preview(desk);
    expect(before.blockers).toEqual([expect.objectContaining({ bookingId: `home:${id}`, status: 'home' })]);
    expect((await desk.post(`/home-trips/${id}/leave`, { fareGiven: 20000 })).status).toBe(200);
    const board = await json<Board>(await desk.get('/front-desk'));
    expect(board.rotation.find((r) => r.staffId === a)).toMatchObject({ status: 'in_service', outOnHome: true });
    expect(board.rotation.find((r) => r.staffId === b)).toMatchObject({ status: 'free', outOnHome: false });
    // The fare left Sales Cash.
    expect((await preview(desk)).totals.expectedCash).toBe(before.totals.expectedCash - 20000);
    // Checkout waits for everyone to be back.
    expect((await json<{ error: string }>(await desk.post(`/home-trips/${id}/unpaid`, { reason: 'Too early', fareBack: 0 }))).error).toBe('wrong_status');

    expect(await json(await desk.post(`/home-trips/${id}/back`, {}))).toMatchObject({ allBack: true });
    const after = await json<Board>(await desk.get('/front-desk'));
    // Back at the end of the Rotation: the trip was their turn.
    expect(after.rotation.map((r) => r.staffId)).toEqual([b, a]);
    expect(after.homeTrips.find((t) => t.id === id)).toMatchObject({ status: 'back' });
  });

  it('checks out what was really done at twice the price, with the Commute apart from sales', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    await openToday(desk);
    const [a, b] = [await therapist(admin), await therapist(admin)];
    const aroma = await aromaPrice(desk);
    const id = await book(desk, [
      { guestName: 'Ana Cruz', serviceId: 'swedish-60', therapistId: a },
      { guestName: 'Ben Cruz', serviceId: 'thai-60', therapistId: b },
    ]);
    const start = await preview(desk);
    await desk.post(`/home-trips/${id}/leave`, { fareGiven: 30000 });
    await desk.post(`/home-trips/${id}/back`, { staffId: a });
    expect(await json(await desk.post(`/home-trips/${id}/back`, { staffId: b }))).toMatchObject({ allBack: true });

    // At the house Ana added 30 minutes and Ben switched to Aromatherapy, as a Senior.
    const lines = [
      { guestName: 'Ana Cruz', serviceId: 'swedish-60', therapistId: a, extraSteps: 1 },
      { guestName: 'Ben Cruz', serviceId: 'aroma-90', therapistId: b, statutory: { kind: 'senior', idNumber: 'SC-9' } },
    ];
    const quote = await json<{ lines: { amountDue: number; commission: number }[]; servicesDue: number }>(await desk.post(`/home-trips/${id}/quote`, { lines }));
    const benDue = Math.round(2 * aroma * 0.8);
    expect(quote.lines[0]).toMatchObject({ amountDue: 150000, commission: 45000 });
    expect(quote.lines[1]).toMatchObject({ amountDue: benDue, commission: Math.round((2 * aroma - 10000) * 0.3) });

    // A Therapist who didn't go can't be put on a line; the payment must cover the Commute too.
    const stranger = await therapist(admin);
    const wrong = await desk.post(`/home-trips/${id}/checkout`, { lines: [{ ...lines[0], therapistId: stranger }], commute: 0, fareBack: 0, payments: [{ method: 'cash', amount: 150000 }] });
    expect((await json<{ error: string }>(wrong)).error).toBe('not_on_trip');
    const short = await desk.post(`/home-trips/${id}/checkout`, { lines, commute: 20000, fareBack: 10000, payments: [{ method: 'cash', amount: quote.servicesDue }] });
    expect((await json<{ error: string }>(short)).error).toBe('payment_mismatch');

    // Services in cash; the Commute by GCash. ₱100 of the fare came back unspent.
    const paid = await desk.post(`/home-trips/${id}/checkout`, {
      lines,
      commute: 20000,
      fareBack: 10000,
      payments: [
        { method: 'cash', amount: quote.servicesDue },
        { method: 'gcash', amount: 20000, gcashRef: '777' },
      ],
    });
    expect(paid.status).toBe(201);

    const { sales } = await json<{ sales: Sale[] }>(await desk.get(`/sales?day=${today()}`));
    expect(sales).toHaveLength(2);
    expect(sales.find((s) => s.therapistId === a)).toMatchObject({ homeTripId: id, regularPrice: 150000, amountDue: 150000, commissionAmount: 45000, payments: [{ method: 'cash', amount: 150000 }] });
    expect(sales.find((s) => s.therapistId === b)).toMatchObject({ serviceId: 'aroma-90', discountType: 'senior', setAside: 10000, amountDue: benDue });

    // Cash: the fare went out, ₱100 of it came back, and the services were paid in cash. GCash: the Commute.
    const end = await preview(desk);
    expect(end.blockers).toEqual([]);
    expect(end.totals.expectedCash).toBe(start.totals.expectedCash - 30000 + 10000 + quote.servicesDue);
    expect(end.totals.expectedGcash).toBe(start.totals.expectedGcash + 20000);
    // The Cash page shows the ₱200 of fare not back (the Commute was paid by GCash) on its own line.
    const cash = await json<{ sinceHandover: { homeFare: number } | null }>(await desk.get('/cash/summary'));
    expect(cash.sinceHandover?.homeFare).toBe(20000);

    // Royalty counts the Regular Price: half of what was paid for each service, less one Set-aside.
    const { current } = await json<{ current: { serviceSales: number; setAside: number } }>(await admin.get('/royalty'));
    expect(current).toMatchObject({ serviceSales: 75000 + Math.floor(benDue / 2), setAside: 5000 });

    // The Payments report says which payments were a home service; the Commute is not one of them.
    const report = await json<{ report: { rows: { paidFor: string; amount: number }[]; totals: { amount: number } } }>(await desk.get(`/reports/payments?from=${today()}&to=${today()}`));
    expect(report.report.rows).toEqual(expect.arrayContaining([expect.objectContaining({ paidFor: 'Swedish Massage', 'paidFor:tag': 'Home service' })]));
    expect(report.report.totals.amount).toBe(quote.servicesDue);

    // Every other report that lists Services one by one tags them.
    type Rows = { report: { rows: Record<string, string | number | null>[]; totals?: Record<string, string | number | null> } };
    const run = async (name: string) => (await json<Rows>(await admin.get(`/reports/${name}?from=${today()}&to=${today()}`))).report;
    expect((await run('therapist-detail')).rows.filter((r) => r['service:tag'] === 'Home service')).toHaveLength(2);
    expect((await run('foc')).rows).toEqual([expect.objectContaining({ group: expect.stringContaining('Senior'), count: 1, 'group:tag': 'Home service' })]);
    const times = (await run('service-times')).rows;
    expect(times.filter((r) => r['service:tag'] === 'Home service').map((r) => r.total)).toEqual([1, 1]);

    // A home service sale is undone as a whole trip, then checked out again.
    expect((await json<{ error: string }>(await desk.post(`/sales/${sales[0]!.id}/void`, { reason: 'Mistake' }))).error).toBe('home_service');
    expect((await desk.post(`/home-trips/${id}/undo`, { reason: 'Wrong service entered' })).status).toBe(200);
    expect((await preview(desk)).totals.expectedCash).toBe(start.totals.expectedCash - 30000);
    const again = await desk.post(`/home-trips/${id}/checkout`, { lines: [lines[0]], commute: 0, fareBack: 30000, payments: [{ method: 'cash', amount: 150000 }] });
    expect(again.status).toBe(201);
    const redone = await json<{ sales: Sale[] }>(await desk.get(`/sales?day=${today()}`));
    expect(redone.sales.filter((s) => s.homeTripId === id && (s as unknown as { status: string }).status === 'paid')).toHaveLength(1);
    expect((await preview(desk)).blockers).toEqual([]);
  });

  it('records an Unpaid Cancellation: Commission still earned, the customer flagged until the Super Admin clears it', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    await openToday(desk);
    const a = await therapist(admin);
    const id = await book(desk, [{ guestName: 'Ana Cruz', serviceId: 'swedish-60', therapistId: a }]);
    const start = await preview(desk);
    await desk.post(`/home-trips/${id}/leave`, { fareGiven: 15000 });
    await desk.post(`/home-trips/${id}/back`, {});
    expect((await desk.post(`/home-trips/${id}/unpaid`, { reason: 'Backed out at the door, refused to pay', fareBack: 0 })).status).toBe(200);

    const { sales } = await json<{ sales: Sale[] }>(await desk.get(`/sales?day=${today()}`));
    expect(sales).toEqual([expect.objectContaining({ discountType: 'unpaid', amountDue: 0, commissionAmount: 30000, payments: [] })]);
    // The fare is lost: Sales Cash is down by it.
    expect((await preview(desk)).totals.expectedCash).toBe(start.totals.expectedCash - 15000);

    type Listed = { id: string; name: string; unpaidFlagAt: string | null; unpaidFlagNote: string | null };
    const { guests } = await json<{ guests: Listed[] }>(await desk.get('/guests?q=Ana%20Cruz'));
    const ana = guests.find((g) => g.name === 'Ana Cruz')!;
    expect(ana).toMatchObject({ unpaidFlagNote: 'Backed out at the door, refused to pay' });
    const attention = await json<{ items: { key: string; link: string }[] }>(await admin.get('/attention'));
    expect(attention.items).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'unpaid-cancellations', link: '/home-service' })]));

    expect((await desk.post(`/home-trips/flags/${ana.id}/clear`)).status).toBe(403);
    expect((await admin.post(`/home-trips/flags/${ana.id}/clear`)).status).toBe(200);
    const cleared = await json<{ guests: Listed[] }>(await desk.get('/guests?q=Ana%20Cruz'));
    expect(cleared.guests.find((g) => g.id === ana.id)!.unpaidFlagAt).toBeNull();
    expect((await json<{ items: { key: string }[] }>(await admin.get('/attention'))).items.map((i) => i.key)).not.toContain('unpaid-cancellations');
  });

  it('changes or cancels a trip only before anyone leaves', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const [a, b] = [await therapist(admin), await therapist(admin)];
    const id = await book(desk, [{ guestName: 'Ana Cruz', serviceId: 'swedish-60', therapistId: a }]);
    const changed = await desk.send('PUT', `/home-trips/${id}`, {
      scheduledAt: inMinutes(120),
      contactName: 'Ana Cruz',
      contactPhone: '0917 000 0000',
      address: 'Unit 6, Sample Tower',
      lines: [
        { guestName: 'Ana Cruz', serviceId: 'swedish-60', therapistId: a },
        { guestName: 'Carla', serviceId: 'thai-60', therapistId: b, extraSteps: 2 },
      ],
    });
    expect(changed.status).toBe(200);
    const board = await json<{ homeTrips: { id: string; address: string; lines: { guestName: string }[] }[] }>(await desk.get('/front-desk'));
    expect(board.homeTrips.find((t) => t.id === id)).toMatchObject({ address: 'Unit 6, Sample Tower', lines: [{ guestName: 'Ana Cruz' }, { guestName: 'Carla' }] });

    await desk.post(`/home-trips/${id}/leave`, { fareGiven: 0 });
    expect((await json<{ error: string }>(await desk.post(`/home-trips/${id}/cancel`, { reason: 'Called off' }))).error).toBe('wrong_status');

    const other = await book(desk, [{ guestName: 'Dan', serviceId: 'thai-60', therapistId: await therapist(admin) }], { scheduledAt: inMinutes(300) });
    expect((await desk.post(`/home-trips/${other}/cancel`, { reason: 'Customer called off' })).status).toBe(200);
    expect((await json<Board>(await desk.get('/front-desk'))).homeTrips.map((t) => t.id)).not.toContain(other);
  });
});
