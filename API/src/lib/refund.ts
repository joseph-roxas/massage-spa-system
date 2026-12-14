import { and, eq, inArray } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { DEFAULT_REFUND_PLAN, payWeekEndsIn, refundChecklist, type IsoDate, type RefundPlan } from '@spa/domain';
import { bonuses, deductionRefunds, payRules, payrolls, staff } from '@spa/db';
import { kindOn, termsFor } from './employment';

export const REFUND_PLAN_KEY = 'deduction_refund_plan';

/** The last month the refund covers; its last Pay Weeks must be final before it is worked out. */
const COVERED_TO = '2026-11';
const COVERED_LAST_DAY = '2026-11-30';

/**
 * Whether a person's refund is a Therapist's (with the Year-end Bonus) or a Receptionist's (on a Payroll):
 * the role they held at the end of the months it covers, not today's (ADR 0011).
 */
export async function refundKinds(db: DrizzleD1Database, people: readonly (typeof staff.$inferSelect)[]) {
  const terms = await termsFor(db, people);
  return new Map(people.map((p) => [p.id, kindOn(p, terms.get(p.id)!, COVERED_LAST_DAY)]));
}

const weekStartOf = (end: string) => {
  const d = new Date(`${end}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 6);
  return d.toISOString().slice(0, 10);
};

export async function refundPlan(db: DrizzleD1Database): Promise<RefundPlan> {
  const row = await db.select().from(payRules).where(eq(payRules.key, REFUND_PLAN_KEY)).get();
  return row ? { ...DEFAULT_REFUND_PLAN, ...(JSON.parse(row.valueJson) as Partial<RefundPlan>) } : DEFAULT_REFUND_PLAN;
}

/** The refund's to-do list and whether the Super Admin should be reminded (ADR 0010). */
export async function refundStatus(db: DrizzleD1Database, today: string) {
  const lastWeek = { therapist: weekStartOf(payWeekEndsIn(COVERED_TO, 0).at(-1)!), receptionist: weekStartOf(payWeekEndsIn(COVERED_TO, 6).at(-1)!) };
  const [plan, everyone, refunds] = await Promise.all([
    refundPlan(db),
    db
      .select()
      .from(staff)
      .where(and(eq(staff.active, true), eq(staff.isOnCall, false), eq(staff.notEnrolled, false))),
    db.select().from(deductionRefunds),
  ]);
  const kinds = await refundKinds(db, everyone);
  const people = everyone.filter((p) => ['therapist', 'receptionist'].includes(kinds.get(p.id)!));
  const ids = [...new Set([...people.map((p) => p.id), ...refunds.map((r) => r.staffId)])];
  const rows = ids.length ? await db.select({ staffId: payrolls.staffId, weekStart: payrolls.weekStart, status: payrolls.status }).from(payrolls).where(inArray(payrolls.staffId, ids)) : [];
  const statusOf = (staffId: string, weekStart: string) => rows.find((r) => r.staffId === staffId && r.weekStart === weekStart)?.status ?? null;
  // A Therapist's refund rides on the Year-end Bonus: computed with it counts as approved, paid as released.
  const years = [...new Set(refunds.flatMap((r) => (r.bonusYear === null ? [] : [r.bonusYear])))];
  const yebs = years.length ? await db.select().from(bonuses).where(and(eq(bonuses.kind, 'year_end_bonus'), inArray(bonuses.year, years))) : [];
  const carried = (r: (typeof refunds)[number]): 'draft' | 'approved' | 'released' | null => {
    if (r.weekStart) return statusOf(r.staffId, r.weekStart);
    const b = yebs.find((x) => x.staffId === r.staffId && x.year === r.bonusYear);
    if (!b || b.refund !== r.sss + r.phic + r.pagibig) return null;
    return b.paidAt ? 'released' : 'approved';
  };
  const novemberFinal = people.every((p) => {
    const s = statusOf(p.id, lastWeek[kinds.get(p.id) as 'therapist' | 'receptionist']);
    return s === 'approved' || s === 'released';
  });
  return {
    payoutDate: plan.payoutDate,
    ticked: plan.ticked,
    ...refundChecklist({
      today: today as IsoDate,
      plan,
      novemberFinal,
      entered: refunds.length,
      eligible: people.length,
      payrolls: refunds.map(carried),
    }),
  };
}
