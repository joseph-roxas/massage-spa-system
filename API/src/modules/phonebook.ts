import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { and, asc, desc, eq, ne, sql } from 'drizzle-orm';
import { businessDayOf } from '@spa/domain';
import { agencies, purchaseOrders, staff, stockIns, vendors } from '@spa/db';
import type { AuthedEnv } from '../env';
import { auditInsert } from '../lib/audit';
import { fail, invalidInput } from '../lib/http';
import { nowIso } from '../lib/time';
import { requireAuth, requireCapability } from '../auth/middleware';

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => s || null)
    .nullable()
    .optional();

const details = {
  name: z.string().trim().min(2, 'Enter a name.').max(120),
  contactPerson: optText(120),
  address: optText(300),
  availability: optText(120),
  notes: optText(500),
};
/** Only how to reach them: no name, no pay, nothing else from the Staff record. Same limits as Settings → Staff. */
const staffContactFields = z
  .object({ address: optText(300), contactNumber: optText(60), emergencyName: optText(120), emergencyRelationship: optText(40), emergencyNumber: optText(60) })
  .strict();
const vendorFields = z.object({ ...details, contact: optText(200), sellsItems: z.boolean().optional() });
const agencyFields = z.object({ ...details, purpose: optText(200), phones: optText(200), emergency: z.boolean().optional() });

// Mounted at the API root, so the guard is scoped to these paths. Deleting and hiding are the Super Admin's.
const ownerOnly = requireCapability('settings.manage');

/**
 * The Phonebook: everyone the shop may need to call. Guests come from /guests (the same Guest Records),
 * Vendors are the ones Inventory buys from plus services, and Staff is a read-only list of active people.
 */
