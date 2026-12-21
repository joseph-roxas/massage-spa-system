import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, or } from 'drizzle-orm';
import {
  addMinutes,
  businessDayOf,
  commissionRateOn,
  effectiveOn,
  GRACE_PERIOD_MIN,
  homeHold,
  overlaps,
  paymentProblem,
  quoteHomeLine,
  splitPayments,
  TOP_UP_PARTS,
  TOP_UP_STEP_MIN,
  topUpStepPrices,
  type Centavos,
  type HomeQuote,
  type PaymentLine,
} from '@spa/domain';
import {
  bookings,
  bookingTopUps,
  cashTransfers,
  commissionRates,
  guests,
  holidays,
  homeTripLines,
  homeTrips,
  homeTripStaff,
  PAYMENT_METHODS,
  payments,
  sales,
  servicePrices,
  serviceSetAsides,
  services,
  staff,
} from '@spa/db';
import type { AuthedEnv } from '../env';
import { requireAuth, requireCapability } from '../auth/middleware';
import { auditInsert } from '../lib/audit';
import { openDayFor, requireOpenDay } from '../lib/business-days';
import { activeBookingsFor, frontDeskState, holdSpan, isNamedReservation } from '../lib/front-desk';
import { resolveGuest } from '../lib/guests';
import { homeHolds } from '../lib/home';
import { fail, invalidInput } from '../lib/http';
import { nowIso } from '../lib/time';
import { priceTopUp } from '../lib/top-ups';
import { centavos, isoDate } from '../lib/validation';

type Db = AuthedEnv['Variables']['db'];
type Trip = typeof homeTrips.$inferSelect;

const instant = z.iso.datetime({ offset: true }).transform((s) => new Date(s).toISOString());
const text = (min: number, max: number, message: string) => z.string().trim().min(min, message).max(max);
const reasonField = text(3, 300, 'Give a short reason.');

/** One Guest at the address: who, which Service, which Therapist, and any extra time. */
const lineBody = z.object({
  guestName: text(1, 80, 'Enter each guest’s name.'),
  serviceId: z.string().min(1),
  therapistId: z.string().min(1, 'Pick a therapist for each guest.'),
  extraSteps: z.number().int().min(0).max(8).default(0),
  topUpPart: z.enum(TOP_UP_PARTS).nullable().default(null),
});

const tripBody = z.object({
  scheduledAt: instant,
  /** The customer's Guest Record, picked or saved from the typed name. */
  guestId: z.string().min(1).nullable().optional(),
  saveGuest: z.boolean().optional(),
  contactName: text(1, 80, 'Enter the customer’s name.'),
  contactPhone: text(3, 30, 'Enter a contact number.'),
  address: text(3, 300, 'Enter the address.'),
  notes: z
    .string()
    .trim()
    .max(300)
    .transform((s) => s || null)
    .nullable()
    .optional(),
  lines: z.array(lineBody).min(1, 'Add at least one guest.').max(8),
});

/** At checkout each line is what was really done, with any Senior or PWD Discount. */
const checkoutLine = lineBody.extend({
  statutory: z
    .object({ kind: z.enum(['senior', 'pwd']), idNumber: z.string().trim().min(3, 'Enter the ID number.').max(40) })
    .nullable()
    .default(null),
});

const payment = z.object({ method: z.enum(PAYMENT_METHODS), amount: centavos, gcashRef: z.string().trim().max(40).nullable().optional() });

const quoteBody = z.object({ lines: z.array(checkoutLine).min(1).max(12) });

const checkoutBody = quoteBody.extend({
  /** What the customer paid for the Commute. */
  commute: centavos,
  /** Fare money the Therapists brought back unspent. */
  fareBack: centavos,
  payments: z.array(payment).max(4),
  bookletInvoiceNo: z.string().trim().max(30).nullable().optional(),
});

type LineInput = z.infer<typeof checkoutLine>;
type PricedLine = { line: LineInput; quote: HomeQuote; durationMin: number; stepPrices: Centavos[]; part: LineInput['topUpPart']; isHoliday: boolean };

const minutesOf = (durationMin: number, extraSteps: number) => durationMin + extraSteps * TOP_UP_STEP_MIN;

