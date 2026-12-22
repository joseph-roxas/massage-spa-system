import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { addMinutes, businessDayOf, flexModeFor, overlaps, payWeekOf, roomFits, TOP_UP_STEP_MIN, topUpStepPrices, type Centavos, type DayMove, type TopUpPart } from '@spa/domain';
import {
  auditLog,
  bookings,
  bookingTopUps,
  businessDays,
  cashOuts,
  PAYMENT_METHODS,
  payments,
  payrolls,
  rooms,
  sales,
  services,
  staff,
  users,
  voucherPayments,
  vouchers,
  voucherSales,
} from '@spa/db';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import type { AuthedEnv } from '../env';
import { auditInsert } from '../lib/audit';
import { applyCorrection, correctionBody, type Statement } from '../lib/corrections';
import { fail, invalidInput } from '../lib/http';
import { nowIso } from '../lib/time';
import { priceTopUp } from '../lib/top-ups';
import { isoDate } from '../lib/validation';
import { requireAuth, requireCapability } from '../auth/middleware';
import { refreshDraftFor } from './payroll';
import { checkout, price, saleStatements } from './sales';

type Booking = typeof bookings.$inferSelect;
type Sale = typeof sales.$inferSelect;

const instant = z.iso.datetime({ offset: true }).transform((s) => new Date(s).toISOString());
const NO_MOVE: DayMove = { cash: 0, gcash: 0 };
const moveBy = (method: string, amount: number): DayMove => ({ cash: method === 'cash' ? amount : 0, gcash: method === 'gcash' ? amount : 0 });
const figures = (s: Pick<Sale, 'discountType' | 'amountDue' | 'commissionAmount'>) => ({ discountType: s.discountType, amountDue: s.amountDue, commissionAmount: s.commissionAmount });

/** A Home Service is priced as a whole trip: it is undone and checked out again on the Front Desk while its day is open. */
const homeServiceRefused = (c: Context<AuthedEnv>) =>
  fail(c, 409, 'home_service', 'This is a home service. Undo its checkout on the Front Desk and check it out again while its day is open; on a closed day, reopen the day first.');

const paidSaleOf = (db: DrizzleD1Database, bookingId: string) => db.select().from(sales).where(and(eq(sales.bookingId, bookingId), eq(sales.status, 'paid'))).get();

const paymentBody = z.preprocess(
  // One line on its own is how a page opened before this release still sends it.
  (b) => {
    if (!b || typeof b !== 'object' || !('paymentId' in b)) return b;
    const { paymentId, method, gcashRef, ...rest } = b as Record<string, unknown>;
    return { ...rest, lines: [{ paymentId, method, gcashRef }] };
  },
  correctionBody({
    kind: z.enum(['sale', 'voucher_sale']),
    lines: z.array(z.object({ paymentId: z.string().min(1), method: z.enum(PAYMENT_METHODS), gcashRef: z.string().trim().max(40).nullish() })).min(1).max(4),
  }),
);

/** A correction that changes Commission is refused once that Therapist's Payroll for the week is approved. */
async function payrollLocked(c: Context<AuthedEnv>, sale: Pick<Sale, 'businessDay' | 'therapistId'>) {
  const week = payWeekOf(sale.businessDay, 'therapist').start;
  const fixed = await c.var.db
    .select({ id: payrolls.id })
    .from(payrolls)
    .where(and(eq(payrolls.staffId, sale.therapistId), eq(payrolls.weekStart, week), ne(payrolls.status, 'draft')))
    .get();
  return fixed ? fail(c, 409, 'payroll_locked', `The Payroll for the week of ${week} is already approved. Send it back to draft first.`) : null;
}

/** Brings a draft Payroll already generated for that week up to date with the corrected Commission. */
const refreshPayroll = (c: Context<AuthedEnv>, sale: Pick<Sale, 'businessDay' | 'therapistId'>) => () =>
  refreshDraftFor(c.var.db, sale.therapistId, payWeekOf(sale.businessDay, 'therapist').start, c.var.user.id);

/**
 * Prices a past Sale again for its Booking as corrected, by the checkout rules, keeping the Discount it was sold
 * with: Senior/PWD and Complimentary always, a Promo while the Service and start time still qualify. The
 * difference comes off (or onto) its cash payment, else its first. `keepCommission` is for a correction that
 * can't change what was earned.
 */
