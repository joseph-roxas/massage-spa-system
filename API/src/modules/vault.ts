import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { desc, eq } from 'drizzle-orm';
import { auditLog, users, vaultCode } from '@spa/db';
import type { AuthedEnv } from '../env';
import { auditInsert } from '../lib/audit';
import { fail, invalidInput } from '../lib/http';
import { nowIso } from '../lib/time';
import { decryptCode, encryptCode, vaultReady } from '../lib/vault';
import { requireAuth, requireCapability } from '../auth/middleware';
import { verifyPassword } from '../auth/password';

const ROW = 1;
const ENTITY = 'vault_code';
const ACTIONS = { 'vault.reveal': 'viewed', 'vault.wrong_password': 'wrong_password', 'vault.update': 'changed' } as const;

const NOT_READY = 'The Vault Code can’t be used yet: the VAULT_KEY secret is not set on Cloudflare.';

/** The code that opens the shop's vault, for a shop that has one. It leaves the API only from /vault/reveal, and never enters the audit log. */
export const vaultRoutes = new Hono<AuthedEnv>()
  .use('/vault', requireAuth)
  .use('/vault/*', requireAuth)
  .get('/vault', requireCapability('vault.view'), async (c) => {
    const row = await c.var.db.select({ updatedAt: vaultCode.updatedAt }).from(vaultCode).where(eq(vaultCode.id, ROW)).get();
    return c.json({ updatedAt: row?.updatedAt ?? null, ready: vaultReady(c.env.VAULT_KEY) });
  })
  .post('/vault/reveal', requireCapability('vault.view'), zValidator('json', z.object({ password: z.string().min(1).max(200) }), invalidInput), async (c) => {
    const db = c.var.db;
    const log = (action: keyof typeof ACTIONS) => auditInsert(db, { actorUserId: c.var.user.id, action, entity: ENTITY, entityId: String(ROW) });
    const me = await db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, c.var.user.id)).get();
    if (!me || !(await verifyPassword(c.req.valid('json').password, me.passwordHash))) {
      await log('vault.wrong_password');
      return fail(c, 400, 'wrong_password', 'That is not your login password.');
    }
    const row = await db.select().from(vaultCode).where(eq(vaultCode.id, ROW)).get();
    if (!row) return fail(c, 404, 'not_set', 'No Vault Code has been saved yet.');
    if (!vaultReady(c.env.VAULT_KEY)) return fail(c, 503, 'vault_not_ready', NOT_READY);
    const code = await decryptCode(c.env.VAULT_KEY, row);
    if (code === null) return fail(c, 409, 'vault_unreadable', 'The saved code can’t be read because the key on Cloudflare has changed. The owner needs to enter it again under Settings → Business.');
    await log('vault.reveal');
    c.header('Cache-Control', 'no-store');
    return c.json({ code });
  })
  .put('/vault', requireCapability('settings.manage'), zValidator('json', z.object({ code: z.string().trim().min(1).max(100) }), invalidInput), async (c) => {
    if (!vaultReady(c.env.VAULT_KEY)) return fail(c, 503, 'vault_not_ready', NOT_READY);
    const db = c.var.db;
    const values = { ...(await encryptCode(c.env.VAULT_KEY, c.req.valid('json').code)), updatedAt: nowIso(), updatedBy: c.var.user.id };
    await db.batch([
      db.insert(vaultCode).values({ id: ROW, ...values }).onConflictDoUpdate({ target: vaultCode.id, set: values }),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'vault.update', entity: ENTITY, entityId: String(ROW) }),
    ]);
    return c.json({ ok: true });
  })
  /** The last 10 times someone viewed or changed it, or typed a wrong password. */
  .get('/vault/log', requireCapability('settings.manage'), async (c) => {
    const rows = await c.var.db
      .select({ id: auditLog.id, action: auditLog.action, at: auditLog.createdAt, firstName: users.firstName, lastName: users.lastName })
      .from(auditLog)
      .leftJoin(users, eq(users.id, auditLog.actorUserId))
      .where(eq(auditLog.entity, ENTITY))
      .orderBy(desc(auditLog.id))
      .limit(10);
    return c.json({
      log: rows.map((r) => ({ id: r.id, at: r.at, what: ACTIONS[r.action as keyof typeof ACTIONS], who: r.firstName ? `${r.firstName} ${r.lastName}` : 'Unknown' })),
    });
  });
