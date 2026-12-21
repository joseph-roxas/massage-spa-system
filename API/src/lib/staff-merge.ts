import { eq } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { mergedTerms } from '@spa/domain';
import { employmentTerms, staff } from '@spa/db';
import { auditInsert } from './audit';
import { termFieldsOf, termsOf, type TermRow } from './employment';
import { nowIso } from './time';

type Staff = typeof staff.$inferSelect;

/**
 * Every column that holds a Staff id. A merge moves all of them from one record to the other;
 * a test checks this list against the database's own foreign keys, so a new table can't be missed.
 */
export const STAFF_REFS = [
  ['dtr', 'staff_id'],
  ['sales', 'therapist_id'],
  ['bookings', 'therapist_id'],
  ['bookings', 'requested_therapist_id'],
  ['therapist_changes', 'from_therapist_id'],
  ['therapist_changes', 'to_therapist_id'],
  ['payrolls', 'staff_id'],
  ['payroll_adjustments', 'staff_id'],
  ['cash_advances', 'staff_id'],
  ['ca_ledger', 'staff_id'],
  ['deduction_ledger', 'staff_id'],
  ['deduction_refunds', 'staff_id'],
  ['bonuses', 'staff_id'],
  ['opening_basic_pay', 'staff_id'],
  ['unpaid_days', 'staff_id'],
  ['leave_requests', 'staff_id'],
  ['leave_payouts', 'staff_id'],
  ['past_payslips', 'staff_id'],
  ['past_therapist_weeks', 'staff_id'],
  ['cash_outs', 'staff_id'],
  ['on_call_differences', 'staff_id'],
  ['stock_outs', 'taken_by_staff_id'],
  ['certificates', 'staff_id'],
  ['employment_terms', 'staff_id'],
  ['home_trip_lines', 'therapist_id'],
  ['home_trip_staff', 'staff_id'],
  // No foreign key: who was clocked in when a Front-desk Device acted.
  ['audit_log', 'acting_staff_id'],
] as const;

/** Rows both records hold where only one may exist for a person: the merge is refused until one is removed. ?1 keeps, ?2 goes. */
const CLASHES = [
  ['a Payroll for the same Pay Week', 'SELECT week_start FROM payrolls WHERE staff_id = ?1 INTERSECT SELECT week_start FROM payrolls WHERE staff_id = ?2'],
  ['a bonus of the same year and kind', "SELECT year || kind FROM bonuses WHERE staff_id = ?1 INTERSECT SELECT year || kind FROM bonuses WHERE staff_id = ?2"],
  ['a Government Deduction Refund', 'SELECT 1 FROM deduction_refunds WHERE staff_id = ?1 INTERSECT SELECT 1 FROM deduction_refunds WHERE staff_id = ?2'],
  ['opening basic pay for the same year', 'SELECT year FROM opening_basic_pay WHERE staff_id = ?1 INTERSECT SELECT year FROM opening_basic_pay WHERE staff_id = ?2'],
  ['an unpaid day on the same date', 'SELECT day FROM unpaid_days WHERE staff_id = ?1 INTERSECT SELECT day FROM unpaid_days WHERE staff_id = ?2'],
  ['leave on the same date', "SELECT day FROM leave_requests WHERE staff_id = ?1 AND status IN ('pending', 'approved') INTERSECT SELECT day FROM leave_requests WHERE staff_id = ?2 AND status IN ('pending', 'approved')"],
  ['a Past Payslip for the same week', 'SELECT week_start FROM past_payslips WHERE staff_id = ?1 INTERSECT SELECT week_start FROM past_payslips WHERE staff_id = ?2'],
  ['Commission from the owner’s records for the same week', 'SELECT week_start FROM past_therapist_weeks WHERE staff_id = ?1 INTERSECT SELECT week_start FROM past_therapist_weeks WHERE staff_id = ?2'],
  ['the same Home Service trip', 'SELECT trip_id FROM home_trip_staff WHERE staff_id = ?1 INTERSECT SELECT trip_id FROM home_trip_staff WHERE staff_id = ?2'],
  ['a service in progress', "SELECT 1 FROM bookings WHERE therapist_id = ?1 AND status = 'in_service' INTERSECT SELECT 1 FROM bookings WHERE therapist_id = ?2 AND status = 'in_service'"],
] as const;

/** Work on the wrong side of the date the later role started. ?1 keeps (before), ?2 goes (from), ?3 the date. */
const SIDES = [
  ['The older record has time records from', 'SELECT min(business_day) AS d FROM dtr WHERE staff_id = ?1 AND business_day >= ?3'],
  ['The older record has services from', "SELECT min(business_day) AS d FROM sales WHERE therapist_id = ?1 AND business_day >= ?3"],
  ['The newer record has time records before the change, on', 'SELECT max(business_day) AS d FROM dtr WHERE staff_id = ?2 AND business_day < ?3'],
  ['The newer record has services before the change, on', "SELECT max(business_day) AS d FROM sales WHERE therapist_id = ?2 AND business_day < ?3"],
] as const;

export type MergePlan = {
  problems: string[];
  /** Rows that move from the newer record, by table. */
  moves: { table: string; column: string; rows: number }[];
  terms: Pick<TermRow, 'kind' | 'startsOn' | 'endsOn'>[];
};