async function reprice(c: Context<AuthedEnv>, sale: Sale, corrected: Booking, options: { topUpPrices?: number[]; keepCommission?: boolean } = {}) {
  const db = c.var.db;
  const statutory = sale.discountType === 'senior' || sale.discountType === 'pwd' ? sale.discountType : null;
  const priced = await price(
    c,
    { bookingId: corrected.id, statutory, promoId: undefined, complimentary: sale.discountType === 'complimentary', voucherSerial: null },
    {
      booking: corrected,
      saleId: sale.id,
      topUpPrices: options.topUpPrices,
      soldWith: sale.discountType === 'promo' && sale.discountRef ? { promoId: sale.discountRef, percentBp: sale.discountBp } : undefined,
    },
  );
  if (priced instanceof Response) return priced;
  const q = priced.quote;
  const after = {
    serviceId: corrected.serviceId,
    regularPrice: q.regularPrice + q.topUpsTotal,
    topUpsTotal: q.topUpsTotal,
    discountType: q.discount.type,
    // Senior/PWD keep the ID number they were given; a Promo names itself.
    discountRef: q.discount.type === 'promo' ? q.discount.promoId : statutory ? sale.discountRef : null,
    discountBp: q.discount.bp,
    discountAmount: q.discount.amount,
    serviceAmount: q.serviceAmount,
    amountDue: q.amountDue,
    focKind: q.focKind,
    ...(options.keepCommission ? {} : { commissionBp: priced.commission.bp, commissionAmount: priced.commission.amount, setAside: priced.setAside, isHoliday: priced.isHoliday }),
  };
  const statements: Statement[] = [db.update(sales).set(after).where(eq(sales.id, sale.id))];
  const paymentChange = q.amountDue - sale.amountDue;
  let move = NO_MOVE;
  if (paymentChange !== 0) {
    const lines = await db.select().from(payments).where(eq(payments.saleId, sale.id)).orderBy(asc(payments.createdAt));
    const line = lines.find((p) => p.method === 'cash') ?? lines[0];
    if (!line || line.amount + paymentChange < 0) return fail(c, 409, 'payment_mismatch', 'The payments on this sale can’t absorb the new price. Void it and check out again instead.');
    statements.push(db.update(payments).set({ amount: line.amount + paymentChange }).where(eq(payments.id, line.id)));
    move = moveBy(line.method, paymentChange);
  }
  return { after, statements, move, paymentChange, change: { before: figures(sale), after: figures({ ...sale, ...after }) } };
}

/**
 * Correct sales (Super Admin): fixing a past Sale after the fact, on an open or a closed day. Each route finds
 * what changes and hands it to `applyCorrection`, which moves the closed day, keeps On-call Differences and
 * writes the audit log, or for `preview` only answers with the effect.
 */
