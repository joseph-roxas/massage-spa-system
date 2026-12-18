import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import {
  addMinutes,
  businessDayOf,
  overlaps,
  can,
  commissionFor,
  commissionRateOn,
  bundleUse,
  compactSerial,
  effectiveOn,
  flexModeFor,
  paymentProblem,
  payWeekOf,
  promoProblem,
  quoteSale,
  redemptionIsFree,
  redemptionProblem,
  roomFits,
  splitPayments,
  stayOf,
  toManila,
  TOP_UP_STEP_MIN,
  topUpStepPrices,
  type Centavos,
  type PaymentLine,
  type Quote,
  type TopUpPart,
} from '@spa/domain';
import {
  auditLog,
  bookings,
  bookingTopUps,
  businessDays,
  cashOuts,
  commissionRates,
  holidays,
  PAYMENT_METHODS,
  payments,
  payrolls,
  promos,
  rooms,
  sales,
  servicePrices,
  serviceSetAsides,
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
import { openDayFor, requireOpenDay } from '../lib/business-days';
import { fail, invalidInput } from '../lib/http';
import { nowIso } from '../lib/time';
import { priceTopUp } from '../lib/top-ups';
import { centavos, isoDate } from '../lib/validation';
import { requireAuth, requireCapability } from '../auth/middleware';

/** What changes the price: lenient, so the screen can re-price while the ID number is still being typed. */
const quoteBody = z.object({
  bookingId: z.string().min(1),
  statutory: z.enum(['senior', 'pwd']).nullable().default(null),
  /** The Promo picked at checkout, or null for none; left out, the best that applies. */
  promoId: z.string().min(1).nullish(),
  complimentary: z.boolean().default(false),
  voucherSerial: z.string().trim().max(40).nullable().default(null),
});

const checkout = z.object({
  bookingId: z.string().min(1),
  statutory: z
    .object({ kind: z.enum(['senior', 'pwd']), idNumber: z.string().trim().min(3, 'Enter the ID number.').max(40) })
    .nullable()
    .default(null),
  promoId: z.string().min(1).nullish(),
  /** Super Admin only. */
  complimentaryReason: z.string().trim().min(3, 'Give a short reason.').max(300).nullable().default(null),
  voucherSerial: z.string().trim().max(40).nullable().default(null),
});

const payment = z.object({
  method: z.enum(PAYMENT_METHODS),
  amount: centavos,
  gcashRef: z.string().trim().max(40).nullable().optional(),
});

const sale = checkout.extend({
  payments: z.array(payment).max(4),
  bookletInvoiceNo: z.string().trim().max(30).nullable().optional(),
});

/** A whole stay: one checkout line per Service, one payment for all. */
const stayBody = z.object({
  items: z.array(checkout).min(1).max(8),
  payments: z.array(payment).max(4),
  bookletInvoiceNo: z.string().trim().max(30).nullable().optional(),
});

type PriceInput = z.infer<typeof quoteBody>;

type VoucherBundle = {
  buyerName: string | null;
  buyerPhone: string | null;
  soldOn: string | null;
  qtyPaid: number | null;
  vouchers: { serial: string; redeemedAt: string | null; free: boolean }[];
  /** This Redemption is a Real FOC. */
  thisIsFree: boolean;
};

type Priced = {
  booking: typeof bookings.$inferSelect;
  quote: Quote;
  setAside: number;
  commission: { bp: number; amount: Centavos };
  isHoliday: boolean;
  voucher: typeof vouchers.$inferSelect | null;
  /** The Voucher's Bundle, so checkout can see who bought it, when, and how many are used. */
  voucherBundle: VoucherBundle | null;
  /** Every running Promo, with why it doesn't cover this Service (null if it does). */
  promoChoices: { id: string; name: string; percentBp: number; problem: string | null }[];
};

/**
 * Prices a finished Booking from the catalogue in force on its Business Day.
 * A correction passes the Booking as corrected and the Sale it is re-pricing, and, when it removes added
 * time, the prices of the Top-up steps that stay.
 */
async function price(
  c: Context<AuthedEnv>,
  input: PriceInput,
  correcting?: { booking: typeof bookings.$inferSelect; saleId: string; topUpPrices?: number[] },
): Promise<Priced | Response> {
  const db = c.var.db;
  const booking = correcting?.booking ?? (await db.select().from(bookings).where(eq(bookings.id, input.bookingId)).get());
  if (!booking) return fail(c, 404, 'not_found', 'Booking not found.');
  if (booking.status !== 'done' || !booking.therapistId || !booking.startedAt) {
    return fail(c, 409, 'not_done', 'Check out a service once it is done.');
  }
  const paid = await db
    .select({ id: sales.id })
    .from(sales)
    .where(and(eq(sales.bookingId, booking.id), eq(sales.status, 'paid')))
    .get();
  if (paid && paid.id !== correcting?.saleId) return fail(c, 409, 'already_paid', 'This guest has already been checked out.');
  if (input.complimentary && !can(c.var.user.role, 'sales.complimentary')) {
    return fail(c, 403, 'forbidden', 'Only the Super Admin can give a Complimentary Service.');
  }
  let voucher: typeof vouchers.$inferSelect | null = null;
  let voucherBundle: VoucherBundle | null = null;
  if (input.voucherSerial) {
    voucher =
      (await db
        .select()
        .from(vouchers)
        .where(sql`replace(${vouchers.serial}, '-', '') = ${compactSerial(input.voucherSerial)}`)
        .get()) ?? null;
    const problem = redemptionProblem(voucher, booking.serviceId);
    if (problem) return fail(c, 409, 'voucher_unusable', problem);
    voucherBundle = await bundleOf(c, voucher!);
  }
  const day = booking.businessDay;
  const [prices, setAsides, allPromos, therapist, holiday, rates, topUps] = await Promise.all([
    db.select().from(servicePrices).where(eq(servicePrices.serviceId, booking.serviceId)),
    db.select().from(serviceSetAsides).where(eq(serviceSetAsides.serviceId, booking.serviceId)),
    db
      .select({ promo: promos, serviceName: services.name })
      .from(promos)
      .innerJoin(services, eq(services.id, promos.serviceId))
      .where(eq(promos.active, true)),
    db.select().from(staff).where(eq(staff.id, booking.therapistId)).get(),
    db.select().from(holidays).where(eq(holidays.date, day)).get(),
    db.select().from(commissionRates),
    correcting?.topUpPrices
      ? correcting.topUpPrices.map((p) => ({ price: p }))
      : db.select({ price: bookingTopUps.price }).from(bookingTopUps).where(eq(bookingTopUps.bookingId, booking.id)).orderBy(asc(bookingTopUps.createdAt)),
  ]);
  // Each 30-minute step, in the order added: a Promo also covers the first full hour of them.
  const topUpSteps = topUps.map((t) => t.price as Centavos);
  const topUpsTotal = topUpSteps.reduce((s, x) => s + x, 0) as Centavos;
  const regular = effectiveOn(prices, day);
  if (!regular) return fail(c, 409, 'no_price', 'This service has no price for that day. Ask the Super Admin to set one.');
  const setAside = effectiveOn(setAsides, day)?.amount ?? 0;

  const rate = commissionRateOn(rates, therapist?.therapistClass ?? 'regular', day);
  if (!rate) return fail(c, 409, 'no_commission_rate', 'No Commission rate is set for this therapist. Ask the Super Admin.');
  const isHoliday = !!holiday?.raisesCommission;
  const started = toManila(new Date(booking.startedAt));
  const startedService = { serviceId: booking.serviceId, startDate: started.date, startTime: started.time };
  const promoChoices = allPromos.map(({ promo, serviceName }) => ({
    id: promo.id,
    name: promo.name,
    percentBp: promo.percentBp,
    problem: promoProblem({ ...promo, serviceName }, startedService),
  }));
  if (input.promoId) {
    const picked = promoChoices.find((p) => p.id === input.promoId);
    if (!picked) return fail(c, 409, 'promo_unusable', 'That Promo is not running.');
    if (picked.problem) return fail(c, 409, 'promo_unusable', `${picked.name}: ${picked.problem}.`);
  }

  return {
    booking,
    quote: quoteSale({
      serviceId: booking.serviceId,
      regularPrice: regular.regularPrice as Centavos,
      startDate: started.date,
      startTime: started.time,
      promos: allPromos.map((p) => p.promo),
      promoId: input.promoId,
      statutory: input.statutory,
      complimentary: input.complimentary,
      voucher: voucher && { serial: voucher.serial, isFree: voucherBundle!.thisIsFree },
      topUpsTotal,
      topUpSteps,
    }),
    setAside,
    commission: commissionFor((regular.regularPrice + topUpsTotal) as Centavos, rate, isHoliday, setAside),
    isHoliday,
    voucher,
    voucherBundle,
    promoChoices,
  };
}

/** The Bundle a Voucher was sold in (or its paper record), and whether redeeming it now is a Real FOC. */
async function bundleOf(c: Context<AuthedEnv>, voucher: typeof vouchers.$inferSelect): Promise<VoucherBundle> {
  const db = c.var.db;
  const sale = voucher.voucherSaleId ? await db.select().from(voucherSales).where(eq(voucherSales.id, voucher.voucherSaleId)).get() : undefined;
  const siblings = sale ? await db.select().from(vouchers).where(eq(vouchers.voucherSaleId, sale.id)).orderBy(asc(vouchers.serial)) : [voucher];
  const redeemedBefore = siblings.filter((v) => v.status === 'redeemed').length;
  return {
    buyerName: sale?.buyerName ?? voucher.importedBuyer,
    buyerPhone: sale?.buyerPhone ?? null,
    soldOn: sale?.businessDay ?? voucher.importedSoldOn,
    qtyPaid: sale?.qtyPaid ?? null,
    vouchers: bundleUse(
      sale?.qtyPaid ?? (voucher.isFree ? 0 : 1),
      siblings.map((v) => ({ serial: v.serial, redeemedAt: v.redeemedAt })),
    ),
    thisIsFree: redemptionIsFree({ imported: !sale, isFree: voucher.isFree, qtyPaid: sale?.qtyPaid ?? null, redeemedBefore }),
  };
}

export type CheckoutInput = z.infer<typeof checkout>;

/** Prices one checkout line the way the quote did. */
export const priceFor = (c: Context<AuthedEnv>, input: CheckoutInput) =>
  price(c, {
    bookingId: input.bookingId,
    statutory: input.statutory?.kind ?? null,
    promoId: input.promoId,
    complimentary: !!input.complimentaryReason,
    voucherSerial: input.voucherSerial,
  });

/** Everything one Sale writes: the Sale, its payments, the Voucher it redeems. */
export function saleStatements(c: Context<AuthedEnv>, input: CheckoutInput, priced: Priced, lines: readonly PaymentLine[], bookletInvoiceNo: string | null, now: string) {
  const db = c.var.db;
  const { booking, quote, commission } = priced;
  const id = crypto.randomUUID();
  const discountRef =
    quote.discount.type === 'promo'
      ? quote.discount.promoId
      : quote.discount.type === 'senior' || quote.discount.type === 'pwd'
        ? input.statutory!.idNumber
        : quote.discount.type === 'voucher'
          ? priced.voucher!.serial
          : null;
  const statements = [
    db.insert(sales).values({
      id,
      bookingId: booking.id,
      businessDay: booking.businessDay,
      serviceId: booking.serviceId,
      therapistId: booking.therapistId!,
      regularPrice: quote.regularPrice + quote.topUpsTotal,
      topUpsTotal: quote.topUpsTotal,
      setAside: priced.setAside,
      discountType: quote.discount.type,
      discountRef,
      discountBp: quote.discount.bp,
      discountAmount: quote.discount.amount,
      serviceAmount: quote.serviceAmount,
      amountDue: quote.amountDue,
      focKind: quote.focKind,
      commissionBp: commission.bp,
      commissionAmount: commission.amount,
      isHoliday: priced.isHoliday,
      bookletInvoiceNo,
      reason: input.complimentaryReason,
      createdAt: now,
      createdBy: c.var.user.id,
    }),
    ...lines.map((p) =>
      db.insert(payments).values({
        id: crypto.randomUUID(),
        saleId: id,
        businessDay: booking.businessDay,
        method: p.method,
        amount: p.amount,
        gcashRef: p.method === 'gcash' ? p.gcashRef!.trim() : null,
        createdAt: now,
      }),
    ),
    // Single use is also enforced by sales_one_per_voucher, should two desks race.
    ...(priced.voucher
      ? [
          db
            .update(vouchers)
            .set({ status: 'redeemed', redeemedSaleId: id, redeemedAt: now })
            .where(and(eq(vouchers.id, priced.voucher.id), eq(vouchers.status, 'unused'))),
        ]
      : []),
    ...(input.complimentaryReason
      ? [auditInsert(db, { actorUserId: c.var.user.id, action: 'sale.complimentary', entity: 'sale', entityId: id, reason: input.complimentaryReason })]
      : []),
  ];
  return { id, statements };
}

/**
 * After a past Sale is priced again: the difference comes off (or onto) its cash payment, else its first,
 * and on a closed day its expected cash and variance follow; what was counted stays.
 */
async function shiftPayment(c: Context<AuthedEnv>, sale: typeof sales.$inferSelect, diff: number) {
  const db = c.var.db;
  if (diff === 0) return [];
  const lines = await db.select().from(payments).where(eq(payments.saleId, sale.id)).orderBy(asc(payments.createdAt));
  const line = lines.find((p) => p.method === 'cash') ?? lines[0];
  if (!line || line.amount + diff < 0) return fail(c, 409, 'payment_mismatch', 'The payments on this sale can’t absorb the new price. Void it and check out again instead.');
  const dayRow = await db.select().from(businessDays).where(eq(businessDays.date, sale.businessDay)).get();
  const statements = [db.update(payments).set({ amount: line.amount + diff }).where(eq(payments.id, line.id))];
  if (dayRow?.closedAt && dayRow.expectedCash !== null) {
    const expectedCash = dayRow.expectedCash + (line.method === 'cash' ? diff : 0);
    const expectedGcash = (dayRow.expectedGcash ?? 0) + (line.method === 'gcash' ? diff : 0);
    statements.push(
      db
        .update(businessDays)
        .set({ expectedCash, expectedGcash, variance: dayRow.countedCash === null ? dayRow.variance : dayRow.countedCash - expectedCash })
        .where(eq(businessDays.date, dayRow.date)) as never,
    );
  }
  return statements;
}

/** A correction that changes Commission is refused once that Therapist's Payroll for the week is approved. */
async function payrollLocked(c: Context<AuthedEnv>, sale: Pick<typeof sales.$inferSelect, 'businessDay' | 'therapistId'>) {
  const week = payWeekOf(sale.businessDay, 'therapist').start;
  const fixed = await c.var.db
    .select({ id: payrolls.id })
    .from(payrolls)
    .where(and(eq(payrolls.staffId, sale.therapistId), eq(payrolls.weekStart, week), ne(payrolls.status, 'draft')))
    .get();
  return fixed ? fail(c, 409, 'payroll_locked', `The Payroll for the week of ${week} is already approved. Send it back to draft first.`) : null;
}

/** Turns a failed checkout write into the reason the desk sees. */
function checkoutConflict(c: Context<AuthedEnv>, err: unknown, withVoucher: boolean) {
  if (!isUniqueViolation(err)) throw err;
  return withVoucher && /discount_ref/.test(`${(err as Error).message} ${String((err as Error).cause ?? '')}`)
    ? fail(c, 409, 'voucher_unusable', 'This voucher has already been used.')
    : fail(c, 409, 'already_paid', 'This guest has already been checked out.');
}

const isUniqueViolation = (err: unknown) =>
  err instanceof Error && /UNIQUE constraint failed/i.test(`${err.message} ${String(err.cause ?? '')}`);

export const salesRoutes = new Hono<AuthedEnv>()
  .use(requireAuth, requireCapability('sales.manage'))

  /** The price breakdown checkout would record, without recording it. */
  .post('/quote', zValidator('json', quoteBody, invalidInput), async (c) => {
    const priced = await price(c, c.req.valid('json'));
    if (priced instanceof Response) return priced;
    return c.json({ ...priced.quote, promos: priced.promoChoices, voucherBundle: priced.voucherBundle });
  })

  .post('/', zValidator('json', sale, invalidInput), async (c) => {
    const input = c.req.valid('json');
    const priced = await priceFor(c, input);
    if (priced instanceof Response) return priced;
    const { booking, quote } = priced;
    const blocked = await openDayFor(c, booking.businessDay);
    if (blocked) return blocked;

    const lines = input.payments.map((p) => ({ ...p, amount: p.amount as Centavos }));
    const problem = paymentProblem(quote.amountDue, lines);
    if (problem) return fail(c, 400, 'payment_mismatch', problem);

    const { id, statements } = saleStatements(c, input, priced, lines, input.bookletInvoiceNo || null, nowIso());
    try {
      await c.var.db.batch(statements as [(typeof statements)[number], ...typeof statements]);
    } catch (err) {
      return checkoutConflict(c, err, !!priced.voucher);
    }
    return c.json({ id, amountDue: quote.amountDue }, 201);
  })

  /**
   * Checks out a Guest's whole stay (a Booking and its Added Services) with one
   * payment: each Service still gets its own Sale, Discount and Commission.
   */
  .post('/stay', zValidator('json', stayBody, invalidInput), async (c) => {
    const input = c.req.valid('json');
    const db = c.var.db;
    if (new Set(input.items.map((i) => i.bookingId)).size !== input.items.length) return fail(c, 400, 'duplicate_booking', 'A service is listed twice.');
    const priced: Priced[] = [];
    for (const item of input.items) {
      const p = await priceFor(c, item);
      if (p instanceof Response) return p;
      priced.push(p);
    }
    const first = priced[0]!.booking;
    const dayRows = await db.select().from(bookings).where(eq(bookings.businessDay, first.businessDay));
    const stay = stayOf(dayRows, first.id).filter((b) => b.status !== 'cancelled' && b.status !== 'no_show');
    const paidIds = new Set(
      (await db.select({ bookingId: sales.bookingId }).from(sales).where(and(eq(sales.businessDay, first.businessDay), eq(sales.status, 'paid')))).map((s) => s.bookingId),
    );
    const owing = stay.filter((b) => !paidIds.has(b.id));
    if (owing.some((b) => b.status !== 'done')) return fail(c, 409, 'stay_unfinished', 'A service in this stay is not done yet. Check out once it ends.');
    const wanted = new Set(owing.map((b) => b.id));
    if (input.items.length !== wanted.size || input.items.some((i) => !wanted.has(i.bookingId))) {
      return fail(c, 400, 'not_the_stay', 'Check out every service of this stay together.');
    }
    const blocked = await openDayFor(c, first.businessDay);
    if (blocked) return blocked;

    const lines = input.payments.map((p) => ({ ...p, amount: p.amount as Centavos }));
    const dues = priced.map((p) => p.quote.amountDue);
    const total = dues.reduce((s, d) => s + d, 0) as Centavos;
    const problem = paymentProblem(total, lines);
    if (problem) return fail(c, 400, 'payment_mismatch', problem);
    const split = splitPayments(dues, lines);

    const now = nowIso();
    const written = input.items.map((item, i) => saleStatements(c, item, priced[i]!, split[i]!, input.bookletInvoiceNo || null, now));
    const statements = written.flatMap((w) => w.statements);
    try {
      await db.batch(statements as [(typeof statements)[number], ...typeof statements]);
    } catch (err) {
      return checkoutConflict(c, err, priced.some((p) => p.voucher));
    }
    return c.json({ ids: written.map((w) => w.id), amountDue: total }, 201);
  })

  /**
   * Super Admin: one Business Day's finished Services with their Sales, and its Day Close,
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
   * Super Admin: moves a finished Service to the time it really started (same length), e.g. one entered late
   * without its real time, and re-prices its Sale by the checkout rules, so a missed Happy Hours applies.
   * Works on a closed day too: its expected cash and variance follow. Commission does not change.
   */
  .post(
    '/correct-start',
    requireCapability('day.reopen'),
    zValidator('json', z.object({ bookingId: z.string().min(1), startedAt: z.iso.datetime({ offset: true }).transform((s) => new Date(s).toISOString()), reason: z.string().trim().min(3, 'Give a short reason.').max(300) }), invalidInput),
    async (c) => {
      const db = c.var.db;
      const input = c.req.valid('json');
      const booking = await db.select().from(bookings).where(eq(bookings.id, input.bookingId)).get();
      if (!booking || booking.status !== 'done' || !booking.startedAt || !booking.doneAt) return fail(c, 409, 'not_done', 'Only a finished service can have its start time corrected.');
      if (businessDayOf(new Date(input.startedAt)) !== booking.businessDay) return fail(c, 400, 'other_day', 'The start time must be on the same Business Day.');
      const shift = new Date(input.startedAt).getTime() - new Date(booking.startedAt).getTime();
      const doneAt = new Date(new Date(booking.doneAt).getTime() + shift).toISOString();
      if (doneAt > nowIso()) return fail(c, 400, 'in_future', 'With that start, the service would end later than now.');
      const corrected = { ...booking, startedAt: input.startedAt, doneAt };

      const sale = await db.select().from(sales).where(and(eq(sales.bookingId, booking.id), eq(sales.status, 'paid'))).get();
      const statements = [
        db.update(bookings).set({ startedAt: input.startedAt, doneAt }).where(eq(bookings.id, booking.id)),
      ];
      const after: Record<string, unknown> = { startedAt: input.startedAt, doneAt };
      // Only a Sale with no Discount or a Promo depends on the start time; the others keep their price.
      if (sale && (sale.discountType === 'none' || sale.discountType === 'promo')) {
        const priced = await price(c, { bookingId: booking.id, statutory: null, promoId: undefined, complimentary: false, voucherSerial: null }, { booking: corrected, saleId: sale.id });
        if (priced instanceof Response) return priced;
        const q = priced.quote;
        const diff = q.amountDue - sale.amountDue;
        if (diff !== 0) {
          const shifted = await shiftPayment(c, sale, diff);
          if (shifted instanceof Response) return shifted;
          statements.push(
            db
              .update(sales)
              .set({
                discountType: q.discount.type,
                discountRef: q.discount.type === 'promo' ? q.discount.promoId : null,
                discountBp: q.discount.bp,
                discountAmount: q.discount.amount,
                serviceAmount: q.serviceAmount,
                amountDue: q.amountDue,
              })
              .where(eq(sales.id, sale.id)) as never,
            ...(shifted as never[]),
          );
          Object.assign(after, { discountType: q.discount.type, amountDue: q.amountDue, paymentChange: diff });
        }
      }
      statements.push(
        auditInsert(db, { actorUserId: c.var.user.id, action: 'booking.correct_start', entity: 'booking', entityId: booking.id, before: { startedAt: booking.startedAt, doneAt: booking.doneAt, amountDue: sale?.amountDue }, after, reason: input.reason }) as never,
      );
      await db.batch(statements as [(typeof statements)[number], ...typeof statements]);
      return c.json({ ok: true, ...after });
    },
  )

  /**
   * Super Admin: changes the Service of a finished, paid one entered wrongly. Same start, the new Service's
   * length; priced again by the checkout rules keeping its Discount (Senior/PWD, Complimentary; a Promo is
   * checked again), and its Commission follows the new Service. The difference moves the payment as a
   * start-time correction does. Not for a Voucher (it covers one Service) or a sale with Top-ups.
   */
  .post(
    '/correct-service',
    requireCapability('day.reopen'),
    zValidator('json', z.object({ bookingId: z.string().min(1), serviceId: z.string().min(1), reason: z.string().trim().min(3, 'Give a short reason.').max(300) }), invalidInput),
    async (c) => {
      const db = c.var.db;
      const input = c.req.valid('json');
      const booking = await db.select().from(bookings).where(eq(bookings.id, input.bookingId)).get();
      if (!booking || booking.status !== 'done' || !booking.startedAt || !booking.doneAt || !booking.therapistId) return fail(c, 409, 'not_done', 'Only a finished service can have its service corrected.');
      const [sale, service] = await Promise.all([
        db.select().from(sales).where(and(eq(sales.bookingId, booking.id), eq(sales.status, 'paid'))).get(),
        db.select().from(services).where(eq(services.id, input.serviceId)).get(),
      ]);
      if (!sale) return fail(c, 409, 'not_paid', 'This service has not been checked out. Change it at checkout instead.');
      if (!service || !service.active) return fail(c, 400, 'unknown_service', 'Pick a service.');
      if (service.id === booking.serviceId) return fail(c, 400, 'same_service', 'That is already its service.');
      if (sale.discountType === 'voucher') return fail(c, 409, 'voucher_sale', 'A Voucher covers one specific Service. Void this sale and check out again instead.');
      if (sale.topUpsTotal > 0) return fail(c, 409, 'has_top_ups', 'This sale has added time. Remove the added time first, then correct the service.');
      const locked = await payrollLocked(c, sale);
      if (locked) return locked;

      const doneAt = addMinutes(booking.startedAt, service.durationMin);
      if (doneAt > nowIso()) return fail(c, 400, 'in_future', 'With that service, it would end later than now.');
      const corrected = { ...booking, serviceId: service.id, durationMin: service.durationMin, doneAt };
      const statutory = sale.discountType === 'senior' || sale.discountType === 'pwd' ? sale.discountType : null;
      const priced = await price(
        c,
        { bookingId: booking.id, statutory, promoId: undefined, complimentary: sale.discountType === 'complimentary', voucherSerial: null },
        { booking: corrected, saleId: sale.id },
      );
      if (priced instanceof Response) return priced;
      const q = priced.quote;
      const diff = q.amountDue - sale.amountDue;
      const shifted = await shiftPayment(c, sale, diff);
      if (shifted instanceof Response) return shifted;
      const after = { serviceId: service.id, durationMin: service.durationMin, doneAt, regularPrice: q.regularPrice, discountType: q.discount.type, amountDue: q.amountDue, commissionAmount: priced.commission.amount, paymentChange: diff };
      const statements = [
        db.update(bookings).set({ serviceId: service.id, durationMin: service.durationMin, doneAt }).where(eq(bookings.id, booking.id)),
        db
          .update(sales)
          .set({
            serviceId: service.id,
            regularPrice: q.regularPrice + q.topUpsTotal,
            setAside: priced.setAside,
            discountType: q.discount.type,
            // Senior/PWD keep the ID number they were given; a Promo names itself.
            discountRef: q.discount.type === 'promo' ? q.discount.promoId : statutory ? sale.discountRef : null,
            discountBp: q.discount.bp,
            discountAmount: q.discount.amount,
            serviceAmount: q.serviceAmount,
            amountDue: q.amountDue,
            focKind: q.focKind,
            commissionBp: priced.commission.bp,
            commissionAmount: priced.commission.amount,
            isHoliday: priced.isHoliday,
          })
          .where(eq(sales.id, sale.id)) as never,
        ...(shifted as never[]),
        auditInsert(db, {
          actorUserId: c.var.user.id,
          action: 'sale.correct_service',
          entity: 'sale',
          entityId: sale.id,
          before: { serviceId: booking.serviceId, durationMin: booking.durationMin, doneAt: booking.doneAt, regularPrice: sale.regularPrice, amountDue: sale.amountDue, commissionAmount: sale.commissionAmount },
          after,
          reason: input.reason,
        }) as never,
      ];
      await db.batch(statements as [(typeof statements)[number], ...typeof statements]);
      return c.json({ ok: true, ...after });
    },
  )

  /**
   * Super Admin: takes added time off a finished, paid Service, e.g. 3 hours entered for 2. The latest steps go
   * first; the steps that stay are priced again (two halves still make a full hour), and the Sale is priced again
   * by the checkout rules keeping its Discount, so Commission follows. The difference moves the payment as a
   * start-time correction does, and its end comes back if it ran past the shorter length. Not for a Voucher sale.
   */
  .post(
    '/remove-added-time',
    requireCapability('day.reopen'),
    zValidator(
      'json',
      z.object({
        bookingId: z.string().min(1),
        minutes: z.number().int().positive().multipleOf(TOP_UP_STEP_MIN, 'Remove added time in 30-minute steps.'),
        reason: z.string().trim().min(3, 'Give a short reason.').max(300),
      }),
      invalidInput,
    ),
    async (c) => {
      const db = c.var.db;
      const input = c.req.valid('json');
      const booking = await db.select().from(bookings).where(eq(bookings.id, input.bookingId)).get();
      if (!booking || booking.status !== 'done' || !booking.startedAt || !booking.doneAt || !booking.therapistId) return fail(c, 409, 'not_done', 'Only a finished service can have added time removed.');
      const [sale, service, steps] = await Promise.all([
        db.select().from(sales).where(and(eq(sales.bookingId, booking.id), eq(sales.status, 'paid'))).get(),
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
      const removedMin = removed.reduce((s, t) => s + t.minutes, 0);
      const durationMin = booking.durationMin - removedMin;
      const shortEnd = addMinutes(booking.startedAt, durationMin);
      const doneAt = booking.doneAt > shortEnd ? shortEnd : booking.doneAt;
      const corrected = { ...booking, durationMin, doneAt };

      const statutory = sale.discountType === 'senior' || sale.discountType === 'pwd' ? sale.discountType : null;
      const priced = await price(
        c,
        { bookingId: booking.id, statutory, promoId: undefined, complimentary: sale.discountType === 'complimentary', voucherSerial: null },
        { booking: corrected, saleId: sale.id, topUpPrices: kept.map((s) => keptPrices.get(s.id)!) },
      );
      if (priced instanceof Response) return priced;
      const q = priced.quote;
      const diff = q.amountDue - sale.amountDue;
      const shifted = await shiftPayment(c, sale, diff);
      if (shifted instanceof Response) return shifted;
      const after = { durationMin, doneAt, minutesRemoved: removedMin, regularPrice: q.regularPrice + q.topUpsTotal, topUpsTotal: q.topUpsTotal, discountType: q.discount.type, amountDue: q.amountDue, commissionAmount: priced.commission.amount, paymentChange: diff };
      const statements = [
        db.delete(bookingTopUps).where(inArray(bookingTopUps.id, removed.map((s) => s.id))),
        ...kept.filter((s) => keptPrices.get(s.id) !== s.price).map((s) => db.update(bookingTopUps).set({ price: keptPrices.get(s.id)! }).where(eq(bookingTopUps.id, s.id))),
        db.update(bookings).set({ durationMin, doneAt }).where(eq(bookings.id, booking.id)),
        db
          .update(sales)
          .set({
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
            commissionBp: priced.commission.bp,
            commissionAmount: priced.commission.amount,
          })
          .where(eq(sales.id, sale.id)) as never,
        ...(shifted as never[]),
        auditInsert(db, {
          actorUserId: c.var.user.id,
          action: 'sale.remove_added_time',
          entity: 'sale',
          entityId: sale.id,
          before: { durationMin: booking.durationMin, doneAt: booking.doneAt, topUps: steps.map((s) => ({ minutes: s.minutes, price: s.price, part: s.part })), regularPrice: sale.regularPrice, amountDue: sale.amountDue, commissionAmount: sale.commissionAmount },
          after,
          reason: input.reason,
        }) as never,
      ];
      await db.batch(statements as [(typeof statements)[number], ...typeof statements]);
      return c.json({ ok: true, ...after });
    },
  )

  /**
   * Super Admin: takes a paid Added Service out entirely, e.g. one added by mistake (Remove service), with any
   * added time on it. Its Sale is voided (never deleted) and its Booking cancelled, so it counts in no sales,
   * Commission or Royalty, and a Voucher used on it can be used again. Works on a closed day: its expected Cash and
   * GCash and the variance follow, what was counted stays. Its times are kept, so the Rotation place it cost stays.
   */
  .post(
    '/remove-service',
    requireCapability('day.reopen'),
    zValidator('json', z.object({ bookingId: z.string().min(1), reason: z.string().trim().min(3, 'Give a short reason.').max(300) }), invalidInput),
    async (c) => {
      const db = c.var.db;
      const input = c.req.valid('json');
      const booking = await db.select().from(bookings).where(eq(bookings.id, input.bookingId)).get();
      if (!booking || booking.status !== 'done') return fail(c, 409, 'not_done', 'Only a finished service can be removed.');
      if (!booking.parentBookingId) return fail(c, 409, 'not_added_service', 'Only an Added Service can be removed. The guest’s first service stays.');
      const sale = await db.select().from(sales).where(and(eq(sales.bookingId, booking.id), eq(sales.status, 'paid'))).get();
      if (!sale) return fail(c, 409, 'not_paid', 'This service has not been checked out. The desk can cancel it before payment.');
      const locked = await payrollLocked(c, sale);
      if (locked) return locked;

      const [lines, dayRow] = await Promise.all([
        db.select().from(payments).where(eq(payments.saleId, sale.id)),
        db.select().from(businessDays).where(eq(businessDays.date, sale.businessDay)).get(),
      ]);
      const paidBy = (method: string) => lines.filter((p) => p.method === method).reduce((s, p) => s + p.amount, 0);
      const now = nowIso();
      const statements = [
        db.update(sales).set({ status: 'voided', voidReason: input.reason, voidedBy: c.var.user.id }).where(and(eq(sales.id, sale.id), eq(sales.status, 'paid'))),
        // The Super Admin removed it, so it needs no check on Needs Attention.
        db.update(bookings).set({ status: 'cancelled', cancelReason: input.reason, cancelCheckedAt: now }).where(eq(bookings.id, booking.id)),
        ...(sale.discountType === 'voucher'
          ? [db.update(vouchers).set({ status: 'unused', redeemedSaleId: null, redeemedAt: null }).where(eq(vouchers.redeemedSaleId, sale.id))]
          : []),
        auditInsert(db, {
          actorUserId: c.var.user.id,
          action: 'sale.remove_service',
          entity: 'sale',
          entityId: sale.id,
          before: { ...sale, payments: lines.map((p) => ({ method: p.method, amount: p.amount, gcashRef: p.gcashRef })) },
          after: { bookingId: booking.id, status: 'voided' },
          reason: input.reason,
        }),
      ];
      if (dayRow?.closedAt && dayRow.expectedCash !== null) {
        const expectedCash = dayRow.expectedCash - paidBy('cash');
        const expectedGcash = (dayRow.expectedGcash ?? 0) - paidBy('gcash');
        statements.push(
          db
            .update(businessDays)
            .set({ expectedCash, expectedGcash, variance: dayRow.countedCash === null ? dayRow.variance : dayRow.countedCash - expectedCash })
            .where(eq(businessDays.date, dayRow.date)) as never,
        );
      }
      await db.batch(statements as never);
      return c.json({ ok: true, amountRemoved: sale.amountDue });
    },
  )

  /**
   * Super Admin: an Added Service the desk forgot to record, added after the last Service of a paid stay (Add a
   * service after this). Same Room, by default the same Therapist, starting when that Service ended. Priced and
   * commissioned by the checkout rules at its start, and paid by the method given. Works on a closed day: its
   * expected Cash and GCash and the variance follow, what was counted stays. With `preview`, nothing is written.
   */
  .post(
    '/add-service',
    requireCapability('day.reopen'),
    zValidator(
      'json',
      z.object({
        afterBookingId: z.string().min(1),
        serviceId: z.string().min(1),
        therapistId: z.string().min(1).optional(),
        startedAt: z.iso
          .datetime({ offset: true })
          .transform((s) => new Date(s).toISOString())
          .optional(),
        statutory: checkout.shape.statutory,
        complimentaryReason: checkout.shape.complimentaryReason,
        method: z.enum(PAYMENT_METHODS).default('cash'),
        gcashRef: z.string().trim().max(40).nullish(),
        reason: z.string().trim().max(300).default(''),
        preview: z.boolean().default(false),
      }),
      invalidInput,
    ),
    async (c) => {
      const db = c.var.db;
      const input = c.req.valid('json');
      if (!input.preview && input.reason.length < 3) return fail(c, 400, 'invalid_input', 'Give a short reason.');
      const after = await db.select().from(bookings).where(eq(bookings.id, input.afterBookingId)).get();
      if (!after || after.status !== 'done' || !after.doneAt || !after.roomId || !after.therapistId) return fail(c, 409, 'not_done', 'A service can only be added after a finished one.');
      const [afterSale, next, service, room] = await Promise.all([
        db.select({ id: sales.id }).from(sales).where(and(eq(sales.bookingId, after.id), eq(sales.status, 'paid'))).get(),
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
      const locked = await payrollLocked(c, { businessDay: after.businessDay, therapistId });
      if (locked) return locked;

      const now = nowIso();
      const row: typeof bookings.$inferInsert & typeof bookings.$inferSelect = {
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

      const dayRow = await db.select().from(businessDays).where(eq(businessDays.date, after.businessDay)).get();
      const closed = dayRow?.closedAt && dayRow.expectedCash !== null ? dayRow : null;
      const expectedCash = closed ? closed.expectedCash! + (input.method === 'cash' ? q.amountDue : 0) : null;
      const expectedGcash = closed ? (closed.expectedGcash ?? 0) + (input.method === 'gcash' ? q.amountDue : 0) : null;
      const dayAfter = closed ? { expectedCash, expectedGcash, variance: closed.countedCash === null ? closed.variance : closed.countedCash - expectedCash! } : null;
      const summary = { startedAt, doneAt, therapistName: therapist.displayName, regularPrice: q.regularPrice, discount: q.discount, amountDue: q.amountDue, commissionAmount: priced.commission.amount, day: dayAfter };
      if (input.preview) return c.json(summary);

      const lines = q.amountDue > 0 ? [{ method: input.method, amount: q.amountDue as Centavos, gcashRef }] : [];
      const written = saleStatements(c, item, priced, lines, null, now);
      const statements = [
        db.insert(bookings).values(row),
        ...written.statements,
        ...(closed && dayAfter ? [db.update(businessDays).set(dayAfter).where(eq(businessDays.date, closed.date))] : []),
        auditInsert(db, {
          actorUserId: c.var.user.id,
          action: 'sale.add_service',
          entity: 'sale',
          entityId: written.id,
          before: { afterBookingId: after.id, day: closed ? { expectedCash: closed.expectedCash, expectedGcash: closed.expectedGcash, variance: closed.variance } : null },
          after: { bookingId: row.id, serviceId: service.id, therapistId, ...summary, method: input.method },
          reason: input.reason,
        }),
      ];
      await db.batch(statements as never);
      return c.json({ ok: true, bookingId: row.id, saleId: written.id, ...summary }, 201);
    },
  )

  /**
   * Super Admin: records the Room a finished Service was really done in, e.g. to trace a lost item.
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
   * Super Admin: a payment line entered as the wrong Payment Method (Cash for GCash, or back), on a Service sale
   * or a Voucher sale. The amount stays; GCash needs its reference. Works on a closed day: its expected Cash and
   * GCash and its variance follow, what was counted stays. Commission and Royalty don't change, so an approved
   * Payroll doesn't block it.
   */
  .post(
    '/correct-payment',
    requireCapability('day.reopen'),
    zValidator(
      'json',
      z.object({
        kind: z.enum(['sale', 'voucher_sale']),
        paymentId: z.string().min(1),
        method: z.enum(PAYMENT_METHODS),
        gcashRef: z.string().trim().max(40).nullish(),
        reason: z.string().trim().min(3, 'Give a short reason.').max(300),
      }),
      invalidInput,
    ),
    async (c) => {
      const db = c.var.db;
      const input = c.req.valid('json');
      const gcashRef = input.method === 'gcash' ? input.gcashRef?.trim() || null : null;
      if (input.method === 'gcash' && !gcashRef) return fail(c, 400, 'gcash_ref_required', 'Enter the GCash reference number.');
      const line =
        input.kind === 'sale'
          ? await db
              .select({ id: payments.id, businessDay: payments.businessDay, method: payments.method, amount: payments.amount, gcashRef: payments.gcashRef, status: sales.status })
              .from(payments)
              .innerJoin(sales, eq(sales.id, payments.saleId))
              .where(eq(payments.id, input.paymentId))
              .get()
          : await db
              .select({ id: voucherPayments.id, businessDay: voucherPayments.businessDay, method: voucherPayments.method, amount: voucherPayments.amount, gcashRef: voucherPayments.gcashRef, status: voucherSales.status })
              .from(voucherPayments)
              .innerJoin(voucherSales, eq(voucherSales.id, voucherPayments.voucherSaleId))
              .where(eq(voucherPayments.id, input.paymentId))
              .get();
      if (!line || line.status !== 'paid') return fail(c, 404, 'not_found', 'Payment not found.');
      if (line.method === input.method && line.gcashRef === gcashRef) return fail(c, 400, 'unchanged', 'That is already how it was paid.');
      const table = input.kind === 'sale' ? payments : voucherPayments;
      const statements = [
        db.update(table).set({ method: input.method, gcashRef }).where(eq(table.id, line.id)),
        auditInsert(db, {
          actorUserId: c.var.user.id,
          action: input.kind === 'sale' ? 'payment.correct_method' : 'voucher_payment.correct_method',
          entity: input.kind === 'sale' ? 'payment' : 'voucher_payment',
          entityId: line.id,
          before: { method: line.method, gcashRef: line.gcashRef },
          after: { method: input.method, gcashRef },
          reason: input.reason,
        }),
      ];
      // Only a change of method moves money between the Cash and GCash counts; a new reference alone doesn't.
      const dayRow = await db.select().from(businessDays).where(eq(businessDays.date, line.businessDay)).get();
      if (line.method !== input.method && dayRow?.closedAt && dayRow.expectedCash !== null) {
        const toCash = input.method === 'cash' ? line.amount : -line.amount;
        const expectedCash = dayRow.expectedCash + toCash;
        const expectedGcash = (dayRow.expectedGcash ?? 0) - toCash;
        statements.push(
          db
            .update(businessDays)
            .set({ expectedCash, expectedGcash, variance: dayRow.countedCash === null ? dayRow.variance : dayRow.countedCash - expectedCash })
            .where(eq(businessDays.date, dayRow.date)) as never,
        );
      }
      await db.batch(statements as never);
      return c.json({ ok: true });
    },
  )

  /** A mistaken checkout is voided (never deleted) and can be redone while the day is open. */
  .post('/:id/void', zValidator('json', z.object({ reason: z.string().trim().min(3, 'Give a short reason.').max(300) }), invalidInput), async (c) => {
    const db = c.var.db;
    const row = await db.select().from(sales).where(eq(sales.id, c.req.param('id'))).get();
    if (!row || row.status !== 'paid') return fail(c, 404, 'not_found', 'Sale not found.');
    const blocked = await requireOpenDay(c, row.businessDay);
    if (blocked) return blocked;
    const { reason } = c.req.valid('json');
    await db.batch([
      db.update(sales).set({ status: 'voided', voidReason: reason, voidedBy: c.var.user.id }).where(and(eq(sales.id, row.id), eq(sales.status, 'paid'))),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'sale.void', entity: 'sale', entityId: row.id, before: row, reason }),
      // The Voucher can be used again once its checkout is voided.
      ...(row.discountType === 'voucher'
        ? [db.update(vouchers).set({ status: 'unused', redeemedSaleId: null, redeemedAt: null }).where(eq(vouchers.redeemedSaleId, row.id))]
        : []),
    ]);
    return c.json({ ok: true });
  })

  .get('/', zValidator('query', z.object({ day: isoDate }), invalidInput), async (c) => {
    const db = c.var.db;
    const { day } = c.req.valid('query');
    const [rows, pays] = await Promise.all([
      db.select().from(sales).where(eq(sales.businessDay, day)).orderBy(asc(sales.createdAt)),
      db.select().from(payments).where(eq(payments.businessDay, day)),
    ]);
    return c.json({
      sales: rows.map((s) => ({
        ...s,
        payments: pays.filter((p) => p.saleId === s.id),
      })),
    });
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
          OR (${auditLog.action} = 'payroll.release_not_from_shop' AND json_extract(${auditLog.beforeJson}, '$.release.businessDay') = ${day})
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
