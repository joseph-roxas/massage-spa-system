import { sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { rooms, services } from './catalogue';
import { guests } from './guests';
import { staff } from './staff';
import { users } from './users';

export const BOOKING_KINDS = ['walk_in', 'scheduled'] as const;
/**
 * scheduled → (guest arrives) waiting → in_service → done
 * A walk-in starts as waiting. scheduled/waiting can be cancelled; scheduled can be a no-show.
 */
export const BOOKING_STATUSES = ['scheduled', 'waiting', 'in_service', 'done', 'cancelled', 'no_show'] as const;
export const FLEX_MODES = ['floor', 'recliner'] as const;
export const TOP_UP_PARTS = ['head', 'back', 'foot'] as const;

/** One Guest receiving one Service. A group of two is two Bookings. */
export const bookings = sqliteTable(
  'bookings',
  {
    id: text('id').primaryKey(),
    businessDay: text('business_day').notNull(),
    kind: text('kind', { enum: BOOKING_KINDS }).notNull(),
    status: text('status', { enum: BOOKING_STATUSES }).notNull(),
    /** The Guest Record, when the desk picked or saved one; name and phone are copied as at booking. */
    guestId: text('guest_id').references(() => guests.id),
    /** An Added Service: the Booking it follows in the same Room. Its stay is checked out together. */
    parentBookingId: text('parent_booking_id'),
    guestName: text('guest_name'),
    guestPhone: text('guest_phone'),
    serviceId: text('service_id')
      .notNull()
      .references(() => services.id),
    /** Copied from the Service when booked, so later edits to the catalogue don't move the schedule. */
    durationMin: integer('duration_min').notNull(),
    /** ISO instant the Guest is expected; null for walk-ins. */
    scheduledAt: text('scheduled_at'),
    requestedTherapistId: text('requested_therapist_id').references(() => staff.id),
    therapistId: text('therapist_id').references(() => staff.id),
    roomId: integer('room_id').references(() => rooms.id),
    flexMode: text('flex_mode', { enum: FLEX_MODES }),
    portableTable: integer('portable_table', { mode: 'boolean' }).notNull().default(false),
    /** Why the therapist differs from the system's suggestion, if it does. */
    overrideReason: text('override_reason'),
    notes: text('notes'),
    startedAt: text('started_at'),
    doneAt: text('done_at'),
    cancelReason: text('cancel_reason'),
    /** A Late Entry: recorded by the desk after it started, with its real times; createdAt is when it was entered. */
    enteredLate: integer('entered_late', { mode: 'boolean' }).notNull().default(false),
    /** When the Super Admin checked a Late Entry; until then it is on Needs Attention. */
    lateCheckedAt: text('late_checked_at'),
    /** When the Super Admin checked a cancelled Added Service; until then it is on Needs Attention. */
    cancelCheckedAt: text('cancel_checked_at'),
    /** A Home Service Guest, written at the trip's checkout (no foreign key: home_trips is defined after this table). */
    homeTripId: text('home_trip_id'),
    createdAt: text('created_at').notNull(),
    createdBy: text('created_by').references(() => users.id),
  },
  (t) => [
    index('bookings_day_idx').on(t.businessDay, t.status),
    index('bookings_therapist_idx').on(t.therapistId, t.status),
    index('bookings_guest_idx').on(t.guestId),
    index('bookings_parent_idx').on(t.parentBookingId),
    // The Front Desk asks these on every refresh; without them each read scans the whole table (D1 bills rows read).
    index('bookings_status_idx').on(t.status, t.scheduledAt),
    index('bookings_late_idx').on(t.enteredLate, t.lateCheckedAt),
    index('bookings_cancel_check_idx').on(t.status, t.cancelCheckedAt),
    // The database itself refuses double-booking: one Guest per Room, one Guest per therapist.
    uniqueIndex('bookings_one_per_room').on(t.roomId).where(sql`status = 'in_service'`),
    uniqueIndex('bookings_one_per_therapist').on(t.therapistId).where(sql`status = 'in_service'`),
  ],
);

/** One 30-minute Top-up on a Booking; its Booking's duration already includes it. */
export const bookingTopUps = sqliteTable(
  'booking_top_ups',
  {
    id: text('id').primaryKey(),
    bookingId: text('booking_id')
      .notNull()
      .references(() => bookings.id),
    minutes: integer('minutes').notNull(),
    /** Centavos, as priced when added. */
    price: integer('price').notNull(),
    /** The massage chosen on a 1.5-hour Service. */
    part: text('part', { enum: TOP_UP_PARTS }),
    createdAt: text('created_at').notNull(),
    createdBy: text('created_by').references(() => users.id),
  },
  (t) => [index('booking_top_ups_booking_idx').on(t.bookingId)],
);

/** A Therapist Change: who took over a Service under way, and why. */
export const therapistChanges = sqliteTable(
  'therapist_changes',
  {
    id: text('id').primaryKey(),
    bookingId: text('booking_id')
      .notNull()
      .references(() => bookings.id),
    fromTherapistId: text('from_therapist_id')
      .notNull()
      .references(() => staff.id),
    toTherapistId: text('to_therapist_id')
      .notNull()
      .references(() => staff.id),
    minutesServed: integer('minutes_served').notNull(),
    reason: text('reason').notNull(),
    changedAt: text('changed_at').notNull(),
    changedBy: text('changed_by').references(() => users.id),
  },
  (t) => [index('therapist_changes_booking_idx').on(t.bookingId)],
);