export const correctionRoutes = new Hono<AuthedEnv>()
  .use(requireAuth)

  /**
   * One Business Day's finished Services with their Sales, and its Day Close,
   * for correcting a start time or the cash counted after the fact.
   */
  .get('/day-detail', requireCapability('day.reopen'), zValidator('query', z.object({ day: isoDate }), invalidInput), async (c) => {
    const db = c.var.db;
    const { day } = c.req.valid('query');
    const [rows, daySales, pays, dayRow, added, soldVouchers, voucherPays] = await Promise.all([
      db
        .select({ booking: bookings, serviceName: services.name, therapistName: staff.displayName, roomName: rooms.name })
        .from(bookings)
        .innerJoin(services, eq(services.id, bookings.serviceId))
        .leftJoin(staff, eq(staff.id, bookings.therapistId))
        .leftJoin(rooms, eq(rooms.id, bookings.roomId))
        .where(and(eq(bookings.businessDay, day), eq(bookings.status, 'done')))
        .orderBy(asc(bookings.startedAt)),
      db.select().from(sales).where(and(eq(sales.businessDay, day), eq(sales.status, 'paid'))),
      db.select().from(payments).where(eq(payments.businessDay, day)),
      db.select().from(businessDays).where(eq(businessDays.date, day)).get(),
      db
        .select({ bookingId: bookingTopUps.bookingId, minutes: bookingTopUps.minutes })
        .from(bookingTopUps)
        .innerJoin(bookings, eq(bookings.id, bookingTopUps.bookingId))
        .where(eq(bookings.businessDay, day)),
      db
        .select({ sale: voucherSales, serviceName: services.name })
        .from(voucherSales)
        .innerJoin(services, eq(services.id, voucherSales.serviceId))
        .where(and(eq(voucherSales.businessDay, day), eq(voucherSales.status, 'paid')))
        .orderBy(asc(voucherSales.createdAt)),
      db.select().from(voucherPayments).where(eq(voucherPayments.businessDay, day)),
    ]);
    const cards = soldVouchers.length
      ? await db
          .select({ serial: vouchers.serial, voucherSaleId: vouchers.voucherSaleId })
          .from(vouchers)
          .where(inArray(vouchers.voucherSaleId, soldVouchers.map((v) => v.sale.id)))
          .orderBy(asc(vouchers.serial))
      : [];
    const paymentLine = (p: { id: string; method: string; amount: number; gcashRef: string | null }) => ({ id: p.id, method: p.method, amount: p.amount, gcashRef: p.gcashRef });
    const [corrections, gcashTips] = await Promise.all([
      dayCorrections(db, day),
      db
        .select({ id: cashOuts.id, amount: cashOuts.amount, purpose: cashOuts.purpose })
        .from(cashOuts)
        .where(and(eq(cashOuts.businessDay, day), eq(cashOuts.category, 'gcash_tip')))
        .orderBy(asc(cashOuts.createdAt)),
    ]);
    return c.json({
      day: dayRow ?? null,
      corrections,
      gcashTips,
      voucherSales: soldVouchers.map(({ sale: v, serviceName }) => ({
        id: v.id,
        serviceName,
        buyerName: v.buyerName,
        qtyPaid: v.qtyPaid,
        qtyFree: v.qtyFree,
        total: v.total,
        createdAt: v.createdAt,
        serials: cards.filter((x) => x.voucherSaleId === v.id).map((x) => x.serial),
        payments: voucherPays.filter((p) => p.voucherSaleId === v.id).map(paymentLine),
      })),
      services: rows.map(({ booking: b, serviceName, therapistName, roomName }) => {
        const sale = daySales.find((s) => s.bookingId === b.id) ?? null;
        return {
          bookingId: b.id,
          guestName: b.guestName,
          serviceId: b.serviceId,
          serviceName,
          therapistName,
          roomId: b.roomId,
          roomName,
          startedAt: b.startedAt,
          doneAt: b.doneAt,
          enteredLate: b.enteredLate,
          /** An Added Service, which Remove service can take out. */
          addedService: !!b.parentBookingId,
          therapistId: b.therapistId,
          /** Nothing follows it, so Add a service after this can go here. */
          last: !rows.some((x) => x.booking.parentBookingId === b.id),
          addedMin: added.filter((a) => a.bookingId === b.id).reduce((s, a) => s + a.minutes, 0),
          sale: sale && {
            id: sale.id,
            regularPrice: sale.regularPrice,
            discountType: sale.discountType,
            discountAmount: sale.discountAmount,
            amountDue: sale.amountDue,
            topUpsTotal: sale.topUpsTotal,
            payments: pays.filter((p) => p.saleId === sale.id).map(paymentLine),
          },
        };
      }),
    });
  })

  /**
   * Moves a finished Service to the time it really started (same length), e.g. one entered late without its real
   * time, and re-prices its Sale by the checkout rules, so a missed Happy Hours applies. Commission does not change.
   */
  .post('/correct-start', requireCapability('day.reopen'), zValidator('json', correctionBody({ bookingId: z.string().min(1), startedAt: instant }), invalidInput), async (c) => {
    const db = c.var.db;
    const input = c.req.valid('json');
    const booking = await db.select().from(bookings).where(eq(bookings.id, input.bookingId)).get();
    if (booking?.homeTripId) return homeServiceRefused(c);
    if (!booking || booking.status !== 'done' || !booking.startedAt || !booking.doneAt) return fail(c, 409, 'not_done', 'Only a finished service can have its start time corrected.');
    if (businessDayOf(new Date(input.startedAt)) !== booking.businessDay) return fail(c, 400, 'other_day', 'The start time must be on the same Business Day.');
    const shift = new Date(input.startedAt).getTime() - new Date(booking.startedAt).getTime();
    const doneAt = new Date(new Date(booking.doneAt).getTime() + shift).toISOString();
    if (doneAt > nowIso()) return fail(c, 400, 'in_future', 'With that start, the service would end later than now.');
    const times = { startedAt: input.startedAt, doneAt };

    const sale = await paidSaleOf(db, booking.id);
    // Only a Sale with no Discount or a Promo depends on the start time; the others keep their price.
    const priced = sale && (sale.discountType === 'none' || sale.discountType === 'promo') ? await reprice(c, sale, { ...booking, ...times }, { keepCommission: true }) : null;
    if (priced instanceof Response) return priced;
    const changed = priced?.paymentChange ? priced : null;
    const after = { ...times, ...(changed ? { discountType: changed.after.discountType, amountDue: changed.after.amountDue, paymentChange: changed.paymentChange } : {}) };
    return applyCorrection(c, input, {
      businessDay: booking.businessDay,
      move: changed?.move ?? NO_MOVE,
      sale: sale ? (changed?.change ?? { before: figures(sale), after: figures(sale) }) : null,
      statements: [db.update(bookings).set(times).where(eq(bookings.id, booking.id)), ...(changed?.statements ?? [])],
      audit: { action: 'booking.correct_start', entity: 'booking', entityId: booking.id, before: { startedAt: booking.startedAt, doneAt: booking.doneAt, amountDue: sale?.amountDue }, after },
      result: after,
    });
  })

  /**
   * Changes the Service of a finished, paid one entered wrongly. Same start, the new Service's length and price,
   * and its Commission follows the new Service. Not for a Voucher (it covers one Service) or a sale with Top-ups.
   */
  .post('/correct-service', requireCapability('day.reopen'), zValidator('json', correctionBody({ bookingId: z.string().min(1), serviceId: z.string().min(1) }), invalidInput), async (c) => {
    const db = c.var.db;
    const input = c.req.valid('json');
    const booking = await db.select().from(bookings).where(eq(bookings.id, input.bookingId)).get();
    if (booking?.homeTripId) return homeServiceRefused(c);
    if (!booking || booking.status !== 'done' || !booking.startedAt || !booking.doneAt || !booking.therapistId) return fail(c, 409, 'not_done', 'Only a finished service can have its service corrected.');
    const [sale, service] = await Promise.all([paidSaleOf(db, booking.id), db.select().from(services).where(eq(services.id, input.serviceId)).get()]);
    if (!sale) return fail(c, 409, 'not_paid', 'This service has not been checked out. Change it at checkout instead.');
    if (!service || !service.active) return fail(c, 400, 'unknown_service', 'Pick a service.');
    if (service.id === booking.serviceId) return fail(c, 400, 'same_service', 'That is already its service.');
    if (sale.discountType === 'voucher') return fail(c, 409, 'voucher_sale', 'A Voucher covers one specific Service. Void this sale and check out again instead.');
    if (sale.topUpsTotal > 0) return fail(c, 409, 'has_top_ups', 'This sale has added time. Remove the added time first, then correct the service.');
    const locked = await payrollLocked(c, sale);
    if (locked) return locked;

    const doneAt = addMinutes(booking.startedAt, service.durationMin);
    if (doneAt > nowIso()) return fail(c, 400, 'in_future', 'With that service, it would end later than now.');
    const served = { serviceId: service.id, durationMin: service.durationMin, doneAt };
    const priced = await reprice(c, sale, { ...booking, ...served });
    if (priced instanceof Response) return priced;
    const after = { ...served, regularPrice: priced.after.regularPrice, ...priced.change.after, paymentChange: priced.paymentChange };
    return applyCorrection(c, input, {
      businessDay: sale.businessDay,
      move: priced.move,
      sale: priced.change,
      therapistId: sale.therapistId,
      statements: [db.update(bookings).set(served).where(eq(bookings.id, booking.id)), ...priced.statements],
      audit: {
        action: 'sale.correct_service',
        entity: 'sale',
        entityId: sale.id,
        before: { serviceId: booking.serviceId, durationMin: booking.durationMin, doneAt: booking.doneAt, regularPrice: sale.regularPrice, ...priced.change.before },
        after,
      },
      result: after,
      afterSave: refreshPayroll(c, sale),
    });
  })

  /**
   * Takes added time off a finished, paid Service, e.g. 3 hours entered for 2. The latest steps go first; the steps
   * that stay are priced again (two halves still make a full hour), and Commission follows. Its end comes back if
   * it ran past the shorter length. Not for a Voucher sale.
   */
  .post(
    '/remove-added-time',
    requireCapability('day.reopen'),
    zValidator('json', correctionBody({ bookingId: z.string().min(1), minutes: z.number().int().positive().multipleOf(TOP_UP_STEP_MIN, 'Remove added time in 30-minute steps.') }), invalidInput),
    async (c) => {
      const db = c.var.db;
      const input = c.req.valid('json');
      const booking = await db.select().from(bookings).where(eq(bookings.id, input.bookingId)).get();
    if (booking?.homeTripId) return homeServiceRefused(c);
      if (!booking || booking.status !== 'done' || !booking.startedAt || !booking.doneAt || !booking.therapistId) return fail(c, 409, 'not_done', 'Only a finished service can have added time removed.');
      const [sale, service, steps] = await Promise.all([
        paidSaleOf(db, booking.id),
        db.select().from(services).where(eq(services.id, booking.serviceId)).get(),
        db.select().from(bookingTopUps).where(eq(bookingTopUps.bookingId, booking.id)).orderBy(asc(bookingTopUps.createdAt), asc(bookingTopUps.id)),
      ]);
      if (!sale) return fail(c, 409, 'not_paid', 'This service has not been checked out yet.');
      if (sale.discountType === 'voucher') return fail(c, 409, 'voucher_sale', 'This sale was paid with a Voucher, which this correction can’t re-price.');
      const added = steps.reduce((s, t) => s + t.minutes, 0);
      if (!added) return fail(c, 409, 'no_added_time', 'This service has no added time.');
      if (input.minutes > added) return fail(c, 400, 'too_much', `Only ${added} minutes were added.`);
      const locked = await payrollLocked(c, sale);
      if (locked) return locked;

      // The latest steps go; the rest are priced again per massage, so an odd half-hour left over costs a half-hour.
      let left = input.minutes;
      const removed: typeof steps = [];
      for (const step of [...steps].reverse()) {
        if (left <= 0) break;
        removed.push(step);
        left -= step.minutes;
      }
      const kept = steps.filter((s) => !removed.includes(s));
      const keptPrices = new Map<string, number>();
      for (const part of new Set(kept.map((s) => s.part))) {
        const ofPart = kept.filter((s) => s.part === part);
        const step = await priceTopUp(db, service!, booking.businessDay, part as TopUpPart | null);
        if ('problem' in step) return fail(c, step.problem.status, step.problem.code, step.problem.message);
        topUpStepPrices(ofPart.length, step.price, step.hourPrice).forEach((p, i) => keptPrices.set(ofPart[i]!.id, p));
      }
      const minutesRemoved = removed.reduce((s, t) => s + t.minutes, 0);
      const durationMin = booking.durationMin - minutesRemoved;
      const shortEnd = addMinutes(booking.startedAt, durationMin);
      const served = { durationMin, doneAt: booking.doneAt > shortEnd ? shortEnd : booking.doneAt };
      const priced = await reprice(c, sale, { ...booking, ...served }, { topUpPrices: kept.map((s) => keptPrices.get(s.id)!) });
      if (priced instanceof Response) return priced;
      const after = { ...served, minutesRemoved, regularPrice: priced.after.regularPrice, topUpsTotal: priced.after.topUpsTotal, ...priced.change.after, paymentChange: priced.paymentChange };
      return applyCorrection(c, input, {
        businessDay: sale.businessDay,
        move: priced.move,
        sale: priced.change,
        therapistId: sale.therapistId,
        statements: [
          db.delete(bookingTopUps).where(inArray(bookingTopUps.id, removed.map((s) => s.id))),
          ...kept.filter((s) => keptPrices.get(s.id) !== s.price).map((s) => db.update(bookingTopUps).set({ price: keptPrices.get(s.id)! }).where(eq(bookingTopUps.id, s.id))),
          db.update(bookings).set(served).where(eq(bookings.id, booking.id)),
          ...priced.statements,
        ],
        audit: {
          action: 'sale.remove_added_time',
          entity: 'sale',
          entityId: sale.id,
          before: { durationMin: booking.durationMin, doneAt: booking.doneAt, topUps: steps.map((s) => ({ minutes: s.minutes, price: s.price, part: s.part })), regularPrice: sale.regularPrice, ...priced.change.before },
          after,
        },
        result: after,
        afterSave: refreshPayroll(c, sale),
      });
    },
  )

  /**
   * Takes a paid Added Service out entirely, e.g. one added by mistake (Remove service), with any added time on it.
   * Its Sale is voided (never deleted) and its Booking cancelled, so it counts in no sales, Commission or Royalty,
   * and a Voucher used on it can be used again. Its times are kept, so the Rotation place it cost stays.
   */
  .post('/remove-service', requireCapability('day.reopen'), zValidator('json', correctionBody({ bookingId: z.string().min(1) }), invalidInput), async (c) => {
    const db = c.var.db;
    const input = c.req.valid('json');
    const booking = await db.select().from(bookings).where(eq(bookings.id, input.bookingId)).get();
    if (booking?.homeTripId) return homeServiceRefused(c);
    if (!booking || booking.status !== 'done') return fail(c, 409, 'not_done', 'Only a finished service can be removed.');
    if (!booking.parentBookingId) return fail(c, 409, 'not_added_service', 'Only an Added Service can be removed. The guest’s first service stays.');
    const sale = await paidSaleOf(db, booking.id);
    if (!sale) return fail(c, 409, 'not_paid', 'This service has not been checked out. The desk can cancel it before payment.');
    const locked = await payrollLocked(c, sale);
    if (locked) return locked;

    const lines = await db.select().from(payments).where(eq(payments.saleId, sale.id));
    const paidBy = (method: string) => lines.filter((p) => p.method === method).reduce((s, p) => s + p.amount, 0);
    return applyCorrection(c, input, {
      businessDay: sale.businessDay,
      move: { cash: 0 - paidBy('cash'), gcash: 0 - paidBy('gcash') },
      sale: { before: figures(sale), after: null },
      therapistId: sale.therapistId,
      statements: [
        db.update(sales).set({ status: 'voided', voidReason: input.reason, voidedBy: c.var.user.id }).where(and(eq(sales.id, sale.id), eq(sales.status, 'paid'))),
        // The Super Admin removed it, so it needs no check on Needs Attention.
        db.update(bookings).set({ status: 'cancelled', cancelReason: input.reason, cancelCheckedAt: nowIso() }).where(eq(bookings.id, booking.id)),
        ...(sale.discountType === 'voucher' ? [db.update(vouchers).set({ status: 'unused', redeemedSaleId: null, redeemedAt: null }).where(eq(vouchers.redeemedSaleId, sale.id))] : []),
      ],
      audit: {
        action: 'sale.remove_service',
        entity: 'sale',
        entityId: sale.id,
        before: { ...sale, payments: lines.map((p) => ({ method: p.method, amount: p.amount, gcashRef: p.gcashRef })) },
        after: { bookingId: booking.id, status: 'voided' },
      },
      result: { amountRemoved: sale.amountDue },
      afterSave: refreshPayroll(c, sale),
    });
  })

  /**
   * An Added Service the desk forgot to record, added after the last Service of a paid stay (Add a service after
   * this). Same Room, by default the same Therapist, starting when that Service ended. Priced and commissioned by
   * the checkout rules at its start, and paid by the method given.
   */
  .post(
    '/add-service',
    requireCapability('day.reopen'),
    zValidator(
      'json',
      correctionBody({
        afterBookingId: z.string().min(1),
        serviceId: z.string().min(1),
        therapistId: z.string().min(1).optional(),
        startedAt: instant.optional(),
        statutory: checkout.shape.statutory,
        complimentaryReason: checkout.shape.complimentaryReason,
        method: z.enum(PAYMENT_METHODS).default('cash'),
        gcashRef: z.string().trim().max(40).nullish(),
      }),
      invalidInput,
    ),
    async (c) => {
      const db = c.var.db;
      const input = c.req.valid('json');
      const after = await db.select().from(bookings).where(eq(bookings.id, input.afterBookingId)).get();
      if (!after || after.status !== 'done' || !after.doneAt || !after.roomId || !after.therapistId) return fail(c, 409, 'not_done', 'A service can only be added after a finished one.');
      const [afterSale, next, service, room] = await Promise.all([
        paidSaleOf(db, after.id),
        db.select({ id: bookings.id }).from(bookings).where(and(eq(bookings.parentBookingId, after.id), inArray(bookings.status, ['scheduled', 'waiting', 'in_service', 'done']))).get(),
        db.select().from(services).where(eq(services.id, input.serviceId)).get(),
        db.select().from(rooms).where(eq(rooms.id, after.roomId)).get(),
      ]);
      if (!afterSale) return fail(c, 409, 'not_paid', 'This service has not been checked out yet. Add the service at the desk instead.');
      if (next) return fail(c, 409, 'not_last', 'Another service follows this one. Add it after the last service of the stay.');
      if (!service || !service.active) return fail(c, 400, 'unknown_service', 'Pick a service that is offered.');
      const therapistId = input.therapistId ?? after.therapistId;
      const therapist = await db.select().from(staff).where(eq(staff.id, therapistId)).get();
      if (!therapist || therapist.kind !== 'therapist') return fail(c, 400, 'unknown_therapist', 'Pick a therapist.');
      const flexMode = room ? flexModeFor(room, after.flexMode, service) : after.flexMode;
      if (!room || !roomFits({ ...room, active: true }, service, flexMode)) return fail(c, 400, 'room_unsuitable', 'That service can’t be done in this room.');

      const startedAt = input.startedAt ?? after.doneAt;
      const doneAt = addMinutes(startedAt, service.durationMin);
      if (businessDayOf(new Date(startedAt)) !== after.businessDay) return fail(c, 400, 'other_day', 'The service must start on the same Business Day.');
      if (startedAt < after.startedAt!) return fail(c, 400, 'too_early', 'It must start after the service it follows started.');
      if (doneAt > nowIso()) return fail(c, 400, 'in_future', 'With that start, the service would end later than now.');
      // Nobody else in the Room, and the Therapist with no other Guest, at the time.
      const span = { start: startedAt, end: doneAt };
      const sameDay = await db.select().from(bookings).where(and(eq(bookings.businessDay, after.businessDay), inArray(bookings.status, ['in_service', 'done'])));
      const busy = sameDay.find(
        (b) => b.startedAt && (b.roomId === room.id || b.therapistId === therapistId) && overlaps(span, { start: b.startedAt, end: b.doneAt ?? nowIso() }),
      );
      if (busy) {
        const who = busy.therapistId === therapistId ? `${therapist.displayName} was with another guest then` : `${room.name} had another guest then`;
        return fail(c, 409, 'busy', `${who} (${busy.guestName || 'a walk-in guest'}).`);
      }
      const earned = { businessDay: after.businessDay, therapistId };
      const locked = await payrollLocked(c, earned);
      if (locked) return locked;

      const now = nowIso();
      const row: typeof bookings.$inferInsert & Booking = {
        ...after,
        id: crypto.randomUUID(),
        serviceId: service.id,
        durationMin: service.durationMin,
        scheduledAt: startedAt,
        // The same Therapist keeps the Guest as they were (requested or not); another one took them as a Rotation turn.
        requestedTherapistId: therapistId === after.therapistId ? after.requestedTherapistId : null,
        therapistId,
        flexMode,
        parentBookingId: after.id,
        overrideReason: null,
        notes: null,
        startedAt,
        doneAt,
        cancelReason: null,
        enteredLate: false,
        lateCheckedAt: null,
        cancelCheckedAt: null,
        createdAt: now,
        createdBy: c.var.user.id,
      };
      const item = { bookingId: row.id, statutory: input.statutory, promoId: undefined, complimentaryReason: input.complimentaryReason, voucherSerial: null };
      const priced = await price(
        c,
        { bookingId: row.id, statutory: input.statutory?.kind ?? null, promoId: undefined, complimentary: !!input.complimentaryReason, voucherSerial: null },
        { booking: row, saleId: '', topUpPrices: [] },
      );
      if (priced instanceof Response) return priced;
      const q = priced.quote;
      const gcashRef = input.method === 'gcash' ? input.gcashRef?.trim() || null : null;
      if (!input.preview && input.method === 'gcash' && q.amountDue > 0 && !gcashRef) return fail(c, 400, 'gcash_ref_required', 'Enter the GCash reference number.');

      const summary = { startedAt, doneAt, therapistName: therapist.displayName, regularPrice: q.regularPrice, discount: q.discount, amountDue: q.amountDue, commissionAmount: priced.commission.amount };
      // A preview has no reference yet, and writes none of this.
      const lines = q.amountDue > 0 ? [{ method: input.method, amount: q.amountDue as Centavos, gcashRef: gcashRef ?? '' }] : [];
      const written = saleStatements(c, item, priced, lines, null, now);
      return applyCorrection(
        c,
        input,
        {
          businessDay: after.businessDay,
          move: moveBy(input.method, q.amountDue),
          sale: { before: null, after: { discountType: q.discount.type, amountDue: q.amountDue, commissionAmount: priced.commission.amount } },
          therapistId,
          statements: [db.insert(bookings).values(row), ...written.statements],
          audit: {
            action: 'sale.add_service',
            entity: 'sale',
            entityId: written.id,
            before: { afterBookingId: after.id },
            after: { bookingId: row.id, serviceId: service.id, therapistId, ...summary, method: input.method },
          },
          result: summary,
          created: { bookingId: row.id, saleId: written.id },
          afterSave: refreshPayroll(c, earned),
        },
        201,
      );
    },
  )

  /**
   * Records the Room a finished Service was really done in, e.g. to trace a lost item.
   * Refused if another Guest was in that Room at the time. Nothing is re-priced.
   */
  .post(
    '/correct-room',
    requireCapability('day.reopen'),
    zValidator('json', z.object({ bookingId: z.string().min(1), roomId: z.number().int().positive(), reason: z.string().trim().min(3, 'Give a short reason.').max(300) }), invalidInput),
    async (c) => {
      const db = c.var.db;
      const input = c.req.valid('json');
      const booking = await db.select().from(bookings).where(eq(bookings.id, input.bookingId)).get();
    if (booking?.homeTripId) return homeServiceRefused(c);
      if (!booking || booking.status !== 'done' || !booking.startedAt || !booking.doneAt) return fail(c, 409, 'not_done', 'Only a finished service can have its room corrected.');
      if (booking.roomId === input.roomId) return fail(c, 400, 'same_room', 'That is already its room.');
      const [room, service, sameRoom] = await Promise.all([
        db.select().from(rooms).where(eq(rooms.id, input.roomId)).get(),
        db.select().from(services).where(eq(services.id, booking.serviceId)).get(),
        db
          .select({ id: bookings.id, guestName: bookings.guestName, startedAt: bookings.startedAt, doneAt: bookings.doneAt, status: bookings.status })
          .from(bookings)
          .where(and(eq(bookings.roomId, input.roomId), eq(bookings.businessDay, booking.businessDay), ne(bookings.id, booking.id))),
      ]);
      if (!room || !room.active) return fail(c, 400, 'unknown_room', 'Pick a room that is in use.');
      const span = { start: booking.startedAt, end: booking.doneAt };
      const clash = sameRoom.find((b) => (b.status === 'done' || b.status === 'in_service') && b.startedAt && overlaps(span, { start: b.startedAt, end: b.doneAt ?? nowIso() }));
      if (clash) return fail(c, 409, 'room_taken', `${room.name} had another guest then (${clash.guestName || 'a walk-in guest'}).`);
      // The Flex Room takes a foot service on its recliner, anything else on its floor bed.
      const flexMode = room.isFlex ? (service?.isFootType ? 'recliner' : 'floor') : null;
      await db.batch([
        db.update(bookings).set({ roomId: room.id, flexMode }).where(eq(bookings.id, booking.id)),
        auditInsert(db, { actorUserId: c.var.user.id, action: 'booking.correct_room', entity: 'booking', entityId: booking.id, before: { roomId: booking.roomId, flexMode: booking.flexMode }, after: { roomId: room.id, flexMode }, reason: input.reason }),
      ]);
      return c.json({ ok: true, roomId: room.id });
    },
  )

  /**
   * Payment lines of one sale entered as the wrong Payment Method (Cash for GCash, or back), on a Service sale or a
   * Voucher sale. The amounts stay; GCash needs its reference. Commission and Royalty don't change, so an approved
   * Payroll doesn't block it.
   */
  .post('/correct-payment', requireCapability('day.reopen'), zValidator('json', paymentBody, invalidInput), async (c) => {
    const db = c.var.db;
    const input = c.req.valid('json');
    const ids = input.lines.map((l) => l.paymentId);
    if (new Set(ids).size !== ids.length) return fail(c, 400, 'duplicate_payment', 'A payment is listed twice.');
    const found =
      input.kind === 'sale'
        ? await db
            .select({ id: payments.id, saleId: payments.saleId, businessDay: payments.businessDay, method: payments.method, amount: payments.amount, gcashRef: payments.gcashRef, status: sales.status })
            .from(payments)
            .innerJoin(sales, eq(sales.id, payments.saleId))
            .where(inArray(payments.id, ids))
        : await db
            .select({ id: voucherPayments.id, saleId: voucherPayments.voucherSaleId, businessDay: voucherPayments.businessDay, method: voucherPayments.method, amount: voucherPayments.amount, gcashRef: voucherPayments.gcashRef, status: voucherSales.status })
            .from(voucherPayments)
            .innerJoin(voucherSales, eq(voucherSales.id, voucherPayments.voucherSaleId))
            .where(inArray(voucherPayments.id, ids));
    if (found.length !== ids.length || found.some((l) => l.status !== 'paid')) return fail(c, 404, 'not_found', 'Payment not found.');
    if (found.some((l) => l.saleId !== found[0]!.saleId)) return fail(c, 400, 'other_sale', 'Correct one sale at a time.');

    const table = input.kind === 'sale' ? payments : voucherPayments;
    const statements: Statement[] = [];
    const entries = [];
    const move = { ...NO_MOVE };
    for (const want of input.lines) {
      const line = found.find((l) => l.id === want.paymentId)!;
      const gcashRef = want.method === 'gcash' ? want.gcashRef?.trim() || null : null;
      if (!input.preview && want.method === 'gcash' && !gcashRef) return fail(c, 400, 'gcash_ref_required', 'Enter the GCash reference number.');
      if (line.method === want.method && line.gcashRef === gcashRef) return fail(c, 400, 'unchanged', 'That is already how it was paid.');
      statements.push(db.update(table).set({ method: want.method, gcashRef }).where(eq(table.id, line.id)));
      entries.push({
        action: input.kind === 'sale' ? 'payment.correct_method' : 'voucher_payment.correct_method',
        entity: input.kind === 'sale' ? 'payment' : 'voucher_payment',
        entityId: line.id,
        before: { method: line.method, gcashRef: line.gcashRef },
        after: { method: want.method, gcashRef },
      });
      // Only a change of method moves money between the Cash and GCash counts; a new reference alone doesn't.
      if (line.method !== want.method) {
        const toCash = want.method === 'cash' ? line.amount : -line.amount;
        move.cash += toCash;
        move.gcash -= toCash;
      }
    }
    // Each line is its own correction on the day's list; the last one carries the day's figures.
    const audit = entries.pop()!;
    statements.push(...entries.map((e) => auditInsert(db, { ...e, actorUserId: c.var.user.id, reason: input.reason })));
    return applyCorrection(c, input, { businessDay: found[0]!.businessDay, move, statements, audit });
  });

