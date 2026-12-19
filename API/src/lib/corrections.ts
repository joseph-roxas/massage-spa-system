import type { Context } from 'hono';
import type { BatchItem } from 'drizzle-orm/batch';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { movedDay, termOn, type DayFigures, type DayMove } from '@spa/domain';
import { businessDays, onCallDifferences, staff } from '@spa/db';
import type { AuthedEnv } from '../env';
import { auditInsert, type AuditEntry } from './audit';
import { termsOf } from './employment';
import { fail } from './http';
import { nowIso } from './time';

type Db = DrizzleD1Database;
export type Statement = BatchItem<'sqlite'>;

/** What every correction takes besides its own fields: the reason, or `preview` to see the effect and write nothing. */
const COMMON = {
  reason: z.string().trim().max(300).default(''),
  preview: z.boolean().default(false),
  /** The preview's token: the correction is refused if the Sale or the day has changed since. */
  previewed: z.string().max(64).optional(),
};
export const correctionBody = <T extends z.ZodRawShape>(shape: T) =>
  z.object({ ...shape, ...COMMON }).superRefine((body, ctx) => {
    const { preview, reason } = body as { preview: boolean; reason: string };
    if (!preview && reason.length < 3) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Give a short reason.' });
  });

type SaleFigures = { discountType: string; amountDue: number; commissionAmount: number };

/** What a correction changes, worked out before anything is written; the screens show it as it is. */
export type CorrectionEffect = {
  /** The Sale before and after; null on the side where it doesn't exist. */
  sale: { before: SaleFigures | null; after: SaleFigures | null } | null;
  /** How the day's Cash and GCash move, closed or not. */
  move: DayMove;
  /** A closed day's figures; null while the day is open, since its Day Close will count the correction. */
  day: { before: DayFigures; after: DayFigures } | null;
  /** An On-call Therapist's pay Day Close already gave: what is still owed (above zero) or was overpaid (below). */
  onCall: { staffId: string; displayName: string; before: number; after: number } | null;
};

export type Correction = {
  businessDay: string;
  move: DayMove;
  sale?: CorrectionEffect['sale'];
  /** Whose Commission changes with the Sale. */
  therapistId?: string;
  statements: Statement[];
  audit: Omit<AuditEntry, 'actorUserId' | 'reason' | 'before' | 'after'> & { before?: Record<string, unknown>; after?: Record<string, unknown> };
  /** More for the answer, shown in a preview too. */
  result?: Record<string, unknown>;
  /** Ids of what was written, for the answer once saved. */
  created?: Record<string, unknown>;
  /** Runs once the correction is saved, e.g. to bring a draft Payroll up to date. */
  afterSave?: () => Promise<unknown>;
};

/** An On-call Therapist's pay for a closed day was given at its Day Close, so a change in Commission is kept as a difference. */
async function onCallEffect(db: Db, businessDay: string, staffId: string, change: number): Promise<CorrectionEffect['onCall']> {
  const person = await db.select().from(staff).where(eq(staff.id, staffId)).get();
  if (!person || !(termOn(await termsOf(db, person), businessDay) ?? person).isOnCall) return null;
  const row = await db
    .select({ amount: onCallDifferences.amount })
    .from(onCallDifferences)
    .where(and(eq(onCallDifferences.staffId, staffId), eq(onCallDifferences.businessDay, businessDay)))
    .get();
  const before = row?.amount ?? 0;
  return { staffId, displayName: person.displayName, before, after: before + change };
}

/** Stands for the figures shown: the same effect on the same Sale and day gives the same token. */
async function tokenFor(effect: CorrectionEffect) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(effect)));
  return [...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The one way a past record that moved money is corrected. On a closed day its expected Cash and GCash and its
 * variance follow and what was counted stays (ADR 0003); on-call pay already given is never rewritten, only the
 * difference kept. With `preview` nothing is written; otherwise it all happens in one batch, with the audit log.
 */
export async function applyCorrection(c: Context<AuthedEnv>, body: { reason: string; preview: boolean; previewed?: string }, correction: Correction, status: 200 | 201 = 200) {
  const db = c.var.db;
  const { businessDay, move } = correction;
  const sale = correction.sale ?? null;
  const row = await db.select().from(businessDays).where(eq(businessDays.date, businessDay)).get();
  // A Catch-up Day closed with nothing expected or counted, and its On-call Commission as already paid.
  const closed = row?.closedAt && row.expectedCash !== null ? row : null;
  const before = closed && { expectedCash: closed.expectedCash!, expectedGcash: closed.expectedGcash ?? 0, countedCash: closed.countedCash, variance: closed.variance };
  const commissionChange = (sale?.after?.commissionAmount ?? 0) - (sale?.before?.commissionAmount ?? 0);
  const effect: CorrectionEffect = {
    sale,
    move,
    day: before && { before, after: movedDay(before, move) },
    onCall: closed && correction.therapistId && commissionChange !== 0 ? await onCallEffect(db, businessDay, correction.therapistId, commissionChange) : null,
  };
  const token = await tokenFor(effect);
  const answer = { ...correction.result, day: effect.day?.after ?? null, effect, token };
  if (body.preview) return c.json(answer);
  if (body.previewed && body.previewed !== token) {
    return fail(c, 409, 'preview_stale', 'The sale or the day has changed since you opened this. Check the new figures, then save again.');
  }

  const { audit } = correction;
  const statements: Statement[] = [...correction.statements];
  if (effect.day && (move.cash || move.gcash)) {
    // Added in the database, so two corrections at once both count.
    const expected = sql`${businessDays.expectedCash} + ${move.cash}`;
    statements.push(
      db
        .update(businessDays)
        .set({
          expectedCash: expected,
          expectedGcash: sql`coalesce(${businessDays.expectedGcash}, 0) + ${move.gcash}`,
          variance: sql`case when ${businessDays.countedCash} is null then ${businessDays.variance} else ${businessDays.countedCash} - (${expected}) end`,
        })
        .where(eq(businessDays.date, businessDay)),
    );
  }
  if (effect.onCall) {
    statements.push(
      db
        .insert(onCallDifferences)
        .values({ staffId: effect.onCall.staffId, businessDay, amount: commissionChange, updatedAt: nowIso() })
        .onConflictDoUpdate({
          target: [onCallDifferences.staffId, onCallDifferences.businessDay],
          set: { amount: sql`${onCallDifferences.amount} + ${commissionChange}`, updatedAt: nowIso() },
        }),
    );
  }
  statements.push(
    auditInsert(db, {
      ...audit,
      actorUserId: c.var.user.id,
      after: { ...audit.after, ...(effect.day ? { day: effect.day } : {}), ...(effect.onCall ? { onCall: effect.onCall } : {}) },
      reason: body.reason,
    }),
  );
  await db.batch(statements as [Statement, ...Statement[]]);
  await correction.afterSave?.();
  return c.json({ ok: true, ...correction.created, ...answer }, status);
}
