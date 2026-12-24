import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { and, asc, eq, like, max } from 'drizzle-orm';
import { compactSerial, effectiveOn, EVERY_DAY, toManila, type Centavos } from '@spa/domain';
import { bookings, HOLIDAY_TYPES, holidays, promos, rooms, sales, SERVICE_KINDS, servicePrices, serviceSetAsides, services } from '@spa/db';
import type { AuthedEnv } from '../env';
import { auditInsert } from '../lib/audit';
import { fail, invalidInput } from '../lib/http';
import { nowIso } from '../lib/time';
import { basisPoints, centavos, hhmm, isoDate, name, notInPast, todayInManila, voucherPrefix } from '../lib/validation';
import { standardPrefix } from '../lib/vouchers';
import { requireAuth, requireCapability } from '../auth/middleware';

const manage = requireCapability('settings.manage');

const serviceFields = z.object({
  code: z.string().trim().min(1).max(12).toUpperCase(),
  name,
  durationMin: z.number().int().min(5).max(480),
  kind: z.enum(SERVICE_KINDS),
  isFootType: z.boolean(),
  voucherEligible: z.boolean(),
  /** Printed before each Voucher card's number, e.g. "NTL-SM"; empty for none. */
  voucherPrefix: voucherPrefix.transform((s) => s || null).nullable(),
  active: z.boolean(),
  sortOrder: z.number().int(),
});

/** Two kinds of cards with the same code would print the same serials. */
const isStandardCode = async (db: AuthedEnv['Variables']['db'], prefix: string | null | undefined) => !!prefix && compactSerial(prefix) === compactSerial(await standardPrefix(db));
const STANDARD_CODE_TAKEN = 'Standard voucher cards already use that voucher code.';

const newService = serviceFields
  .partial({ isFootType: true, voucherEligible: true, voucherPrefix: true, active: true, sortOrder: true })
  .extend({ regularPrice: centavos, effectiveFrom: isoDate });

const newPrice = z.object({ regularPrice: centavos, effectiveFrom: notInPast('Effective date') });
const newSetAside = z.object({ amount: centavos, effectiveFrom: notInPast('Effective date') });

const promoFields = z
  .object({
    name,
    serviceId: z.string().min(1),
    percentBp: basisPoints.min(1),
    startTime: hhmm,
    endTime: hhmm,
    validFrom: isoDate,
    validTo: isoDate,
    /** 0 = Sunday … 6 = Saturday; left out, a new Promo runs every day and an old one keeps its own. */
    weekdays: z
      .array(z.number().int().min(0).max(6))
      .min(1, 'Choose at least one day of the week.')
      .transform((d) => [...new Set(d)].sort((a, b) => a - b))
      .optional(),
    active: z.boolean(),
  })
  .refine((p) => p.endTime > p.startTime, { message: 'End time must be after start time.', path: ['endTime'] })
  .refine((p) => p.validTo >= p.validFrom, { message: 'End date must be on or after start date.', path: ['validTo'] });

/**
 * What a Sale was given: fixed once the Promo has one, and so is its first day, so each run keeps its own
 * record for Promo results. Its name and Active can still change, and its last day until the run is over.
 */
const PROMO_TERMS = ['serviceId', 'percentBp', 'startTime', 'endTime', 'weekdays'] as const;
const soldWithPromo = and(eq(sales.discountType, 'promo'), eq(sales.status, 'paid'));

/** The last day each Promo was used, by the Service's start; only Promos with Sales are in it. */
async function lastUsed(db: AuthedEnv['Variables']['db'], promoId?: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: sales.discountRef, at: max(bookings.startedAt), day: max(sales.businessDay) })
    .from(sales)
    .innerJoin(bookings, eq(bookings.id, sales.bookingId))
    .where(and(soldWithPromo, promoId ? eq(sales.discountRef, promoId) : undefined))
    .groupBy(sales.discountRef);
  return new Map(rows.flatMap((r) => (r.id ? [[r.id, r.at ? toManila(new Date(r.at)).date : r.day!]] : [])));
}