/** What merging `goes` into `keeps` would do, and anything that stops it (ADR 0011). */
export async function mergePlan(d1: D1Database, db: DrizzleD1Database, keeps: Staff, goes: Staff, from: string): Promise<MergePlan & { keep?: TermRow[]; drop?: TermRow[] }> {
  const problems: string[] = [];
  if (keeps.id === goes.id) problems.push('Pick another record.');
  if (keeps.userId && goes.userId && keeps.userId !== goes.userId) problems.push('Both records have a login. Unlink one first.');
  for (const [what, query] of CLASHES) {
    if (await d1.prepare(query).bind(keeps.id, goes.id).first()) problems.push(`Both records have ${what}.`);
  }
  for (const [what, query] of SIDES) {
    const row = await d1.prepare(query).bind(keeps.id, goes.id, from).first<{ d: string | null }>();
    if (row?.d) problems.push(`${what} ${row.d}.`);
  }
  const joined = mergedTerms(await termsOf(db, keeps), await termsOf(db, goes), from);
  if ('problem' in joined) problems.push(joined.problem);
  const moves = [];
  for (const [table, column] of STAFF_REFS) {
    const row = await d1.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${column} = ?1`).bind(goes.id).first<{ n: number }>();
    if (row?.n) moves.push({ table, column, rows: Number(row.n) });
  }
  const audit = await d1.prepare("SELECT count(*) AS n FROM audit_log WHERE entity = 'staff' AND entity_id = ?1").bind(goes.id).first<{ n: number }>();
  if (audit?.n) moves.push({ table: 'audit_log', column: 'entity_id', rows: Number(audit.n) });
  return {
    problems,
    moves,
    terms: 'problem' in joined ? [] : joined.keep.map(({ kind, startsOn, endsOn }) => ({ kind, startsOn, endsOn })),
    ...('problem' in joined ? {} : joined),
  };
}

/** Personal details the kept record lacks are taken from the other; its role, pay terms, login and PIN are the newer record's. */
function joinedRecord(keeps: Staff, goes: Staff) {
  const personal = ['middleName', 'gender', 'birthdate', 'birthplace', 'civilStatus', 'religion', 'address', 'email', 'contactNumber', 'emergencyName', 'emergencyRelationship', 'emergencyNumber', 'sssNo', 'phicNo', 'tin', 'pagibigNo', 'hireDate', 'qualification'] as const;
  return {
    ...Object.fromEntries(personal.map((k) => [k, keeps[k] ?? goes[k]])),
    ...termFieldsOf(goes),
    resignedOn: goes.resignedOn,
    leaveReason: goes.leaveReason,
    leaveNote: goes.leaveNote,
    userId: goes.userId ?? keeps.userId,
    pinHash: goes.pinHash ?? keeps.pinHash,
    pinFailedCount: 0,
    pinLockedUntil: null,
    active: goes.active,
  } as Partial<Staff>;
}

/**
 * Moves everything of `goes` onto `keeps` and deletes `goes`, in one D1 batch: it all happens or none of it.
 * Only ids change; no amount is written.
 */
export async function mergeStaff(d1: D1Database, db: DrizzleD1Database, keeps: Staff, goes: Staff, from: string, userId: string, plan: Required<Pick<MergePlan & { keep: TermRow[]; drop: TermRow[] }, 'keep' | 'drop' | 'moves'>>) {
  const raw = (q: { toSQL(): { sql: string; params: unknown[] } }) => {
    const { sql, params } = q.toSQL();
    return d1.prepare(sql).bind(...params);
  };
  const now = nowIso();
  const statements: D1PreparedStatement[] = [
    // Children are moved before the record they pointed to is deleted, so nothing is left dangling; checks wait to the end anyway.
    d1.prepare('PRAGMA defer_foreign_keys = ON'),
  ];
  // Terms first, while each still belongs to its own record, so the two never share a start date.
  for (const t of plan.keep) {
    if (t.id.startsWith('current:')) {
      const { id: _, createdAt: _c, ...values } = t;
      statements.push(raw(db.insert(employmentTerms).values({ ...values, id: crypto.randomUUID(), createdAt: now, createdBy: userId })));
    } else {
      statements.push(raw(db.update(employmentTerms).set({ startsOn: t.startsOn, endsOn: t.endsOn }).where(eq(employmentTerms.id, t.id))));
    }
  }
  for (const t of plan.drop) if (!t.id.startsWith('current:')) statements.push(raw(db.delete(employmentTerms).where(eq(employmentTerms.id, t.id))));
  statements.push(d1.prepare('UPDATE staff SET user_id = NULL WHERE id = ?1').bind(goes.id));
  for (const [table, column] of STAFF_REFS) statements.push(d1.prepare(`UPDATE ${table} SET ${column} = ?1 WHERE ${column} = ?2`).bind(keeps.id, goes.id));
  statements.push(d1.prepare("UPDATE audit_log SET entity_id = ?1 WHERE entity = 'staff' AND entity_id = ?2").bind(keeps.id, goes.id));
  statements.push(raw(db.update(staff).set(joinedRecord(keeps, goes)).where(eq(staff.id, keeps.id))));
  statements.push(d1.prepare('DELETE FROM staff WHERE id = ?1').bind(goes.id));
  const { pinHash: _p, ...gone } = goes;
  statements.push(
    raw(
      auditInsert(db, {
        actorUserId: userId,
        action: 'staff.merge',
        entity: 'staff',
        entityId: keeps.id,
        before: { merged: gone },
        after: { from, mergedId: goes.id, moves: plan.moves },
      }),
    ),
  );
  await d1.batch(statements);
}
