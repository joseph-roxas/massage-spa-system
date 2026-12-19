import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { and, asc, eq, gt, isNotNull, sql } from 'drizzle-orm';
import { businessDayOf } from '@spa/domain';
import { businessDays, cashOuts, onCallDifferences, staff } from '@spa/db';
import type { AuthedEnv } from '../env';
import { auditInsert } from '../lib/audit';
import { openDayFor } from '../lib/business-days';
import { fail, invalidInput } from '../lib/http';
import { salesCashNow } from '../lib/sales-cash';
import { nowIso } from '../lib/time';
import { isoDate, personName } from '../lib/validation';
import { requireAuth, requireCapability } from '../auth/middleware';
import { hashPassword } from '../auth/password';

const newOnCall = z.object({
  firstName: personName,
  lastName: personName,
  displayName: z.string().trim().max(40).optional(),
  pin: z.string().regex(/^\d{4}$/, 'The PIN must be exactly 4 digits.'),
});

/**
 * The Receptionist adds an On-call Therapist straight from the desk, so they can
 * clock in and join the Rotation at once. Always a Regular Therapist: only the
 * Super Admin can make someone an LMT, which raises their Commission.
 */
export const onCallRoutes = new Hono<AuthedEnv>().post('/on-call-therapists', requireAuth, requireCapability('staff.add_on_call'), zValidator('json', newOnCall, invalidInput), async (c) => {
  const db = c.var.db;
  const { pin, ...input } = c.req.valid('json');
  const displayName = input.displayName || input.firstName;
  const taken = await db
    .select({ id: staff.id })
    .from(staff)
    .where(and(eq(staff.active, true), sql`lower(${staff.displayName}) = lower(${displayName})`))
    .get();
  if (taken) return fail(c, 409, 'name_taken', `${displayName} is already on the Clock-in Screen. Use a different Shown as name, or have them clock in with their PIN.`);

  const id = crypto.randomUUID();
  const record = { firstName: input.firstName, lastName: input.lastName, displayName, kind: 'therapist' as const, therapistClass: 'regular' as const, isOnCall: true, govSss: 0, govPhic: 0, govPagibig: 0, active: true };
  await db.batch([
    db.insert(staff).values({ id, ...record, pinHash: await hashPassword(pin), createdAt: nowIso() }),
    auditInsert(db, { actorUserId: c.var.user.id, action: 'staff.create_on_call', entity: 'staff', entityId: id, after: record }),
  ]);
  return c.json({ id, displayName }, 201);
})

  /** On-call Differences still owed: a correction raised a past day's Commission after its Day Close had paid it. */
  .get('/on-call-pay', requireAuth, requireCapability('cashouts.record'), async (c) => {
    const owed = await c.var.db
      .select({ staffId: onCallDifferences.staffId, displayName: staff.displayName, day: onCallDifferences.businessDay, amount: onCallDifferences.amount })
      .from(onCallDifferences)
      .innerJoin(staff, eq(staff.id, onCallDifferences.staffId))
      // A day reopened since pays it at its own Day Close.
      .innerJoin(businessDays, and(eq(businessDays.date, onCallDifferences.businessDay), isNotNull(businessDays.closedAt)))
      .where(gt(onCallDifferences.amount, 0))
      .orderBy(asc(onCallDifferences.businessDay), asc(staff.displayName));
    return c.json({ owed });
  })

  /** Pays one On-call Difference from today's Sales Cash, recorded as pay for the earlier day. */
  .post('/on-call-pay', requireAuth, requireCapability('cashouts.record'), zValidator('json', z.object({ staffId: z.string().min(1), day: isoDate, amount: z.number().int().min(1) }), invalidInput), async (c) => {
    const db = c.var.db;
    const { staffId, day: forDay, amount } = c.req.valid('json');
    const row = await db
      .select({ amount: onCallDifferences.amount, displayName: staff.displayName, closedAt: businessDays.closedAt })
      .from(onCallDifferences)
      .innerJoin(staff, eq(staff.id, onCallDifferences.staffId))
      .innerJoin(businessDays, eq(businessDays.date, onCallDifferences.businessDay))
      .where(and(eq(onCallDifferences.staffId, staffId), eq(onCallDifferences.businessDay, forDay)))
      .get();
    if (!row || row.amount <= 0) return fail(c, 409, 'nothing_owed', 'Nothing is owed for that day any more.');
    if (!row.closedAt) return fail(c, 409, 'day_open', 'That day was reopened. Its Day Close pays this.');
    if (row.amount !== amount) return fail(c, 409, 'amount_changed', 'The amount has changed. Check it, then press Paid again.');
    const day = businessDayOf(new Date());
    const blocked = await openDayFor(c, day);
    if (blocked) return blocked;
    const { amount: inShop } = await salesCashNow(db);
    if (amount > inShop) return fail(c, 409, 'more_than_in_shop', `Only ${(inShop / 100).toFixed(2)} of sales cash should be in the shop.`);
    const id = crypto.randomUUID();
    const now = nowIso();
    const which = new Date(`${forDay}T00:00:00+08:00`).toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric' });
    await db.batch([
      db.insert(cashOuts).values({ id, businessDay: day, category: 'on_call_commission', source: 'sales', amount, purpose: `On-call pay: ${row.displayName}, for ${which}`, staffId, forDay, createdAt: now, createdBy: c.var.user.id }),
      db
        .update(onCallDifferences)
        .set({ amount: sql`${onCallDifferences.amount} - ${amount}`, updatedAt: now })
        .where(and(eq(onCallDifferences.staffId, staffId), eq(onCallDifferences.businessDay, forDay))),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'on_call.pay_difference', entity: 'staff', entityId: staffId, after: { amount, forDay, cashOutId: id } }),
    ]);
    return c.json({ id, amount }, 201);
  });