/** Prices each Guest's Home Service with the catalogue in force on `day`. */
async function priceLines(c: Context<AuthedEnv>, day: string, lines: readonly LineInput[], unpaid = false): Promise<PricedLine[] | Response> {
  const db = c.var.db;
  const serviceIds = [...new Set(lines.map((l) => l.serviceId))];
  const therapistIds = [...new Set(lines.map((l) => l.therapistId))];
  const [svc, prices, setAsides, rates, holiday, people] = await Promise.all([
    db.select().from(services).where(inArray(services.id, serviceIds)),
    db.select().from(servicePrices).where(inArray(servicePrices.serviceId, serviceIds)),
    db.select().from(serviceSetAsides).where(inArray(serviceSetAsides.serviceId, serviceIds)),
    db.select().from(commissionRates),
    db.select().from(holidays).where(eq(holidays.date, day)).get(),
    db.select().from(staff).where(inArray(staff.id, therapistIds)),
  ]);
  const out: PricedLine[] = [];
  for (const line of lines) {
    const service = svc.find((s) => s.id === line.serviceId);
    if (!service) return fail(c, 400, 'unknown_service', 'Pick a service that is offered.');
    const regular = effectiveOn(
      prices.filter((p) => p.serviceId === service.id),
      day,
    );
    if (!regular) return fail(c, 409, 'no_price', `${service.name} has no price for that day. Ask the Super Admin to set one.`);
    let stepPrices: Centavos[] = [];
    let part: LineInput['topUpPart'] = null;
    if (line.extraSteps > 0) {
      const extra = await priceTopUp(db, service, day, line.topUpPart);
      if ('problem' in extra) return fail(c, extra.problem.status, extra.problem.code, `${line.guestName}: ${extra.problem.message}`);
      stepPrices = topUpStepPrices(line.extraSteps, extra.price, extra.hourPrice);
      part = extra.part;
    }
    const person = people.find((p) => p.id === line.therapistId);
    if (!person || person.kind !== 'therapist') return fail(c, 400, 'unknown_therapist', 'Pick a therapist for each guest.');
    const rate = commissionRateOn(rates, person.therapistClass ?? 'regular', day);
    if (!rate) return fail(c, 409, 'no_commission_rate', `No Commission rate is set for ${person.displayName}. Ask the Super Admin.`);
    const setAside = effectiveOn(
      setAsides.filter((s) => s.serviceId === service.id),
      day,
    );
    out.push({
      line,
      durationMin: minutesOf(service.durationMin, line.extraSteps),
      stepPrices,
      part,
      isHoliday: !!holiday?.raisesCommission,
      quote: quoteHomeLine({
        regularPrice: regular.regularPrice as Centavos,
        topUpSteps: stepPrices,
        setAside: setAside?.amount ?? 0,
        statutory: line.statutory?.kind ?? null,
        unpaid,
        rate,
        isHoliday: !!holiday?.raisesCommission,
      }),
    });
  }
  return out;
}

/** Why the plan can't be booked: a Service or Therapist that isn't offered, or a Therapist already kept at that time. */
async function planProblem(c: Context<AuthedEnv>, scheduledAt: string, lines: z.infer<typeof lineBody>[], selfId?: string): Promise<Response | null> {
  const db = c.var.db;
  const [svc, people] = await Promise.all([
    db.select().from(services).where(inArray(services.id, [...new Set(lines.map((l) => l.serviceId))])),
    db.select().from(staff).where(inArray(staff.id, [...new Set(lines.map((l) => l.therapistId))])),
  ]);
  const minutes = new Map<string, number>();
  for (const l of lines) {
    const service = svc.find((s) => s.id === l.serviceId);
    if (!service || !service.active) return fail(c, 400, 'unknown_service', 'Pick a service that is offered.');
    if (l.extraSteps > 0 && service.kind === 'combo') return fail(c, 409, 'combo', 'A combo can’t be topped up. Add a service instead.');
    const person = people.find((p) => p.id === l.therapistId);
    if (!person || person.kind !== 'therapist' || !person.active) return fail(c, 400, 'unknown_therapist', 'Pick an active therapist for each guest.');
    minutes.set(l.therapistId, (minutes.get(l.therapistId) ?? 0) + minutesOf(service.durationMin, l.extraSteps));
  }
  const now = nowIso();
  for (const [therapistId, total] of minutes) {
    const hold = homeHold(scheduledAt, total);
    const name = people.find((p) => p.id === therapistId)!.displayName;
    const trip = (await homeHolds(db, { therapistId, exceptTripId: selfId })).find((h) => overlaps(h.span, hold));
    if (trip) return fail(c, 409, 'therapist_booked', `${name} is already booked for a home service for ${trip.contactName} at that time.`);
    const reserved = (await activeBookingsFor(db, therapistId)).filter(isNamedReservation).find((b) => overlaps(holdSpan(b, now)!, hold));
    if (reserved) return fail(c, 409, 'therapist_booked', `${name} has a reservation at the shop at that time.`);
  }
  return null;
}