const roomFields = z.object({ name, isFlex: z.boolean(), active: z.boolean() });
const holidayFields = z.object({ name, type: z.enum(HOLIDAY_TYPES), raisesCommission: z.boolean() });

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Error && /UNIQUE constraint failed/i.test(`${err.message} ${String(err.cause ?? '')}`);
}

export const catalogueRoutes = new Hono<AuthedEnv>()
  .use(requireAuth)

  // ---- Services & Regular Prices ----
  .get('/services', async (c) => {
    const db = c.var.db;
    const [rows, prices, setAsides] = await Promise.all([
      db.select().from(services).orderBy(asc(services.sortOrder), asc(services.code)),
      db.select().from(servicePrices).orderBy(asc(servicePrices.effectiveFrom)),
      db.select().from(serviceSetAsides).orderBy(asc(serviceSetAsides.effectiveFrom)),
    ]);
    const today = todayInManila();
    return c.json({
      today,
      services: rows.map((s) => {
        const history = prices
          .filter((p) => p.serviceId === s.id)
          .map((p) => ({ ...p, regularPrice: p.regularPrice as Centavos }));
        const current = effectiveOn(history, today);
        const setAside = setAsides.filter((a) => a.serviceId === s.id);
        return {
          ...s,
          currentSetAside: effectiveOn(setAside, today)?.amount ?? 0,
          upcomingSetAsides: setAside.filter((a) => a.effectiveFrom > today),
          currentPrice: current?.regularPrice ?? null,
          upcomingPrices: history.filter((p) => p.effectiveFrom > today),
          priceHistory: history,
        };
      }),
    });
  })
  .post('/services', manage, zValidator('json', newService, invalidInput), async (c) => {
    const input = c.req.valid('json');
    const db = c.var.db;
    if (await isStandardCode(db, input.voucherPrefix)) return fail(c, 409, 'code_taken', STANDARD_CODE_TAKEN);
    const id = crypto.randomUUID();
    const now = nowIso();
    try {
      await db.batch([
        db.insert(services).values({
          id,
          code: input.code,
          name: input.name,
          durationMin: input.durationMin,
          kind: input.kind,
          isFootType: input.isFootType ?? false,
          voucherEligible: input.voucherEligible ?? false,
          voucherPrefix: input.voucherPrefix ?? null,
          active: input.active ?? true,
          sortOrder: input.sortOrder ?? 1000,
          createdAt: now,
        }),
        db.insert(servicePrices).values({
          id: crypto.randomUUID(),
          serviceId: id,
          regularPrice: input.regularPrice,
          effectiveFrom: input.effectiveFrom,
          createdAt: now,
          createdBy: c.var.user.id,
        }),
        auditInsert(db, { actorUserId: c.var.user.id, action: 'service.create', entity: 'service', entityId: id, after: input }),
      ]);
    } catch (err) {
      if (isUniqueViolation(err)) return fail(c, 409, 'code_taken', 'Another service already uses that code or voucher code.');
      throw err;
    }
    return c.json({ id }, 201);
  })
  .patch('/services/:id', manage, zValidator('json', serviceFields.omit({ kind: true }).partial(), invalidInput), async (c) => {
    const db = c.var.db;
    const id = c.req.param('id');
    const before = await db.select().from(services).where(eq(services.id, id)).get();
    if (!before) return fail(c, 404, 'not_found', 'Service not found.');
    const changes = c.req.valid('json');
    if (await isStandardCode(db, changes.voucherPrefix)) return fail(c, 409, 'code_taken', STANDARD_CODE_TAKEN);
    try {
      await db.batch([
        db.update(services).set(changes).where(eq(services.id, id)),
        auditInsert(db, { actorUserId: c.var.user.id, action: 'service.update', entity: 'service', entityId: id, before, after: changes }),
      ]);
    } catch (err) {
      if (isUniqueViolation(err)) return fail(c, 409, 'code_taken', 'Another service already uses that code or voucher code.');
      throw err;
    }
    return c.json({ ok: true });
  })
  .post('/services/:id/prices', manage, zValidator('json', newPrice, invalidInput), async (c) => {
    const db = c.var.db;
    const serviceId = c.req.param('id');
    const service = await db.select({ id: services.id }).from(services).where(eq(services.id, serviceId)).get();
    if (!service) return fail(c, 404, 'not_found', 'Service not found.');
    const input = c.req.valid('json');
    const id = crypto.randomUUID();
    try {
      await db.batch([
        db.insert(servicePrices).values({ id, serviceId, ...input, createdAt: nowIso(), createdBy: c.var.user.id }),
        auditInsert(db, { actorUserId: c.var.user.id, action: 'service.price_add', entity: 'service', entityId: serviceId, after: input }),
      ]);
    } catch (err) {
      if (isUniqueViolation(err)) return fail(c, 409, 'date_taken', 'A price already starts on that date.');
      throw err;
    }
    return c.json({ id }, 201);
  })
  .post('/services/:id/set-asides', manage, zValidator('json', newSetAside, invalidInput), async (c) => {
    const db = c.var.db;
    const serviceId = c.req.param('id');
    const service = await db.select({ id: services.id }).from(services).where(eq(services.id, serviceId)).get();
    if (!service) return fail(c, 404, 'not_found', 'Service not found.');
    const input = c.req.valid('json');
    const id = crypto.randomUUID();
    try {
      await db.batch([
        db.insert(serviceSetAsides).values({ id, serviceId, ...input, createdAt: nowIso(), createdBy: c.var.user.id }),
        auditInsert(db, { actorUserId: c.var.user.id, action: 'service.set_aside_add', entity: 'service', entityId: serviceId, after: input }),
      ]);
    } catch (err) {
      if (isUniqueViolation(err)) return fail(c, 409, 'date_taken', 'A Set-aside already starts on that date.');
      throw err;
    }
    return c.json({ id }, 201);
  })
  .delete('/services/:id/prices/:priceId', manage, async (c) => {
    const db = c.var.db;
    const { id: serviceId, priceId } = c.req.param();
    const price = await db
      .select()
      .from(servicePrices)
      .where(and(eq(servicePrices.id, priceId), eq(servicePrices.serviceId, serviceId)))
      .get();
    if (!price) return fail(c, 404, 'not_found', 'Price not found.');
    if (price.effectiveFrom <= todayInManila()) {
      return fail(c, 409, 'already_effective', 'Only upcoming prices can be removed.');
    }
    await db.batch([
      db.delete(servicePrices).where(eq(servicePrices.id, priceId)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'service.price_remove', entity: 'service', entityId: serviceId, before: price }),
    ]);
    return c.json({ ok: true });
  })

  // ---- Promos ----
  .get('/promos', async (c) => {
    const [rows, used] = await Promise.all([c.var.db.select().from(promos).orderBy(asc(promos.validFrom)), lastUsed(c.var.db)]);
    return c.json({ promos: rows.map((p) => ({ ...p, used: used.has(p.id), lastUsed: used.get(p.id) ?? null })) });
  })
  .post('/promos', manage, zValidator('json', promoFields, invalidInput), async (c) => {
    const body = c.req.valid('json');
    const input = { ...body, weekdays: body.weekdays ?? [...EVERY_DAY] };
    const db = c.var.db;
    const service = await db.select({ id: services.id }).from(services).where(eq(services.id, input.serviceId)).get();
    if (!service) return fail(c, 400, 'unknown_service', 'Pick an existing service.');
    const id = crypto.randomUUID();
    await db.batch([
      db.insert(promos).values({ id, ...input, createdAt: nowIso() }),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'promo.create', entity: 'promo', entityId: id, after: input }),
    ]);
    return c.json({ id }, 201);
  })
  .put('/promos/:id', manage, zValidator('json', promoFields, invalidInput), async (c) => {
    const db = c.var.db;
    const id = c.req.param('id');
    const before = await db.select().from(promos).where(eq(promos.id, id)).get();
    if (!before) return fail(c, 404, 'not_found', 'Promo not found.');
    const body = c.req.valid('json');
    const input = { ...body, weekdays: body.weekdays ?? before.weekdays };
    // Correcting one of its past Sales checks these terms again, so they must stay what they were when it was sold.
    const terms = PROMO_TERMS.some((k) => String(input[k]) !== String(before[k]));
    const dates = input.validFrom !== before.validFrom || input.validTo !== before.validTo;
    const last = terms || dates ? (await lastUsed(db, id)).get(id) : undefined;
    if (last) {
      if (terms) return fail(c, 409, 'promo_used', 'This promo already has sales, so its service, discount, hours and weekdays can’t change. Add a new promo instead.');
      if (input.validFrom !== before.validFrom) return fail(c, 409, 'promo_used', 'This promo already has sales, so its first day can’t change.');
      if (before.validTo < todayInManila()) return fail(c, 409, 'promo_used', 'This run is over, so its dates can’t change. Use Run again for new dates.');
      if (input.validTo < last) return fail(c, 409, 'promo_used', `This promo was last used on ${last}, so it can’t end before that.`);
    }
    await db.batch([
      db.update(promos).set(input).where(eq(promos.id, id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'promo.update', entity: 'promo', entityId: id, before, after: input }),
    ]);
    return c.json({ ok: true });
  })

  // ---- Rooms ----
  .get('/rooms', async (c) => {
    return c.json({ rooms: await c.var.db.select().from(rooms).orderBy(asc(rooms.id)) });
  })
  .put('/rooms/:id', manage, zValidator('json', roomFields, invalidInput), async (c) => {
    const db = c.var.db;
    const id = Number(c.req.param('id'));
    const before = await db.select().from(rooms).where(eq(rooms.id, id)).get();
    if (!before) return fail(c, 404, 'not_found', 'Room not found.');
    const input = c.req.valid('json');
    await db.batch([
      db.update(rooms).set(input).where(eq(rooms.id, id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'room.update', entity: 'room', entityId: String(id), before, after: input }),
    ]);
    return c.json({ ok: true });
  })

  // ---- Holidays ----
  .get('/holidays', zValidator('query', z.object({ year: z.string().regex(/^\d{4}$/).optional() }), invalidInput), async (c) => {
    const { year } = c.req.valid('query');
    const rows = await c.var.db
      .select()
      .from(holidays)
      .where(year ? like(holidays.date, `${year}-%`) : undefined)
      .orderBy(asc(holidays.date));
    return c.json({ holidays: rows });
  })
  .put('/holidays/:date', manage, zValidator('param', z.object({ date: isoDate }), invalidInput), zValidator('json', holidayFields, invalidInput), async (c) => {
    const db = c.var.db;
    const { date } = c.req.valid('param');
    const input = c.req.valid('json');
    const before = await db.select().from(holidays).where(eq(holidays.date, date)).get();
    await db.batch([
      db.insert(holidays).values({ date, ...input }).onConflictDoUpdate({ target: holidays.date, set: input }),
      auditInsert(db, { actorUserId: c.var.user.id, action: before ? 'holiday.update' : 'holiday.create', entity: 'holiday', entityId: date, before, after: input }),
    ]);
    return c.json({ ok: true });
  })
  .delete('/holidays/:date', manage, async (c) => {
    const db = c.var.db;
    const date = c.req.param('date');
    const before = await db.select().from(holidays).where(eq(holidays.date, date)).get();
    if (!before) return fail(c, 404, 'not_found', 'Holiday not found.');
    await db.batch([
      db.delete(holidays).where(eq(holidays.date, date)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'holiday.delete', entity: 'holiday', entityId: date, before }),
    ]);
    return c.json({ ok: true });
  });
