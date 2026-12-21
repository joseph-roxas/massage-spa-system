import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { TOP_UP_PARTS } from './bookings';
import { services } from './catalogue';
import { guests } from './guests';
import { staff } from './staff';
import { users } from './users';

/**
 * booked → (Therapists leave) out → (all are back) back → paid, or unpaid when the customer would not pay.
 * A booked trip can be cancelled before anyone leaves.
 */
export const HOME_TRIP_STATUSES = ['booked', 'out', 'back', 'paid', 'unpaid', 'cancelled'] as const;

/** A Home Service: one trip to one address, for one or more Guests. */
export const homeTrips = sqliteTable(
  'home_trips',
  {
    id: text('id').primaryKey(),
    businessDay: text('business_day').notNull(),
    status: text('status', { enum: HOME_TRIP_STATUSES }).notNull().default('booked'),
    /** When the customer expects the Therapists at the address. */
    scheduledAt: text('scheduled_at').notNull(),
    /** The customer who called or messaged; their Guest Record, when the desk picked or saved one. */
    guestId: text('guest_id').references(() => guests.id),
    contactName: text('contact_name').notNull(),
    contactPhone: text('contact_phone').notNull(),
    address: text('address').notNull(),
    notes: text('notes'),
    leftAt: text('left_at'),
    /** When the last Therapist came back. */
    backAt: text('back_at'),
    /** Centavos given from Sales Cash for the fare when they left. */
    fareGiven: integer('fare_given').notNull().default(0),
    /** Fare money brought back unspent. */
    fareBack: integer('fare_back').notNull().default(0),
    /** What the customer was charged for the Commute, and how it was paid. Not a sale. */
    commute: integer('commute').notNull().default(0),
    commuteCash: integer('commute_cash').notNull().default(0),
    commuteGcash: integer('commute_gcash').notNull().default(0),
    commuteGcashRef: text('commute_gcash_ref'),
    bookletInvoiceNo: text('booklet_invoice_no'),
    checkedOutAt: text('checked_out_at'),
    cancelReason: text('cancel_reason'),
    /** An Unpaid Cancellation: why the customer did not pay. */
    unpaidReason: text('unpaid_reason'),
    createdAt: text('created_at').notNull(),
    createdBy: text('created_by').references(() => users.id),
  },
  (t) => [index('home_trips_day_idx').on(t.businessDay, t.status), index('home_trips_status_idx').on(t.status), index('home_trips_guest_idx').on(t.guestId)],
);

/** What was booked for each Guest at the address: the plan, until checkout records what was really done. */
export const homeTripLines = sqliteTable(
  'home_trip_lines',
  {
    id: text('id').primaryKey(),
    tripId: text('trip_id')
      .notNull()
      .references(() => homeTrips.id),
    guestName: text('guest_name').notNull(),
    serviceId: text('service_id')
      .notNull()
      .references(() => services.id),
    therapistId: text('therapist_id')
      .notNull()
      .references(() => staff.id),
    /** Top-ups asked for when booking, in 30-minute steps. */
    extraSteps: integer('extra_steps').notNull().default(0),
    topUpPart: text('top_up_part', { enum: TOP_UP_PARTS }),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [index('home_trip_lines_trip_idx').on(t.tripId)],
);

/** Who went on the trip, and when each came back. */
export const homeTripStaff = sqliteTable(
  'home_trip_staff',
  {
    tripId: text('trip_id')
      .notNull()
      .references(() => homeTrips.id),
    staffId: text('staff_id')
      .notNull()
      .references(() => staff.id),
    leftAt: text('left_at').notNull(),
    backAt: text('back_at'),
  },
  (t) => [primaryKey({ columns: [t.tripId, t.staffId] }), index('home_trip_staff_staff_idx').on(t.staffId)],
);
