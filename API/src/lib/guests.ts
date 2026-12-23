import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { businessDayOf, DEFAULT_REGULAR_RULE, guestMatch, phoneKey, properName, visitStats, type RegularRule, type VisitStats } from '@spa/domain';
import { bookings, guests, payRules, sales } from '@spa/db';
import { auditInsert } from './audit';
import { nowIso } from './time';

type Db = DrizzleD1Database;
export type GuestRow = typeof guests.$inferSelect;

/** The Regular rule in Settings, or the default. */
export async function regularRule(db: Db): Promise<RegularRule> {
  const row = await db.select().from(payRules).where(eq(payRules.key, 'regular_guest_rule')).get();
  return row ? (JSON.parse(row.valueJson) as RegularRule) : DEFAULT_REGULAR_RULE;
}

/**
 * Visit stats per Guest: a Visit is a Business Day with a checked-out (paid) Booking.
 * Without `ids`, every Guest; D1 takes at most 100 bound values, so ids go in chunks.
 */
export async function visitStatsFor(db: Db, ids?: readonly string[]): Promise<Map<string, VisitStats>> {
  const rule = await regularRule(db);
  const query = (filter?: readonly string[]) =>
    db
      .selectDistinct({ guestId: bookings.guestId, day: bookings.businessDay })
      .from(bookings)
      .innerJoin(sales, and(eq(sales.bookingId, bookings.id), eq(sales.status, 'paid')))
      .where(filter ? inArray(bookings.guestId, [...filter]) : undefined);
  const rows = ids
    ? (await Promise.all(Array.from({ length: Math.ceil(ids.length / 90) }, (_, i) => query(ids.slice(i * 90, i * 90 + 90))))).flat()
    : await query();
  const days = new Map<string, string[]>();
  for (const r of rows) if (r.guestId) days.set(r.guestId, [...(days.get(r.guestId) ?? []), r.day]);
  const today = businessDayOf(new Date());
  const out = new Map<string, VisitStats>();
  for (const id of ids ?? [...days.keys()]) out.set(id, visitStats(days.get(id) ?? [], today, rule));
  return out;
}

/** How a Booking, Home Service or Voucher sale says who the Guest is. */
export const guestPick = {
  /** A picked Guest Record; its name and phone are copied. */
  guestId: z.string().min(1).nullable().optional(),
  /** Save the typed name (and phone) as a new Guest Record. */
  saveGuest: z.boolean().optional(),
  /** The desk asked: not the same person as the saved Guest with this name or phone. */
  differentGuest: z.boolean().optional(),
  /** Keep the typed phone on the picked Guest Record. */
  savePhone: z.boolean().optional(),
};

export type GuestChoice = { guestId?: string | null; saveGuest?: boolean; differentGuest?: boolean; savePhone?: boolean; name: string | null; phone: string | null };

/** Saved Guests with this name or phone, who may be the same person. */
export async function sameGuests(db: Db, typed: { name: string | null; phone: string | null }): Promise<GuestRow[]> {
  const saved = await db.select().from(guests).where(isNull(guests.mergedInto));
  return saved.filter((g) => guestMatch(g, typed));
}

/** Why a new Guest Record is not saved yet, or null: someone saved has this name or phone, and nobody said they are different people. */
export async function sameGuestProblem(db: Db, typed: { name: string | null; phone: string | null }): Promise<string | null> {
  const [g, ...more] = await sameGuests(db, typed);
  if (!g) return null;
  return `There ${more.length ? `are already ${more.length + 1} Guest Records` : 'is already a Guest Record'} with this name or phone: ${g.name}${g.phone ? ` (${g.phone})` : ''}${more.length ? ' and others' : ''}. Pick the saved guest, or say this is a different one.`;
}

/**
 * Who a Booking or Voucher sale is for. A picked Guest Record wins and its name
 * and phone are copied; `saveGuest` makes a new record from the typed name, once
 * the desk has said it is not a saved Guest with the same name or phone.
 * Returns what to write in the same batch, before anything points at the record.
 */
export async function resolveGuest(db: Db, typed: GuestChoice, actor: string) {
  // Names are kept with each word capitalized, whatever was typed.
  const choice = { ...typed, name: typed.name?.trim() ? properName(typed.name) : typed.name };
  if (choice.guestId) {
    const g = await db
      .select()
      .from(guests)
      .where(and(eq(guests.id, choice.guestId), isNull(guests.mergedInto)))
      .get();
    if (!g) return { ok: false, status: 400, code: 'unknown_guest', problem: 'That Guest Record is not found.' } as const;
    const newPhone = choice.savePhone && phoneKey(choice.phone) && choice.phone !== g.phone ? choice.phone : null;
    const writes = newPhone
      ? [
          db.update(guests).set({ phone: newPhone }).where(eq(guests.id, g.id)),
          auditInsert(db, { actorUserId: actor, action: 'guest.update', entity: 'guest', entityId: g.id, before: { phone: g.phone }, after: { phone: newPhone } }),
        ]
      : [];
    return { ok: true, guestId: g.id, name: g.name, phone: choice.phone || g.phone, writes } as const;
  }
  if (choice.saveGuest && choice.name) {
    const problem = choice.differentGuest ? null : await sameGuestProblem(db, choice);
    if (problem) return { ok: false, status: 409, code: 'same_guest', problem } as const;
    const id = crypto.randomUUID();
    return {
      ok: true,
      guestId: id,
      name: choice.name,
      phone: choice.phone,
      writes: [db.insert(guests).values({ id, name: choice.name, phone: choice.phone, createdAt: nowIso(), createdBy: actor })],
    } as const;
  }
  return { ok: true, guestId: null, name: choice.name, phone: choice.phone, writes: [] } as const;
}
