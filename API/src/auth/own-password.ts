import { eq } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { users } from '@spa/db';
import { verifyPassword } from './password';

/** Whether this is the logged-in person's own password, asked again before something a shared screen shouldn't allow. */
export async function isOwnPassword(db: DrizzleD1Database, userId: string, password: string): Promise<boolean> {
  const me = await db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId)).get();
  return !!me && (await verifyPassword(password, me.passwordHash));
}
