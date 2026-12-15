import { sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { payrollAdjustments } from './payroll';
import { staff } from './staff';
import { users } from './users';

/** `incentive` (Service Incentive Leave) and `sick`: 5 paid days each a calendar year. `unpaid`: a day off with no pay. All need approval. */
export const LEAVE_KINDS = ['incentive', 'sick', 'unpaid'] as const;
/** `cancelled`: withdrawn by the Receptionist, cancelled by the Super Admin, or dated after they left or changed role. */
export const LEAVE_STATUSES = ['pending', 'approved', 'declined', 'cancelled'] as const;

/** One day of leave a Receptionist filed. */
export const leaveRequests = sqliteTable(
  'leave_requests',
  {
    id: text('id').primaryKey(),
    staffId: text('staff_id')
      .notNull()
      .references(() => staff.id),
    /** The Business Day off. Its year decides whose 5 days it comes out of. */
    day: text('day').notNull(),
    kind: text('kind', { enum: LEAVE_KINDS }).notNull(),
    /** Service Incentive Leave used for illness because no Sick Leave was left: filed by the Sick Leave rule. */
    forIllness: integer('for_illness', { mode: 'boolean' }).notNull().default(false),
    status: text('status', { enum: LEAVE_STATUSES }).notNull().default('pending'),
    reason: text('reason').notNull(),
    /** Approved paid leave: the Pay Week whose Payroll pays it. The day's own week, or the next one still open when that was already approved. */
    payWeekStart: text('pay_week_start'),
    filedAt: text('filed_at').notNull(),
    filedBy: text('filed_by').references(() => users.id),
    decidedAt: text('decided_at'),
    decidedBy: text('decided_by').references(() => users.id),
    /** Why it was declined or cancelled; the Receptionist sees it. */
    decisionNote: text('decision_note'),
  },
  (t) => [
    // One live request a day; a declined or cancelled one can be filed again.
    uniqueIndex('leave_requests_staff_day_idx').on(t.staffId, t.day).where(sql`status in ('pending', 'approved')`),
    index('leave_requests_status_idx').on(t.status),
  ],
);

/**
 * Unused Service Incentive Leave turned into cash, at the end of the year or pro-rated when the Receptionist left or
 * changed role. Paid as an Adjustment on one Payroll.
 */
export const leavePayouts = sqliteTable(
  'leave_payouts',
  {
    id: text('id').primaryKey(),
    staffId: text('staff_id')
      .notNull()
      .references(() => staff.id),
    year: integer('year').notNull(),
    /** Hundredths of a day: earned for the share of the year held, and left unused. */
    earned: integer('earned').notNull(),
    unused: integer('unused').notNull(),
    /** Centavos. */
    dailyRate: integer('daily_rate').notNull(),
    amount: integer('amount').notNull(),
    /** The Pay Week whose Payroll carries it. */
    weekStart: text('week_start').notNull(),
    adjustmentId: text('adjustment_id')
      .notNull()
      .references(() => payrollAdjustments.id),
    createdAt: text('created_at').notNull(),
    createdBy: text('created_by').references(() => users.id),
  },
  (t) => [index('leave_payouts_staff_idx').on(t.staffId, t.year)],
);