/** Trips as the Front Desk shows them: their Guests, who went and when each came back, and what was paid. */
export async function tripViews(db: Db, trips: readonly Trip[]) {
  if (!trips.length) return [];
  const ids = trips.map((t) => t.id);
  const guestIds = [...new Set(trips.map((t) => t.guestId).filter((g): g is string => !!g))];
  const [lines, went, svc, people, paid, flags] = await Promise.all([
    db.select().from(homeTripLines).where(inArray(homeTripLines.tripId, ids)).orderBy(asc(homeTripLines.sortOrder)),
    db.select().from(homeTripStaff).where(inArray(homeTripStaff.tripId, ids)),
    db.select({ id: services.id, name: services.name, code: services.code, durationMin: services.durationMin }).from(services),
    db.select({ id: staff.id, displayName: staff.displayName }).from(staff),
    db
      .select({ tripId: sales.homeTripId, bookingId: sales.bookingId, guestName: bookings.guestName, serviceId: sales.serviceId, therapistId: sales.therapistId, amountDue: sales.amountDue, commission: sales.commissionAmount, discountType: sales.discountType })
      .from(sales)
      .innerJoin(bookings, eq(bookings.id, sales.bookingId))
      .where(and(inArray(sales.homeTripId, ids), eq(sales.status, 'paid'))),
    guestIds.length ? db.select({ id: guests.id, at: guests.unpaidFlagAt, note: guests.unpaidFlagNote }).from(guests).where(inArray(guests.id, guestIds)) : [],
  ]);
  const nameOf = (id: string) => people.find((p) => p.id === id)?.displayName ?? '';
  const serviceOf = (id: string) => svc.find((s) => s.id === id);
  return trips.map((t) => {
    const done = paid.filter((p) => p.tripId === t.id);
    const flag = flags.find((f) => f.id === t.guestId);
    return {
      ...t,
      lines: lines
        .filter((l) => l.tripId === t.id)
        .map((l) => ({ ...l, serviceName: serviceOf(l.serviceId)?.name ?? l.serviceId, durationMin: minutesOf(serviceOf(l.serviceId)?.durationMin ?? 0, l.extraSteps), therapistName: nameOf(l.therapistId) })),
      staff: went.filter((w) => w.tripId === t.id).map((w) => ({ ...w, displayName: nameOf(w.staffId) })),
      // What checkout recorded: each Guest's Service, Therapist and what they paid.
      sales: done.map((d) => ({ ...d, serviceName: serviceOf(d.serviceId)?.name ?? d.serviceId, therapistName: nameOf(d.therapistId) })),
      servicesPaid: done.reduce((s, d) => s + d.amountDue, 0),
      guestFlag: flag?.at ? { at: flag.at, note: flag.note } : null,
    };
  });
}

/** Trips the Front Desk is working on: booked, out or back, and today's finished ones. */
export async function activeTrips(db: Db, day: string) {
  const rows = await db
    .select()
    .from(homeTrips)
    .where(or(inArray(homeTrips.status, ['booked', 'out', 'back']), and(eq(homeTrips.businessDay, day), inArray(homeTrips.status, ['paid', 'unpaid']))))
    .orderBy(asc(homeTrips.scheduledAt));
  return tripViews(db, rows);
}

async function loadTrip(c: Context<AuthedEnv>) {
  return c.var.db.select().from(homeTrips).where(eq(homeTrips.id, c.req.param('id')!)).get();
}

const statusRefused = (c: Context<AuthedEnv>, trip: Trip | undefined, wanted: Trip['status'], message: string) =>
  !trip ? fail(c, 404, 'not_found', 'Home service not found.') : trip.status !== wanted ? fail(c, 409, 'wrong_status', message) : null;