/** What each correction on Correct sales is called on the day's list. */
const CORRECTION_LABELS: Record<string, string> = {
  'day.counted_corrected': 'Cash count corrected',
  'day.reopen': 'Day reopened',
  'sale.void': 'Checkout voided',
  'booking.correct_start': 'Start time corrected',
  'booking.correct_room': 'Room corrected',
  'sale.correct_service': 'Service corrected',
  'sale.remove_added_time': 'Added time removed',
  'sale.remove_service': 'Service removed',
  'sale.add_service': 'Service added',
  'payment.correct_method': 'Payment method corrected',
  'voucher_payment.correct_method': 'Voucher payment method corrected',
  'payroll.release_not_from_shop': 'Payroll payment marked not from the shop’s cash',
  'payroll.release_remove': 'Payroll payment removed',
  'cash_advance.not_from_shop': 'Cash advance marked not from the shop’s cash',
  'cash.handover_remove': 'Handover removed',
};

type Json = Record<string, unknown> | null;
const parse = (s: string | null): Json => {
  try {
    return s ? (JSON.parse(s) as Json) : null;
  } catch {
    return null;
  }
};
const pesoText = (v: unknown) => (typeof v === 'number' ? `₱${(v / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—');
const methodText = (m: unknown) => (m === 'gcash' ? 'GCash' : m === 'cash' ? 'Cash' : String(m ?? '—'));

/**
 * Every correction made to one Business Day, oldest first: when, by whom, what changed (with the count when it
 * was the count that changed) and the reason given. Read from the audit log, so nothing new is stored.
 */
async function dayCorrections(db: DrizzleD1Database, day: string) {
  const [dayBookings, daySales, dayPays] = await Promise.all([
    db
      .select({ id: bookings.id, guestName: bookings.guestName, serviceName: services.name })
      .from(bookings)
      .innerJoin(services, eq(services.id, bookings.serviceId))
      .where(eq(bookings.businessDay, day)),
    db.select({ id: sales.id, bookingId: sales.bookingId }).from(sales).where(eq(sales.businessDay, day)),
    db.select({ id: payments.id, saleId: payments.saleId }).from(payments).where(eq(payments.businessDay, day)),
  ]);
  // Subqueries, not lists of ids: D1 allows only 100 bound values in a query.
  const ofDay = (entity: string, table: typeof bookings | typeof sales | typeof payments | typeof voucherPayments) =>
    sql`(${auditLog.entity} = ${entity} AND ${auditLog.entityId} IN (SELECT ${table.id} FROM ${table} WHERE ${table.businessDay} = ${day}))`;
  const rows = await db
    .select({ log: auditLog, byName: sql<string | null>`${users.firstName} || ' ' || ${users.lastName}` })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorUserId))
    .where(
      and(
        inArray(auditLog.action, Object.keys(CORRECTION_LABELS)),
        sql`(
          (${auditLog.entity} = 'business_day' AND ${auditLog.entityId} = ${day})
          OR ${ofDay('booking', bookings)}
          OR ${ofDay('sale', sales)}
          OR ${ofDay('payment', payments)}
          OR ${ofDay('voucher_payment', voucherPayments)}
          OR (${auditLog.action} IN ('payroll.release_not_from_shop', 'payroll.release_remove') AND json_extract(${auditLog.beforeJson}, '$.release.businessDay') = ${day})
          OR (${auditLog.action} = 'cash_advance.not_from_shop' AND json_extract(${auditLog.beforeJson}, '$.advance.businessDay') = ${day})
          OR (${auditLog.action} = 'cash.handover_remove' AND json_extract(${auditLog.beforeJson}, '$.transfer.businessDay') = ${day})
        )`,
      ),
    )
    .orderBy(asc(auditLog.createdAt));
  const bookingOf = (saleId: string) => daySales.find((x) => x.id === saleId)?.bookingId ?? null;
  const serviceLine = (bookingId: string | null) => {
    const b = dayBookings.find((x) => x.id === bookingId);
    return b ? `${b.serviceName}${b.guestName ? ` · ${b.guestName}` : ''}` : null;
  };
  return rows.map(({ log, byName }) => {
    const before = parse(log.beforeJson);
    const after = parse(log.afterJson);
    let detail: string | null = null;
    let counted: { before: number | null; after: number | null } | null = null;
    switch (log.action) {
      case 'day.counted_corrected':
        counted = { before: (before?.countedCash as number | null) ?? null, after: (after?.countedCash as number | null) ?? null };
        detail = `Count ${pesoText(counted.before)} → ${pesoText(counted.after)}`;
        break;
      case 'booking.correct_start':
      case 'booking.correct_room':
        detail = serviceLine(log.entityId);
        break;
      case 'sale.correct_service':
      case 'sale.remove_added_time':
      case 'sale.void': {
        const line = serviceLine(bookingOf(log.entityId));
        const price = before?.amountDue !== undefined && after?.amountDue !== undefined ? `${pesoText(before.amountDue)} → ${pesoText(after.amountDue)}` : null;
        detail = [line, price].filter(Boolean).join(' · ') || null;
        break;
      }
      case 'sale.remove_service':
        detail = [serviceLine((after?.bookingId as string) ?? bookingOf(log.entityId)), before?.amountDue !== undefined ? pesoText(before.amountDue) : null].filter(Boolean).join(' · ') || null;
        break;
      case 'sale.add_service':
        detail = [serviceLine((after?.bookingId as string) ?? null), after?.amountDue !== undefined ? pesoText(after.amountDue) : null].filter(Boolean).join(' · ') || null;
        break;
      case 'payment.correct_method': {
        const sale = dayPays.find((p) => p.id === log.entityId)?.saleId;
        detail = [serviceLine(sale ? bookingOf(sale) : null), `${methodText(before?.method)} → ${methodText(after?.method)}`].filter(Boolean).join(' · ');
        break;
      }
      case 'voucher_payment.correct_method':
        detail = `${methodText(before?.method)} → ${methodText(after?.method)}`;
        break;
      case 'payroll.release_remove':
      case 'payroll.release_not_from_shop': {
        const release = before?.release as { amount?: number } | undefined;
        detail = release?.amount !== undefined ? pesoText(release.amount) : null;
        break;
      }
      case 'cash_advance.not_from_shop': {
        const advance = before?.advance as { amount?: number } | undefined;
        detail = advance?.amount !== undefined ? pesoText(advance.amount) : null;
        break;
      }
      case 'cash.handover_remove': {
        const transfer = before?.transfer as { amount?: number } | undefined;
        detail = transfer?.amount !== undefined ? pesoText(transfer.amount) : null;
        break;
      }
    }
    return { id: log.id, at: log.createdAt, byName, action: log.action, label: CORRECTION_LABELS[log.action]!, detail, counted, reason: log.reason };
  });
}
