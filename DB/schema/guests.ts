import { index, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { users } from './users';

export const STATUTORY_TYPES = ['senior', 'pwd'] as const;

/** What the shop keeps about a Guest across Visits. Visits come from their checked-out Bookings. */
export const guests = sqliteTable(
  'guests',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    phone: text('phone'),
    address: text('address'),
    /** The saved Senior Citizen or PWD ID, filled in at checkout. */
    statutoryType: text('statutory_type', { enum: STATUTORY_TYPES }),
    statutoryIdNo: text('statutory_id_no'),
    /** An Unpaid Cancellation of a Home Service: warned about at every booking until the Super Admin clears it. */
    unpaidFlagAt: text('unpaid_flag_at'),
    unpaidFlagNote: text('unpaid_flag_note'),
    /** Set when the Super Admin merged this duplicate into another record. */
    mergedInto: text('merged_into'),
    createdAt: text('created_at').notNull(),
    createdBy: text('created_by').references(() => users.id),
  },
  (t) => [index('guests_name_idx').on(t.name), index('guests_phone_idx').on(t.phone)],
);

/** Two Guest Records the Super Admin said are different people, so they are not listed as possible duplicates again. `guestA` sorts first. */
export const guestsNotSame = sqliteTable(
  'guests_not_same',
  {
    guestA: text('guest_a')
      .notNull()
      .references(() => guests.id),
    guestB: text('guest_b')
      .notNull()
      .references(() => guests.id),
    createdAt: text('created_at').notNull(),
    createdBy: text('created_by').references(() => users.id),
  },
  (t) => [primaryKey({ columns: [t.guestA, t.guestB] }), index('guests_not_same_b_idx').on(t.guestB)],
);