/** Writes each Guest's Booking, Top-ups, Sale and payments for a trip that is checked out (or not paid). */
function guestStatements(c: Context<AuthedEnv>, trip: Trip, priced: readonly PricedLine[], went: readonly (typeof homeTripStaff.$inferSelect)[], split: readonly PaymentLine[][], now: string) {
  const db = c.var.db;
  return priced.flatMap((p, i) => {
    const { line, quote } = p;
    const gone = went.find((w) => w.staffId === line.therapistId)!;
    const bookingId = crypto.randomUUID();
    const saleId = crypto.randomUUID();
    // The customer who booked is the Guest Record; other Guests at the address are kept by name.
    const isContact = !!trip.guestId && line.guestName.trim().toLowerCase() === trip.contactName.trim().toLowerCase();
    const discountRef = quote.discount.type === 'senior' || quote.discount.type === 'pwd' ? line.statutory!.idNumber : null;
    return [
      db.insert(bookings).values({
        id: bookingId,
        businessDay: trip.businessDay,
        kind: 'scheduled',
        status: 'done',
        guestId: isContact ? trip.guestId : null,
        guestName: line.guestName.trim(),
        guestPhone: isContact || i === 0 ? trip.contactPhone : null,
        serviceId: line.serviceId,
        durationMin: p.durationMin,
        scheduledAt: trip.scheduledAt,
        therapistId: line.therapistId,
        startedAt: gone.leftAt,
        doneAt: gone.backAt ?? now,
        homeTripId: trip.id,
        createdAt: now,
        createdBy: c.var.user.id,
      }),
      ...(p.stepPrices.length
        ? [
            db.insert(bookingTopUps).values(
              p.stepPrices.map((price) => ({ id: crypto.randomUUID(), bookingId, minutes: TOP_UP_STEP_MIN, price, part: p.part, createdAt: now, createdBy: c.var.user.id })),
            ),
          ]
        : []),
      db.insert(sales).values({
        id: saleId,
        bookingId,
        businessDay: trip.businessDay,
        serviceId: line.serviceId,
        therapistId: line.therapistId,
        regularPrice: quote.regularPrice + quote.topUpsTotal,
        topUpsTotal: quote.topUpsTotal,
        setAside: quote.setAside,
        discountType: quote.discount.type,
        discountRef,
        discountBp: quote.discount.bp,
        discountAmount: quote.discount.amount,
        serviceAmount: quote.serviceAmount,
        amountDue: quote.amountDue,
        focKind: quote.focKind,
        commissionBp: quote.commission.bp,
        commissionAmount: quote.commission.amount,
        isHoliday: p.isHoliday,
        bookletInvoiceNo: trip.bookletInvoiceNo,
        reason: quote.discount.type === 'unpaid' ? trip.unpaidReason : null,
        homeTripId: trip.id,
        createdAt: now,
        createdBy: c.var.user.id,
      }),
      ...(split[i] ?? []).map((pay) =>
        db.insert(payments).values({
          id: crypto.randomUUID(),
          saleId,
          businessDay: trip.businessDay,
          method: pay.method,
          amount: pay.amount,
          gcashRef: pay.method === 'gcash' ? pay.gcashRef!.trim() : null,
          createdAt: now,
        }),
      ),
    ];
  });
}

/** Lines priced for the response: what each Guest pays and what their Therapist earns. */
const pricedView = (priced: readonly PricedLine[]) =>
  priced.map((p) => ({
    guestName: p.line.guestName,
    serviceId: p.line.serviceId,
    therapistId: p.line.therapistId,
    regularPrice: p.quote.regularPrice,
    topUpsTotal: p.quote.topUpsTotal,
    discount: p.quote.discount,
    amountDue: p.quote.amountDue,
    commission: p.quote.commission.amount,
  }));

const guard = [requireAuth, requireCapability('bookings.manage'), requireCapability('sales.manage')] as const;

