import { asc, inArray } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { daysAs, payWeekEndsFor, termIn, termOn, type PayWeek, type PayWeekKind } from '@spa/domain';
import { employmentTerms, staff } from '@spa/db';

type Staff = typeof staff.$inferSelect;
export type TermRow = typeof employmentTerms.$inferSelect;

/** The role and pay columns a term holds, copied onto `staff` for the current term (ADR 0011). */
export const TERM_FIELDS = ['kind', 'therapistClass', 'isOnCall', 'reliefPay', 'dailyRate', 'caRepayment', 'contributionBase', 'notEnrolled', 'govSss', 'govPhic', 'govPagibig'] as const;
export type TermFields = Pick<TermRow, (typeof TERM_FIELDS)[number]>;

export function termFieldsOf(s: TermFields): TermFields {
  return Object.fromEntries(TERM_FIELDS.map((k) => [k, s[k]])) as TermFields;
}

/** A record with no Employment History yet (made before it, or straight into the table) holds its role on every date. */
const standIn = (p: Staff): TermRow => ({ id: `current:${p.id}`, staffId: p.id, startsOn: '0000-01-01', endsOn: null, note: null, createdAt: p.createdAt, createdBy: null, ...termFieldsOf(p) });

/** Each person's terms, oldest first. */
export async function termsFor(db: DrizzleD1Database, people: readonly Staff[]): Promise<Map<string, TermRow[]>> {
  const ids = people.map((p) => p.id);
  const rows = ids.length ? await db.select().from(employmentTerms).where(inArray(employmentTerms.staffId, ids)).orderBy(asc(employmentTerms.startsOn)) : [];
  return new Map(people.map((p) => {
    const mine = rows.filter((r) => r.staffId === p.id);
    return [p.id, mine.length ? mine : [standIn(p)]];
  }));
}

export async function termsOf(db: DrizzleD1Database, person: Staff): Promise<TermRow[]> {
  return (await termsFor(db, [person])).get(person.id)!;
}

/** The person as they were under a term: its role and pay terms over the record's own. */
export const asOf = (person: Staff, term: TermRow | null): Staff => (term ? { ...person, ...termFieldsOf(term) } : person);

/** What a Pay Week of one kind pays this person on: the days they held it, the term, and the month's own Pay Weeks. */
export function weekAs(person: Staff, terms: readonly TermRow[], kind: PayWeekKind, week: PayWeek) {
  const term = termIn(terms, kind, week);
  return {
    term,
    person: asOf(person, term),
    days: daysAs(terms, kind, week),
    /** In a month the role changed, the Government Deductions are split over the person's own Pay Weeks. */
    ends: payWeekEndsFor(terms, week.end.slice(0, 7)),
  };
}

/** The role on a date, e.g. of a DTR entry. */
export const kindOn = (person: Staff, terms: readonly TermRow[], date: string): Staff['kind'] => termOn(terms, date)?.kind ?? person.kind;

/** Whether this person held a role of this kind on any day from `from` to `to`. */
export function heldBetween(terms: readonly TermRow[], kind: PayWeekKind, from: string, to: string): boolean {
  return terms.some((t, i) => t.kind === kind && (i === 0 || t.startsOn <= to) && (t.endsOn === null || t.endsOn >= from));
}