export const phonebookRoutes = new Hono<AuthedEnv>()
  .use('/phonebook/*', requireAuth, requireCapability('phonebook.use'))

  /** Active Staff: how to reach them and whom to call in an emergency, nothing else from their record. */
  .get('/phonebook/staff', async (c) => {
    const rows = await c.var.db
      .select({
        id: staff.id,
        lastName: staff.lastName,
        firstName: staff.firstName,
        address: staff.address,
        contactNumber: staff.contactNumber,
        emergencyName: staff.emergencyName,
        emergencyRelationship: staff.emergencyRelationship,
        emergencyNumber: staff.emergencyNumber,
      })
      .from(staff)
      .where(eq(staff.active, true))
      .orderBy(asc(staff.lastName), asc(staff.firstName));
    return c.json({ staff: rows });
  })
  /**
   * Correct how to reach an active staff member: the Receptionist and the Super Admin, never the shared Reliever Login.
   * Their name is changed only in Settings → Staff. It is the Staff record itself, audited like any staff edit.
   */
  .patch('/phonebook/staff/:id', requireCapability('phonebook.staff_contacts'), zValidator('json', staffContactFields, invalidInput), async (c) => {
    const db = c.var.db;
    const before = await db
      .select({
        id: staff.id,
        active: staff.active,
        address: staff.address,
        contactNumber: staff.contactNumber,
        emergencyName: staff.emergencyName,
        emergencyRelationship: staff.emergencyRelationship,
        emergencyNumber: staff.emergencyNumber,
      })
      .from(staff)
      .where(eq(staff.id, c.req.param('id')))
      .get();
    if (!before?.active) return fail(c, 404, 'not_found', 'Staff member not found.');
    const changes = c.req.valid('json');
    if (!Object.keys(changes).length) return c.json({ ok: true });
    const { id, active: _active, ...was } = before;
    await db.batch([
      db.update(staff).set(changes).where(eq(staff.id, id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'staff.contacts_update', entity: 'staff', entityId: id, before: was, after: changes }),
    ]);
    return c.json({ ok: true });
  })

  // ---- Vendors & services ----

  .get('/phonebook/vendors', async (c) => {
    const rows = await c.var.db
      .select()
      .from(vendors)
      .where(c.var.user.role === 'super_admin' ? undefined : eq(vendors.active, true))
      .orderBy(asc(sql`lower(${vendors.name})`));
    return c.json({ vendors: rows.map(({ createdAt: _a, createdBy: _b, ...v }) => v) });
  })
  .post('/phonebook/vendors', zValidator('json', vendorFields, invalidInput), async (c) => {
    const db = c.var.db;
    const input = c.req.valid('json');
    const dup = await db.select({ active: vendors.active }).from(vendors).where(sql`lower(${vendors.name}) = lower(${input.name})`).get();
    if (dup) return fail(c, 409, 'duplicate', dup.active ? 'That vendor is already in the Phonebook.' : 'That vendor is already in the Phonebook but hidden. The owner can show it again.');
    const id = crypto.randomUUID();
    const row = { ...input, id, sellsItems: input.sellsItems ?? false };
    await db.batch([
      db.insert(vendors).values({ ...row, createdAt: nowIso(), createdBy: c.var.user.id }),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'vendor.create', entity: 'vendor', entityId: id, after: row }),
    ]);
    return c.json({ id }, 201);
  })
  .patch('/phonebook/vendors/:id', zValidator('json', vendorFields.partial(), invalidInput), async (c) => {
    const db = c.var.db;
    const before = await db.select().from(vendors).where(eq(vendors.id, c.req.param('id'))).get();
    if (!before) return fail(c, 404, 'not_found', 'Vendor not found.');
    const changes = c.req.valid('json');
    if (!Object.keys(changes).length) return c.json({ ok: true });
    if (changes.name) {
      const dup = await db.select({ id: vendors.id }).from(vendors).where(and(sql`lower(${vendors.name}) = lower(${changes.name})`, ne(vendors.id, before.id))).get();
      if (dup) return fail(c, 409, 'duplicate', 'Another vendor has that name.');
    }
    await db.batch([
      db.update(vendors).set(changes).where(eq(vendors.id, before.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'vendor.update', entity: 'vendor', entityId: before.id, before, after: changes }),
    ]);
    return c.json({ ok: true });
  })
  /** Hide one that can't be deleted, or show it again. */
  .post('/phonebook/vendors/:id/hidden', ownerOnly, zValidator('json', z.object({ hidden: z.boolean() }), invalidInput), async (c) => {
    const db = c.var.db;
    const before = await db.select().from(vendors).where(eq(vendors.id, c.req.param('id'))).get();
    if (!before) return fail(c, 404, 'not_found', 'Vendor not found.');
    const active = !c.req.valid('json').hidden;
    await db.batch([
      db.update(vendors).set({ active }).where(eq(vendors.id, before.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'vendor.update', entity: 'vendor', entityId: before.id, before: { active: before.active }, after: { active } }),
    ]);
    return c.json({ ok: true });
  })
  .delete('/phonebook/vendors/:id', ownerOnly, async (c) => {
    const db = c.var.db;
    const before = await db.select().from(vendors).where(eq(vendors.id, c.req.param('id'))).get();
    if (!before) return fail(c, 404, 'not_found', 'Vendor not found.');
    const [ordered, bought] = await Promise.all([
      db.select({ id: purchaseOrders.id }).from(purchaseOrders).where(eq(purchaseOrders.vendorId, before.id)).limit(1).get(),
      db.select({ id: stockIns.id }).from(stockIns).where(eq(stockIns.vendorId, before.id)).limit(1).get(),
    ]);
    if (ordered || bought) return fail(c, 409, 'in_use', `${before.name} has purchases on record, so it can’t be deleted. Hide it instead.`);
    await db.batch([
      db.delete(vendors).where(eq(vendors.id, before.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'vendor.delete', entity: 'vendor', entityId: before.id, before }),
    ]);
    return c.json({ ok: true });
  })

  // ---- Government agencies and utilities ----

  .get('/phonebook/agencies', async (c) => {
    const rows = await c.var.db.select().from(agencies).orderBy(desc(agencies.emergency), asc(sql`lower(${agencies.name})`));
    return c.json({ agencies: rows.map(({ createdAt: _a, createdBy: _b, checkedBy: _c, ...a }) => a) });
  })
  .post('/phonebook/agencies', zValidator('json', agencyFields, invalidInput), async (c) => {
    const db = c.var.db;
    const row = { ...c.req.valid('json'), id: crypto.randomUUID() };
    await db.batch([
      db.insert(agencies).values({ ...row, createdAt: nowIso(), createdBy: c.var.user.id }),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'agency.create', entity: 'agency', entityId: row.id, after: row }),
    ]);
    return c.json({ id: row.id }, 201);
  })
  .patch('/phonebook/agencies/:id', zValidator('json', agencyFields.partial(), invalidInput), async (c) => {
    const db = c.var.db;
    const before = await db.select().from(agencies).where(eq(agencies.id, c.req.param('id'))).get();
    if (!before) return fail(c, 404, 'not_found', 'Agency not found.');
    const input = c.req.valid('json');
    if (!Object.keys(input).length) return c.json({ ok: true });
    // New numbers have not been called yet.
    const changes = input.phones !== undefined && input.phones !== before.phones ? { ...input, checkedOn: null, checkedBy: null } : input;
    await db.batch([
      db.update(agencies).set(changes).where(eq(agencies.id, before.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'agency.update', entity: 'agency', entityId: before.id, before, after: changes }),
    ]);
    return c.json({ ok: true });
  })
  /** Someone called today and the numbers work; or undo a tick made by mistake. */
  .post('/phonebook/agencies/:id/checked', zValidator('json', z.object({ checked: z.boolean() }), invalidInput), async (c) => {
    const db = c.var.db;
    const before = await db.select().from(agencies).where(eq(agencies.id, c.req.param('id'))).get();
    if (!before) return fail(c, 404, 'not_found', 'Agency not found.');
    const { checked } = c.req.valid('json');
    if (checked && !before.phones) return fail(c, 400, 'no_number', 'Add a number first.');
    const after = checked ? { checkedOn: businessDayOf(new Date()), checkedBy: c.var.user.id } : { checkedOn: null, checkedBy: null };
    await db.batch([
      db.update(agencies).set(after).where(eq(agencies.id, before.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'agency.check', entity: 'agency', entityId: before.id, before: { checkedOn: before.checkedOn }, after }),
    ]);
    return c.json({ ok: true });
  })
  .delete('/phonebook/agencies/:id', ownerOnly, async (c) => {
    const db = c.var.db;
    const before = await db.select().from(agencies).where(eq(agencies.id, c.req.param('id'))).get();
    if (!before) return fail(c, 404, 'not_found', 'Agency not found.');
    await db.batch([
      db.delete(agencies).where(eq(agencies.id, before.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'agency.delete', entity: 'agency', entityId: before.id, before }),
    ]);
    return c.json({ ok: true });
  });