export const homeRoutes = new Hono<AuthedEnv>()
  .use('/home-trips', ...guard)
  .use('/home-trips/*', ...guard)

  /** Trips over a range of Business Days, newest first, for looking one up. */
  .get('/home-trips', zValidator('query', z.object({ from: isoDate, to: isoDate }), invalidInput), async (c) => {
    const { from, to } = c.req.valid('query');
    const rows = await c.var.db
      .select()
      .from(homeTrips)
      .where(and(gte(homeTrips.businessDay, from), lte(homeTrips.businessDay, to)))
      .orderBy(desc(homeTrips.scheduledAt))
      .limit(300);
    return c.json({ trips: await tripViews(c.var.db, rows) });
  })

  .post('/home-trips', zValidator('json', tripBody, invalidInput), async (c) => {
    const input = c.req.valid('json');
    const db = c.var.db;
    if (input.scheduledAt <= addMinutes(nowIso(), -GRACE_PERIOD_MIN)) return fail(c, 400, 'in_past', 'A home service cannot be booked in the past.');
    const problem = await planProblem(c, input.scheduledAt, input.lines);
    if (problem) return problem;
    const guest = await resolveGuest(db, { guestId: input.guestId, saveGuest: input.saveGuest, name: input.contactName, phone: input.contactPhone }, c.var.user.id);
    if (!guest.ok) return fail(c, 400, 'unknown_guest', guest.problem);
    const id = crypto.randomUUID();
    const now = nowIso();
    const row = {
      id,
      businessDay: businessDayOf(new Date(input.scheduledAt)),
      scheduledAt: input.scheduledAt,
      guestId: guest.guestId,
      contactName: guest.name ?? input.contactName,
      contactPhone: input.contactPhone,
      address: input.address,
      notes: input.notes ?? null,
      createdAt: now,
      createdBy: c.var.user.id,
    };
    const statements = [
      ...(guest.insert ? [guest.insert] : []),
      db.insert(homeTrips).values(row),
      db.insert(homeTripLines).values(input.lines.map((l, i) => ({ ...l, id: crypto.randomUUID(), tripId: id, sortOrder: i }))),
      // The address is kept on the Guest Record for the next booking.
      ...(guest.guestId ? [db.update(guests).set({ address: input.address }).where(eq(guests.id, guest.guestId))] : []),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'home.book', entity: 'home_trip', entityId: id, after: { ...row, lines: input.lines } }),
    ];
    await db.batch(statements as [(typeof statements)[number], ...typeof statements]);
    return c.json({ id }, 201);
  })

  /** Changes a booked trip before anyone leaves: time, address, Guests, Services or Therapists. */
  .put('/home-trips/:id', zValidator('json', tripBody, invalidInput), async (c) => {
    const trip = await loadTrip(c);
    const refused = statusRefused(c, trip, 'booked', 'Only a home service nobody has left for yet can be changed. Record changes at checkout.');
    if (refused) return refused;
    const input = c.req.valid('json');
    const db = c.var.db;
    const problem = await planProblem(c, input.scheduledAt, input.lines, trip!.id);
    if (problem) return problem;
    const guest = await resolveGuest(db, { guestId: input.guestId, saveGuest: input.saveGuest, name: input.contactName, phone: input.contactPhone }, c.var.user.id);
    if (!guest.ok) return fail(c, 400, 'unknown_guest', guest.problem);
    const set = {
      businessDay: businessDayOf(new Date(input.scheduledAt)),
      scheduledAt: input.scheduledAt,
      guestId: guest.guestId,
      contactName: guest.name ?? input.contactName,
      contactPhone: input.contactPhone,
      address: input.address,
      notes: input.notes ?? null,
    };
    const statements = [
      ...(guest.insert ? [guest.insert] : []),
      db.update(homeTrips).set(set).where(and(eq(homeTrips.id, trip!.id), eq(homeTrips.status, 'booked'))),
      db.delete(homeTripLines).where(eq(homeTripLines.tripId, trip!.id)),
      db.insert(homeTripLines).values(input.lines.map((l, i) => ({ ...l, id: crypto.randomUUID(), tripId: trip!.id, sortOrder: i }))),
      ...(guest.guestId ? [db.update(guests).set({ address: input.address }).where(eq(guests.id, guest.guestId))] : []),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'home.change', entity: 'home_trip', entityId: trip!.id, before: trip, after: { ...set, lines: input.lines } }),
    ];
    await db.batch(statements as [(typeof statements)[number], ...typeof statements]);
    return c.json({ ok: true });
  })

  .post('/home-trips/:id/cancel', zValidator('json', z.object({ reason: reasonField }), invalidInput), async (c) => {
    const trip = await loadTrip(c);
    const refused = statusRefused(c, trip, 'booked', 'Only a home service nobody has left for yet can be cancelled. If the customer backs out at the door, check it out as booked, or record that they did not pay.');
    if (refused) return refused;
    const { reason } = c.req.valid('json');
    const db = c.var.db;
    await db.batch([
      db.update(homeTrips).set({ status: 'cancelled', cancelReason: reason }).where(and(eq(homeTrips.id, trip!.id), eq(homeTrips.status, 'booked'))),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'home.cancel', entity: 'home_trip', entityId: trip!.id, reason }),
    ]);
    return c.json({ ok: true });
  })

  /** The Therapists leave: each is busy until back, and the fare comes out of Sales Cash. */
  .post('/home-trips/:id/leave', zValidator('json', z.object({ fareGiven: centavos }), invalidInput), async (c) => {
    const trip = await loadTrip(c);
    const refused = statusRefused(c, trip, 'booked', 'They have already left, or this home service was called off.');
    if (refused) return refused;
    const db = c.var.db;
    const now = nowIso();
    const day = businessDayOf(new Date(now));
    const blocked = await openDayFor(c, day);
    if (blocked) return blocked;
    const lines = await db.select().from(homeTripLines).where(eq(homeTripLines.tripId, trip!.id));
    const state = await frontDeskState(db, day, now);
    const going = [...new Set(lines.map((l) => l.therapistId))];
    for (const id of going) {
      const name = state.therapists.find((t) => t.id === id)?.displayName ?? 'A therapist';
      const onDuty = state.rotation.find((r) => r.staffId === id);
      if (!onDuty) return fail(c, 409, 'not_on_duty', `${name} is not clocked in.`);
      if (onDuty.status !== 'free') return fail(c, 409, 'therapist_busy', `${name} is still with a guest.`);
    }
    const { fareGiven } = c.req.valid('json');
    const statements = [
      db.update(homeTrips).set({ status: 'out', businessDay: day, leftAt: now, fareGiven }).where(and(eq(homeTrips.id, trip!.id), eq(homeTrips.status, 'booked'))),
      db.insert(homeTripStaff).values(going.map((staffId) => ({ tripId: trip!.id, staffId, leftAt: now }))),
      ...(fareGiven > 0
        ? [db.insert(cashTransfers).values({ id: crypto.randomUUID(), kind: 'home_fare', amount: fareGiven, businessDay: day, homeTripId: trip!.id, note: `Fare for home service: ${trip!.contactName}`, createdAt: now, createdBy: c.var.user.id })]
        : []),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'home.leave', entity: 'home_trip', entityId: trip!.id, after: { going, fareGiven } }),
    ];
    await db.batch(statements as [(typeof statements)[number], ...typeof statements]);
    return c.json({ ok: true });
  })

  /** One Therapist back, or all of them; the trip is back once everyone is. */
  .post('/home-trips/:id/back', zValidator('json', z.object({ staffId: z.string().min(1).optional() }), invalidInput), async (c) => {
    const trip = await loadTrip(c);
    const refused = statusRefused(c, trip, 'out', 'Nobody is out on this home service.');
    if (refused) return refused;
    const db = c.var.db;
    const { staffId } = c.req.valid('json');
    const now = nowIso();
    const went = await db.select().from(homeTripStaff).where(eq(homeTripStaff.tripId, trip!.id));
    const coming = went.filter((w) => !w.backAt && (!staffId || w.staffId === staffId));
    if (!coming.length) return fail(c, 409, 'already_back', 'They are already back.');
    const allBack = went.every((w) => w.backAt || coming.includes(w));
    await db.batch([
      db
        .update(homeTripStaff)
        .set({ backAt: now })
        .where(and(eq(homeTripStaff.tripId, trip!.id), isNull(homeTripStaff.backAt), inArray(homeTripStaff.staffId, coming.map((w) => w.staffId)))),
      ...(allBack ? [db.update(homeTrips).set({ status: 'back', backAt: now }).where(and(eq(homeTrips.id, trip!.id), eq(homeTrips.status, 'out')))] : []),
    ]);
    return c.json({ ok: true, allBack });
  })

  /** What checkout would charge for these lines, without recording it. */
  .post('/home-trips/:id/quote', zValidator('json', quoteBody, invalidInput), async (c) => {
    const trip = await loadTrip(c);
    if (!trip) return fail(c, 404, 'not_found', 'Home service not found.');
    const priced = await priceLines(c, trip.businessDay, c.req.valid('json').lines);
    if (priced instanceof Response) return priced;
    return c.json({ lines: pricedView(priced), servicesDue: priced.reduce((s, p) => s + p.quote.amountDue, 0) });
  })

  /**
   * Checkout, once everyone is back with the payment: what was really done, each Guest's Sale, the Commute,
   * and the fare. The customer pays for everything at once, in cash, GCash or both.
   */
  .post('/home-trips/:id/checkout', zValidator('json', checkoutBody, invalidInput), async (c) => {
    const trip = await loadTrip(c);
    const refused = statusRefused(c, trip, 'back', trip?.status === 'out' ? 'Mark everyone back first.' : 'This home service is not waiting for checkout.');
    if (refused) return refused;
    const input = c.req.valid('json');
    const db = c.var.db;
    const went = await db.select().from(homeTripStaff).where(eq(homeTripStaff.tripId, trip!.id));
    const stranger = input.lines.find((l) => !went.some((w) => w.staffId === l.therapistId));
    if (stranger) return fail(c, 400, 'not_on_trip', 'Each guest’s therapist must be one who went on this home service.');
    if (input.fareBack > trip!.fareGiven) return fail(c, 400, 'fare_back', 'More fare came back than was given.');
    const blocked = await openDayFor(c, trip!.businessDay);
    if (blocked) return blocked;
    const priced = await priceLines(c, trip!.businessDay, input.lines);
    if (priced instanceof Response) return priced;

    const lines = input.payments.map((p) => ({ ...p, amount: p.amount as Centavos }));
    const dues = [...priced.map((p) => p.quote.amountDue), input.commute as Centavos];
    const problem = paymentProblem(dues.reduce((s, d) => s + d, 0) as Centavos, lines);
    if (problem) return fail(c, 400, 'payment_mismatch', problem);
    const split = splitPayments(dues, lines);
    const commutePaid = split.at(-1)!;
    const commuteCash = commutePaid.filter((p) => p.method === 'cash').reduce((s, p) => s + p.amount, 0);
    const commuteGcash = commutePaid.filter((p) => p.method === 'gcash').reduce((s, p) => s + p.amount, 0);

    const now = nowIso();
    const booklet = input.bookletInvoiceNo || null;
    const settled = { ...trip!, bookletInvoiceNo: booklet };
    const cashBack = input.fareBack + commuteCash;
    const statements = [
      db
        .update(homeTrips)
        .set({ status: 'paid', fareBack: input.fareBack, commute: input.commute, commuteCash, commuteGcash, commuteGcashRef: commutePaid.find((p) => p.method === 'gcash')?.gcashRef?.trim() ?? null, bookletInvoiceNo: booklet, checkedOutAt: now })
        .where(and(eq(homeTrips.id, trip!.id), eq(homeTrips.status, 'back'))),
      ...guestStatements(c, settled, priced, went, split.slice(0, -1), now),
      // Unspent fare and the Commute paid in cash go back into Sales Cash.
      ...(cashBack > 0
        ? [db.insert(cashTransfers).values({ id: crypto.randomUUID(), kind: 'home_fare', amount: -cashBack, businessDay: trip!.businessDay, homeTripId: trip!.id, note: `Fare back and Commute paid in cash: ${trip!.contactName}`, createdAt: now, createdBy: c.var.user.id })]
        : []),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'home.checkout', entity: 'home_trip', entityId: trip!.id, after: { lines: input.lines, commute: input.commute, fareBack: input.fareBack } }),
    ];
    await db.batch(statements as [(typeof statements)[number], ...typeof statements]);
    return c.json({ ok: true, total: dues.reduce((s, d) => s + d, 0) }, 201);
  })

  /**
   * An Unpaid Cancellation: the customer backed out and would not pay. The Guests are recorded as booked, the
   * Therapists still earn Commission, and the customer's Guest Record is flagged until the Super Admin clears it.
   */
  .post('/home-trips/:id/unpaid', zValidator('json', z.object({ reason: reasonField, fareBack: centavos }), invalidInput), async (c) => {
    const trip = await loadTrip(c);
    const refused = statusRefused(c, trip, 'back', trip?.status === 'out' ? 'Mark everyone back first.' : 'This home service is not waiting for checkout.');
    if (refused) return refused;
    const { reason, fareBack } = c.req.valid('json');
    if (fareBack > trip!.fareGiven) return fail(c, 400, 'fare_back', 'More fare came back than was given.');
    const db = c.var.db;
    const blocked = await openDayFor(c, trip!.businessDay);
    if (blocked) return blocked;
    const [planned, went] = await Promise.all([
      db.select().from(homeTripLines).where(eq(homeTripLines.tripId, trip!.id)).orderBy(asc(homeTripLines.sortOrder)),
      db.select().from(homeTripStaff).where(eq(homeTripStaff.tripId, trip!.id)),
    ]);
    const priced = await priceLines(
      c,
      trip!.businessDay,
      planned.map((l) => ({ guestName: l.guestName, serviceId: l.serviceId, therapistId: l.therapistId, extraSteps: l.extraSteps, topUpPart: l.topUpPart, statutory: null })),
      true,
    );
    if (priced instanceof Response) return priced;
    const now = nowIso();
    const statements = [
      db.update(homeTrips).set({ status: 'unpaid', unpaidReason: reason, fareBack, checkedOutAt: now }).where(and(eq(homeTrips.id, trip!.id), eq(homeTrips.status, 'back'))),
      ...guestStatements(c, { ...trip!, unpaidReason: reason }, priced, went, [], now),
      ...(fareBack > 0
        ? [db.insert(cashTransfers).values({ id: crypto.randomUUID(), kind: 'home_fare', amount: -fareBack, businessDay: trip!.businessDay, homeTripId: trip!.id, note: `Fare back: ${trip!.contactName}`, createdAt: now, createdBy: c.var.user.id })]
        : []),
      ...(trip!.guestId ? [db.update(guests).set({ unpaidFlagAt: now, unpaidFlagNote: reason }).where(eq(guests.id, trip!.guestId))] : []),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'home.unpaid', entity: 'home_trip', entityId: trip!.id, reason }),
    ];
    await db.batch(statements as [(typeof statements)[number], ...typeof statements]);
    return c.json({ ok: true });
  })

  /** Undoes a checkout (or an Unpaid Cancellation) recorded by mistake, while the day is open, so it can be done again. */
  .post('/home-trips/:id/undo', zValidator('json', z.object({ reason: reasonField }), invalidInput), async (c) => {
    const trip = await loadTrip(c);
    if (!trip) return fail(c, 404, 'not_found', 'Home service not found.');
    if (trip.status !== 'paid' && trip.status !== 'unpaid') return fail(c, 409, 'wrong_status', 'This home service has not been checked out.');
    const blocked = await requireOpenDay(c, trip.businessDay);
    if (blocked) return blocked;
    const { reason } = c.req.valid('json');
    const db = c.var.db;
    const now = nowIso();
    const tripSales = await db.select({ id: sales.id, bookingId: sales.bookingId }).from(sales).where(and(eq(sales.homeTripId, trip.id), eq(sales.status, 'paid')));
    const statements = [
      db
        .update(homeTrips)
        .set({ status: 'back', fareBack: 0, commute: 0, commuteCash: 0, commuteGcash: 0, commuteGcashRef: null, bookletInvoiceNo: null, checkedOutAt: null, unpaidReason: null })
        .where(and(eq(homeTrips.id, trip.id), inArray(homeTrips.status, ['paid', 'unpaid']))),
      db.update(sales).set({ status: 'voided', voidReason: reason, voidedBy: c.var.user.id }).where(and(eq(sales.homeTripId, trip.id), eq(sales.status, 'paid'))),
      // Its Bookings are set aside, so the trip's next checkout writes them again.
      ...(tripSales.length ? [db.update(bookings).set({ status: 'cancelled', cancelReason: reason, cancelCheckedAt: now }).where(inArray(bookings.id, tripSales.map((s) => s.bookingId)))] : []),
      db.delete(cashTransfers).where(and(eq(cashTransfers.homeTripId, trip.id), eq(cashTransfers.kind, 'home_fare'), lt(cashTransfers.amount, 0))),
      ...(trip.status === 'unpaid' && trip.guestId ? [db.update(guests).set({ unpaidFlagAt: null, unpaidFlagNote: null }).where(eq(guests.id, trip.guestId))] : []),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'home.undo', entity: 'home_trip', entityId: trip.id, before: trip, reason }),
    ];
    await db.batch(statements as [(typeof statements)[number], ...typeof statements]);
    return c.json({ ok: true });
  })

  /** The Super Admin clears an Unpaid Cancellation flag from a customer's Guest Record. */
  .post('/home-trips/flags/:guestId/clear', requireCapability('settings.manage'), async (c) => {
    const db = c.var.db;
    const g = await db.select().from(guests).where(eq(guests.id, c.req.param('guestId'))).get();
    if (!g?.unpaidFlagAt) return fail(c, 404, 'not_found', 'That customer has no unpaid cancellation.');
    await db.batch([
      db.update(guests).set({ unpaidFlagAt: null, unpaidFlagNote: null }).where(eq(guests.id, g.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'home.flag_clear', entity: 'guest', entityId: g.id, before: { at: g.unpaidFlagAt, note: g.unpaidFlagNote } }),
    ]);
    return c.json({ ok: true });
  });
