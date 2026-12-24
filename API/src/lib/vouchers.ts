import { eq } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { DEFAULT_STANDARD_PREFIX } from '@spa/domain';
import { payRules } from '@spa/db';

/** What a Standard Voucher card is called where a Service's name would be. */
export const STANDARD_CARD = 'Standard';

/** The code printed on Standard Voucher cards, e.g. "NTL-GV". */
export async function standardPrefix(db: DrizzleD1Database): Promise<string> {
  const row = await db.select().from(payRules).where(eq(payRules.key, 'standard_voucher')).get();
  return row ? (JSON.parse(row.valueJson) as { prefix: string }).prefix : DEFAULT_STANDARD_PREFIX;
}
