import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { staff } from './staff';

export const DTR_SOURCES = ['pin', 'manual'] as const;

/** One clock-in/clock-out pair. A staff member may have several in a Business Day. */
export const dtr = sqliteTable(
  'dtr',
  {
    id: text('id').primaryKey(),
    staffId: text('staff_id')
      .notNull()
      .references(() => staff.id),
    /** YYYY-MM-DD the entry belongs to (after-midnight work counts toward the day that opened). */
    businessDay: text('business_day').notNull(),
    /** ISO instants. */
    clockIn: text('clock_in').notNull(),
    clockOut: text('clock_out'),
    /** 'pin' = punched on the Clock-in Screen; 'manual' = added by a correction. */
    source: text('source', { enum: DTR_SOURCES }).notNull(),
    createdAt: text('created_at').notNull(),
    /** Set when someone edits a punched entry; the reason is kept in the audit log too. */
    correctedBy: text('corrected_by'),
    correctedAt: text('corrected_at'),
    correctionReason: text('correction_reason'),
    /** A Relief Shift: this time was spent running the front desk, paid at the Minimum Wage Rate. */
    isRelief: integer('is_relief', { mode: 'boolean' }).notNull().default(false),
    /** An Outside Reliever's relief time paid in cash when the Receptionist returned. */
    reliefPaidAt: text('relief_paid_at'),
    /** Clocked out by the system, at Day Close or the next morning, not by a punch; always on the DTR Review. */
    autoClockOut: integer('auto_clock_out', { mode: 'boolean' }).notNull().default(false),
    /** The Super Admin's DTR Review tick; cleared whenever the entry changes again. */
    reviewedAt: text('reviewed_at'),
    reviewedBy: text('reviewed_by'),
  },
  (t) => [
    index('dtr_day_idx').on(t.businessDay),
    index('dtr_staff_idx').on(t.staffId, t.clockIn),
    // Who is still clocked in, asked on every request and refresh; and the DTR Review count.
    index('dtr_open_idx').on(t.clockOut, t.businessDay),
    index('dtr_review_idx').on(t.reviewedAt),
  ],
);
