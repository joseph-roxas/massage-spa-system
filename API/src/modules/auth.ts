import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { USERNAME_PATTERN, users } from '@spa/db';
import type { AppEnv, AuthedEnv } from '../env';
import { auditInsert } from '../lib/audit';
import { openDays } from '../lib/business-days';
import { fail, invalidInput } from '../lib/http';
import { nowIso } from '../lib/time';
import { requireAuth } from '../auth/middleware';
import { DUMMY_HASH, hashPassword, MIN_PASSWORD_LENGTH, verifyPassword } from '../auth/password';
import { endSession, openRelief, startSession } from '../auth/session';

const email = z.string().trim().toLowerCase().pipe(z.email());
const password = z.string().min(MIN_PASSWORD_LENGTH).max(200);
export const username = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.string().regex(USERNAME_PATTERN, 'Use 3 to 40 letters, numbers, dots, dashes or underscores, no spaces.'));

const signupSchema = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  username,
  email,
  password,
});

/** Log in with the username; an email (anything with @) still works. */
const loginSchema = z
  .object({ username: z.string().trim().toLowerCase().max(200).optional(), email: z.string().trim().toLowerCase().max(200).optional(), password: z.string().min(1).max(200) })
  .refine((v) => v.username || v.email, { message: 'Enter your username.' });

const changePasswordSchema = z.object({ currentPassword: z.string().min(1), newPassword: password });

const STATUS_MESSAGES = {
  pending: 'Your request is waiting for approval.',
  rejected: 'Your request was not approved.',
  disabled: 'This account has been disabled.',
} as const;

const authed = new Hono<AuthedEnv>()
  .use(requireAuth)
  .get('/me', (c) => c.json({ user: c.var.user }))
  .post('/logout', async (c) => {
    // The Receptionist (and a Reliever) is warned about an open Business Day, but may log out anyway,
    // e.g. when a Reliever takes over for the rest of the day. The Super Admin is never asked.
    const body = (await c.req.json().catch(() => ({}))) as { force?: unknown };
    if ((c.var.user.role === 'receptionist' || c.var.user.role === 'reliever') && body.force !== true) {
      const [open] = await openDays(c.var.db);
      if (open) return fail(c, 409, 'day_open', `The Business Day of ${open.date} is not closed yet. Close it first, or log out anyway if someone else will close it.`);
    }
    await endSession(c);
    return c.json({ ok: true });
  })
  .post('/change-password', zValidator('json', changePasswordSchema, invalidInput), async (c) => {
    const { currentPassword, newPassword } = c.req.valid('json');
    const db = c.var.db;
    const me = await db.select().from(users).where(eq(users.id, c.var.user.id)).get();
    if (!me || !(await verifyPassword(currentPassword, me.passwordHash))) {
      return fail(c, 400, 'wrong_password', 'Your current password is incorrect.');
    }
    await db.batch([
      db
        .update(users)
        .set({ passwordHash: await hashPassword(newPassword), mustChangePassword: false })
        .where(eq(users.id, me.id)),
      auditInsert(db, {
        actorUserId: me.id,
        action: 'user.password_change',
        entity: 'user',
        entityId: me.id,
      }),
    ]);
    return c.json({ ok: true });
  });

export const authRoutes = new Hono<AppEnv>()
  .post('/signup', zValidator('json', signupSchema, invalidInput), async (c) => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, input.email)).get();
    if (existing) return fail(c, 409, 'email_taken', 'That email already has an account or request.');
    if (await db.select({ id: users.id }).from(users).where(eq(users.username, input.username)).get()) {
      return fail(c, 409, 'username_taken', 'That username is taken. Pick another.');
    }

    const id = crypto.randomUUID();
    await db.batch([
      db.insert(users).values({
        id,
        firstName: input.firstName,
        lastName: input.lastName,
        email: input.email,
        username: input.username,
        passwordHash: await hashPassword(input.password),
        status: 'pending',
        createdAt: nowIso(),
      }),
      auditInsert(db, {
        actorUserId: null,
        action: 'user.signup',
        entity: 'user',
        entityId: id,
        after: { firstName: input.firstName, lastName: input.lastName, username: input.username, email: input.email },
      }),
    ]);

    // A failed notification must not lose the request: it is on the Pending Users screen either way.
    try {
      await c.var.notifier.userRequested(input);
    } catch (err) {
      console.error('User Request notification failed', err);
    }
    return c.json({ status: 'pending' as const }, 201);
  })
  .post('/login', zValidator('json', loginSchema, invalidInput), async (c) => {
    const input = c.req.valid('json');
    const name = (input.username || input.email)!;
    const user = await c.var.db
      .select()
      .from(users)
      .where(name.includes('@') ? eq(users.email, name) : eq(users.username, name))
      .get();
    const ok = await verifyPassword(input.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok) return fail(c, 401, 'invalid_credentials', 'Username or password is incorrect.');
    if (user.status !== 'active') {
      return fail(c, 403, user.status, STATUS_MESSAGES[user.status]);
    }
    if (user.role === 'reliever' && !(await openRelief(c.var.db))) {
      return fail(c, 403, 'no_relief_shift', 'The Reliever login works only during a Relief Shift. Clock in as relieving the front desk first.');
    }
    await startSession(c, user.id);
    return c.json({
      user: {
        id: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        username: user.username,
        role: user.role,
        mustChangePassword: user.mustChangePassword,
      },
    });
  })
  .route('/', authed);
