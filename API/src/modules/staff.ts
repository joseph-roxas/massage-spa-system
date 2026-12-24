import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { and, asc, desc, eq, gte, inArray, ne, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { businessDayOf, compactSerial, dayBefore, lmtProblem, roleChangeProblem, weekFrom } from '@spa/domain';
import {
  caLedger,
  CERTIFICATE_TYPES,
  certificates,
  deductionLedger,
  employmentTerms,
  payrolls,
  sales,
  CIVIL_STATUSES,
  commissionRates,
  GENDERS,
  LEAVE_REASONS,
  payRules,
  QUALIFICATIONS,
  staff,
  RELIEF_PAY,
  STAFF_KINDS,
  THERAPIST_CLASSES,
  users,
  services,
} from '@spa/db';
import type { AuthedEnv } from '../env';
import { auditInsert } from '../lib/audit';
import { TERM_FIELDS, termFieldsOf, termsOf, type TermFields, type TermRow } from '../lib/employment';
import { mergePlan, mergeStaff } from '../lib/staff-merge';
import { fail, invalidInput } from '../lib/http';
import { nowIso } from '../lib/time';
import { basisPoints, centavos, hhmm, isoDate, notInPast, personName, voucherPrefix } from '../lib/validation';
import { requireAuth, requireCapability } from '../auth/middleware';
import { hashPassword } from '../auth/password';
import { cancelLeaveFrom, openPayout, strandedLeave } from '../lib/leave';
import { refreshDraftFor } from './payroll';
import { endAllSessions } from '../auth/session';

const manage = requireCapability('settings.manage');

// ---- Pay rules: one schema per key ----

const premium = z.object({ workedPct: z.number().min(0).max(1000), otPct: z.number().min(0).max(1000) });
const govShares = z.object({ sss: centavos, phic: centavos, pagibig: centavos });

export const PAY_RULE_SCHEMAS = {
  receptionist_shift: z
    .object({ start: hhmm, end: hhmm, mealBreakMin: z.number().int().min(0).max(240) })
    .refine((s) => s.end > s.start, 'Shift end must be after start.'),
  receptionist_rest_weekday: z.number().int().min(0).max(6),
  receptionist_premiums: z.object({
    ordinary: premium,
    restDay: premium,
    special: premium,
    specialOnRestDay: premium,
    regular: premium,
    regularOnRestDay: premium,
    regularUnworkedPct: z.number().min(0).max(1000),
  }),
  minimum_wage_daily: centavos.min(1),
  take_home_floor: centavos,
  regular_guest_rule: z.object({ visits: z.number().int().min(1).max(50), days: z.number().int().min(7).max(730) }),
  /** The code before the number on Standard Voucher cards. */
  standard_voucher: z.object({ prefix: voucherPrefix.min(1) }),
  gov_deduction_defaults: z.object({ therapist: govShares, receptionist: govShares }),
  contribution_rates: z.object({
    sss: z.object({ eeBp: basisPoints, erBp: basisPoints, mscMin: centavos, mscMax: centavos, mscStep: centavos.min(1), ecLow: centavos, ecHigh: centavos, ecHighFromMsc: centavos }),
    phic: z.object({ bp: basisPoints, floor: centavos, ceiling: centavos }),
    pagibig: z.object({ eeBp: basisPoints, eeLowBp: basisPoints, lowUpTo: centavos, erBp: basisPoints, fundSalaryMax: centavos, atMaximum: z.boolean().optional() }),
  }),
} as const;

type PayRuleKey = keyof typeof PAY_RULE_SCHEMAS;
const isPayRuleKey = (k: string): k is PayRuleKey => k in PAY_RULE_SCHEMAS;

// ---- Staff ----

/** Optional text: blank is stored as null. */
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => s || null)
    .nullable()
    .optional();

const staffFields = z.object({
  firstName: personName,
  lastName: personName,
  middleName: optText(60),
  displayName: z.string().trim().min(1).max(40),
  // Personal record. ID numbers are kept as typed; a wrong length is only a warning on screen.
  gender: z.enum(GENDERS).nullable(),
  birthdate: isoDate.nullable(),
  birthplace: optText(120),
  civilStatus: z.enum(CIVIL_STATUSES).nullable().optional(),
  religion: optText(60),
  address: optText(300),
  email: z.string().trim().email('Enter a valid email address.').max(120).or(z.literal('')).transform((s) => s || null).nullable().optional(),
  contactNumber: optText(60),
  emergencyName: optText(120),
  emergencyRelationship: optText(40),
  emergencyNumber: optText(60),
  sssNo: optText(30),
  phicNo: optText(30),
  tin: optText(30),
  pagibigNo: optText(30),
  hireDate: isoDate.nullable(),
  qualification: z.enum(QUALIFICATIONS).nullable().optional(),
  kind: z.enum(STAFF_KINDS),
  therapistClass: z.enum(THERAPIST_CLASSES).nullable(),
  isOnCall: z.boolean(),
  dailyRate: centavos.nullable(),
  /** Receptionist: the standing CA Repayment per Payroll. */
  caRepayment: centavos.optional(),
  /** The User who logs in as this staff member, so My Pay finds her Payslips. */
  userId: z.string().min(1).nullable().optional(),
  /** Outside Reliever: paid in cash when the Receptionist returns, or by weekly Payroll. */
  reliefPay: z.enum(RELIEF_PAY).nullable().optional(),
  /** Monthly salary basis for SSS, PhilHealth and Pag-IBIG brackets. */
  contributionBase: centavos.nullable().optional(),
  /** No government contributions at all. */
  notEnrolled: z.boolean().optional(),
  govSss: centavos,
  govPhic: centavos,
  govPagibig: centavos,
  active: z.boolean(),
});

type StaffFields = z.infer<typeof staffFields>;

/**
 * Rules that tie the fields together, checked on the merged record. `wasTherapist`: someone who has been a
 * Therapist keeps their Qualification on record in another role (ADR 0011).
 */
function staffProblem(s: StaffFields, wasTherapist = false): string | null {
  if (s.kind === 'therapist' && !s.therapistClass) return 'Pick Regular Therapist or LMT.';
  if (s.kind === 'therapist') {
    const lmt = lmtProblem(s.therapistClass, s.qualification ?? null);
    if (lmt) return lmt;
  }
  if (s.kind === 'receptionist' && s.qualification && !wasTherapist) return 'A receptionist has no therapist qualification.';
  if (s.kind === 'receptionist' && s.therapistClass) return 'A receptionist has no therapist class.';
  if (s.kind === 'receptionist' && s.isOnCall) return 'Only therapists can be on-call.';
  if (s.kind === 'receptionist' && s.dailyRate == null) return 'A receptionist needs a daily rate.';
  if (s.kind === 'reliever') {
    if (s.therapistClass || s.qualification || s.isOnCall || s.dailyRate != null) return 'An Outside Reliever is paid the Minimum Wage Rate and has no therapist class.';
    if (s.contributionBase != null || s.govSss + s.govPhic + s.govPagibig > 0) return 'Outside Relievers have no government deductions.';
    if (!s.reliefPay) return 'Say when the Outside Reliever is paid.';
  }
  if (s.kind !== 'reliever' && s.reliefPay) return 'Only an Outside Reliever has a relief pay schedule.';
  if (s.isOnCall && s.contributionBase != null) return 'On-call therapists have no government contributions.';
  if (s.isOnCall && s.govSss + s.govPhic + s.govPagibig > 0) {
    return 'On-call therapists have no government deductions.';
  }
  return null;
}

/** New staff need surname, first name, gender, birthdate and hire date (an Outside Reliever only a name); everything else is optional. */
const newStaff = staffFields.partial({
  gender: true,
  birthdate: true,
  hireDate: true,
  isOnCall: true,
  dailyRate: true,
  therapistClass: true,
  govSss: true,
  govPhic: true,
  govPagibig: true,
  active: true,
});

/** A login can belong to one staff member only, and must be an active Receptionist login. */
async function userLinkProblem(db: DrizzleD1Database, userId: string | null | undefined, staffId: string | null): Promise<string | null> {
  if (!userId) return null;
  const user = await db.select({ role: users.role, status: users.status }).from(users).where(eq(users.id, userId)).get();
  if (!user || user.status !== 'active' || user.role !== 'receptionist') return 'Pick an active Receptionist login.';
  const taken = await db
    .select({ id: staff.id })
    .from(staff)
    .where(and(eq(staff.userId, userId), staffId ? ne(staff.id, staffId) : undefined))
    .get();
  return taken ? 'That login already belongs to another staff member.' : null;
}

const pinBody = z.object({ pin: z.string().regex(/^\d{4}$/, 'The PIN must be exactly 4 digits.') });

/** Every column except the PIN hash. */
const staffColumns = {
  id: staff.id,
  firstName: staff.firstName,
  lastName: staff.lastName,
  middleName: staff.middleName,
  displayName: staff.displayName,
  gender: staff.gender,
  birthdate: staff.birthdate,
  birthplace: staff.birthplace,
  civilStatus: staff.civilStatus,
  religion: staff.religion,
  address: staff.address,
  email: staff.email,
  contactNumber: staff.contactNumber,
  emergencyName: staff.emergencyName,
  emergencyRelationship: staff.emergencyRelationship,
  emergencyNumber: staff.emergencyNumber,
  sssNo: staff.sssNo,
  phicNo: staff.phicNo,
  tin: staff.tin,
  pagibigNo: staff.pagibigNo,
  hireDate: staff.hireDate,
  resignedOn: staff.resignedOn,
  leaveReason: staff.leaveReason,
  leaveNote: staff.leaveNote,
  qualification: staff.qualification,
  kind: staff.kind,
  therapistClass: staff.therapistClass,
  isOnCall: staff.isOnCall,
  dailyRate: staff.dailyRate,
  reliefPay: staff.reliefPay,
  caRepayment: staff.caRepayment,
  contributionBase: staff.contributionBase,
  notEnrolled: staff.notEnrolled,
  govSss: staff.govSss,
  govPhic: staff.govPhic,
  govPagibig: staff.govPagibig,
  userId: staff.userId,
  active: staff.active,
  createdAt: staff.createdAt,
  pinHash: staff.pinHash,
};

function withoutPin<T extends { pinHash: string | null }>({ pinHash, ...rest }: T) {
  return { ...rest, hasPin: pinHash !== null };
}

const certificateFields = z.object({
  type: z.enum(CERTIFICATE_TYPES),
  number: optText(60),
  issuedOn: isoDate.nullable().optional(),
  expiresOn: isoDate.nullable().optional(),
  /** A link to the scanned certificate: an image or a PDF, e.g. on Google Drive. */
  scanUrl: z
    .string()
    .trim()
    .max(500)
    .regex(/^https:\/\/\S+$/, 'Paste a link that starts with https://.')
    .or(z.literal(''))
    .transform((s) => s || null)
    .nullable()
    .optional(),
});

const newRate = z.object({
  therapistClass: z.enum(THERAPIST_CLASSES),
  normalBp: basisPoints,
  holidayBp: basisPoints,
  effectiveFrom: notInPast('Effective date'),
});

const roleBody = z.object({
  kind: z.enum(STAFF_KINDS),
  from: isoDate,
  therapistClass: z.enum(THERAPIST_CLASSES).nullable().optional(),
  isOnCall: z.boolean().optional(),
  reliefPay: z.enum(RELIEF_PAY).nullable().optional(),
  dailyRate: centavos.nullable().optional(),
  caRepayment: centavos.optional(),
  contributionBase: centavos.nullable().optional(),
  notEnrolled: z.boolean().optional(),
  govSss: centavos.optional(),
  govPhic: centavos.optional(),
  govPagibig: centavos.optional(),
  note: z.string().trim().max(200).optional(),
});

const leaveBody = z.object({
  reason: z.enum(LEAVE_REASONS),
  /** The last day worked. */
  lastDay: isoDate,
  note: optText(500),
});

const mergeBody = z.object({ otherId: z.string().min(1), from: isoDate });

const roleName = (k: TermRow['kind']) => (k === 'therapist' ? 'Therapist' : k === 'receptionist' ? 'Receptionist' : 'Outside Reliever');
const wasTherapist = (terms: readonly TermRow[]) => terms.some((t) => t.kind === 'therapist');
/** Unused leave was worked out from their role and last day, so neither changes while it waits on a draft. */
const payoutFirst = (name: string) => `${name}’s unused leave is on a Payroll not approved yet. Take it off on the Leave page first, then pay it again after this change.`;
const dayAfter = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const termOut = ({ createdBy: _b, ...t }: TermRow) => t;

type TermSource = Pick<TermFields, 'kind' | 'therapistClass' | 'isOnCall' | 'dailyRate' | 'govSss' | 'govPhic' | 'govPagibig'> & Partial<TermFields>;

function firstTerm(staffId: string, s: TermSource, startsOn: string, now: string, userId: string) {
  const fields: TermFields = { ...s, reliefPay: s.reliefPay ?? null, caRepayment: s.caRepayment ?? 50_000, contributionBase: s.contributionBase ?? null, notEnrolled: s.notEnrolled ?? false };
  return { id: crypto.randomUUID(), staffId, startsOn, endsOn: null, ...termFieldsOf(fields), note: null, createdAt: now, createdBy: userId };
}

/** The start of an approved or released Payroll of this kind whose week reaches `from` or later, if any: its figures can't change. */
async function paidFrom(db: DrizzleD1Database, staffId: string, kind: TermRow['kind'], from: string): Promise<string | null> {
  const fixed = await db
    .select({ weekStart: payrolls.weekStart })
    .from(payrolls)
    .where(and(eq(payrolls.staffId, staffId), eq(payrolls.kind, kind), ne(payrolls.status, 'draft')))
    .orderBy(desc(payrolls.weekStart));
  return fixed.find((p) => weekFrom(p.weekStart).end >= from)?.weekStart ?? null;
}

async function mergePair(db: DrizzleD1Database, keepsId: string, goesId: string) {
  const rows = await db.select().from(staff).where(inArray(staff.id, [keepsId, goesId]));
  const keeps = rows.find((r) => r.id === keepsId);
  const goes = rows.find((r) => r.id === goesId);
  return keeps && goes ? { keeps, goes } : null;
}

export const staffRoutes = new Hono<AuthedEnv>()
  .use(requireAuth, manage)
  .get('/staff', async (c) => {
    const [rows, certs, terms] = await Promise.all([
      c.var.db.select(staffColumns).from(staff).orderBy(asc(staff.kind), asc(staff.displayName)),
      c.var.db.select().from(certificates).orderBy(asc(certificates.expiresOn)),
      c.var.db.select().from(employmentTerms).orderBy(desc(employmentTerms.startsOn)),
    ]);
    return c.json({
      staff: rows.map((r) => ({
        ...withoutPin(r),
        certificates: certs.filter((x) => x.staffId === r.id),
        /** Employment History, newest first. */
        terms: terms.filter((t) => t.staffId === r.id).map(termOut),
      })),
    });
  })
  .post('/staff', zValidator('json', newStaff, invalidInput), async (c) => {
    const input = c.req.valid('json');
    const db = c.var.db;
    if (input.kind !== 'reliever' && (!input.gender || !input.birthdate || !input.hireDate)) {
      return fail(c, 400, 'invalid_staff', 'Give the gender, birthdate and hire date.');
    }
    const isOnCall = input.isOnCall ?? false;
    // Government Deductions default from Settings unless given (and are always zero when on-call).
    const defaultsRow = await db.select().from(payRules).where(eq(payRules.key, 'gov_deduction_defaults')).get();
    const none = { sss: 0, phic: 0, pagibig: 0 };
    const defaults = defaultsRow && input.kind !== 'reliever' ? PAY_RULE_SCHEMAS.gov_deduction_defaults.parse(JSON.parse(defaultsRow.valueJson))[input.kind] : none;
    const record: StaffFields = {
      ...input,
      gender: input.gender ?? null,
      birthdate: input.birthdate ?? null,
      hireDate: input.hireDate ?? null,
      therapistClass: input.therapistClass ?? null,
      qualification: input.qualification ?? null,
      isOnCall,
      dailyRate: input.dailyRate ?? null,
      govSss: input.govSss ?? (isOnCall ? 0 : defaults.sss),
      govPhic: input.govPhic ?? (isOnCall ? 0 : defaults.phic),
      govPagibig: input.govPagibig ?? (isOnCall ? 0 : defaults.pagibig),
      active: input.active ?? true,
    };
    const problem = staffProblem(record) ?? (await userLinkProblem(db, record.userId, null));
    if (problem) return fail(c, 400, 'invalid_staff', problem);
    const id = crypto.randomUUID();
    const now = nowIso();
    await db.batch([
      db.insert(staff).values({ id, ...record, createdAt: now }),
      db.insert(employmentTerms).values(firstTerm(id, record, record.hireDate ?? businessDayOf(new Date()), now, c.var.user.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'staff.create', entity: 'staff', entityId: id, after: record }),
    ]);
    return c.json({ id }, 201);
  })
  .patch('/staff/:id', zValidator('json', staffFields.omit({ kind: true, active: true }).partial(), invalidInput), async (c) => {
    const db = c.var.db;
    const id = c.req.param('id');
    const before = await db.select().from(staff).where(eq(staff.id, id)).get();
    if (!before) return fail(c, 404, 'not_found', 'Staff member not found.');
    const changes = c.req.valid('json');
    const terms = await termsOf(db, before);
    // The login is checked only when it changes: someone who left keeps the login they had, though it is disabled.
    const loginChanged = changes.userId !== undefined && changes.userId !== before.userId;
    const problem = staffProblem({ ...before, ...changes }, wasTherapist(terms)) ?? (loginChanged ? await userLinkProblem(db, changes.userId, id) : null);
    if (problem) return fail(c, 400, 'invalid_staff', problem);
    // Pay terms edited here are the current role's: its term changes with the record.
    const termChanges = Object.fromEntries(Object.entries(changes).filter(([k]) => (TERM_FIELDS as readonly string[]).includes(k)));
    const current = terms.at(-1)!;
    await db.batch([
      db.update(staff).set(changes).where(eq(staff.id, id)),
      ...(Object.keys(termChanges).length && !current.id.startsWith('current:') ? [db.update(employmentTerms).set(termChanges).where(eq(employmentTerms.id, current.id))] : []),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'staff.update', entity: 'staff', entityId: id, before: withoutPin(before), after: changes }),
    ]);
    return c.json({ ok: true });
  })
  // ---- Leaving ----

  /**
   * Deactivate someone who has left, with why and their last day, and disable their login. Sent again for someone
   * already inactive, it corrects those details.
   */
  .post('/staff/:id/leave', zValidator('json', leaveBody, invalidInput), async (c) => {
    const db = c.var.db;
    const person = await db.select().from(staff).where(eq(staff.id, c.req.param('id'))).get();
    if (!person) return fail(c, 404, 'not_found', 'Staff member not found.');
    const { reason, lastDay, note } = c.req.valid('json');
    if (lastDay > businessDayOf(new Date())) return fail(c, 400, 'invalid_date', 'The last day worked can’t be in the future. Deactivate them once they have left.');
    if (person.hireDate && lastDay < person.hireDate) return fail(c, 400, 'invalid_date', 'The last day worked is before the hire date.');
    const role = (await termsOf(db, person)).at(-1)!;
    if (!role.id.startsWith('current:') && lastDay < role.startsOn) return fail(c, 400, 'invalid_date', `The last day worked is before their current role started (${role.startsOn}). Undo that role change first, or pick a later day.`);
    if (person.userId === c.var.user.id) return fail(c, 409, 'self', 'You cannot deactivate your own record.');
    const login = person.active && person.userId ? await db.select({ id: users.id, status: users.status }).from(users).where(eq(users.id, person.userId)).get() : undefined;
    const after = { active: false, resignedOn: lastDay, leaveReason: reason, leaveNote: note ?? null };
    const disabling = login?.status === 'active';
    if (!person.active && lastDay !== person.resignedOn && (await openPayout(db, person.id))) return fail(c, 409, 'leave_payout', payoutFirst(person.displayName));
    // Leave after the last day goes; what they earned and didn't use shows under Leave, pro-rated.
    const leave = await cancelLeaveFrom(db, person.id, dayAfter(lastDay), c.var.user.id, 'After the last day worked');
    await db.batch([
      db.update(staff).set(after).where(eq(staff.id, person.id)),
      auditInsert(db, {
        actorUserId: c.var.user.id,
        action: person.active ? 'staff.leave' : 'staff.leave_edit',
        entity: 'staff',
        entityId: person.id,
        before: { active: person.active, resignedOn: person.resignedOn, leaveReason: person.leaveReason, leaveNote: person.leaveNote },
        after,
      }),
      ...(disabling
        ? [
            db.update(users).set({ status: 'disabled' }).where(eq(users.id, login.id)),
            endAllSessions(db, login.id),
            auditInsert(db, { actorUserId: c.var.user.id, action: 'user.disable', entity: 'user', entityId: login.id, before: { status: 'active' }, after: { status: 'disabled' } }),
          ]
        : []),
      ...leave.statements,
    ]);
    for (const week of leave.weeks) await refreshDraftFor(db, person.id, week, c.var.user.id);
    return c.json({ ok: true, loginDisabled: disabling });
  })

  /** Back at work: the leaving details are cleared (the audit log keeps them). Their login stays disabled until enabled under Users. */
  .post('/staff/:id/reactivate', async (c) => {
    const db = c.var.db;
    const person = await db.select().from(staff).where(eq(staff.id, c.req.param('id'))).get();
    if (!person) return fail(c, 404, 'not_found', 'Staff member not found.');
    if (person.active) return fail(c, 409, 'active', `${person.displayName} is already active.`);
    if (await openPayout(db, person.id)) return fail(c, 409, 'leave_payout', payoutFirst(person.displayName));
    const after = { active: true, resignedOn: null, leaveReason: null, leaveNote: null };
    await db.batch([
      db.update(staff).set(after).where(eq(staff.id, person.id)),
      auditInsert(db, {
        actorUserId: c.var.user.id,
        action: 'staff.reactivate',
        entity: 'staff',
        entityId: person.id,
        before: { active: false, resignedOn: person.resignedOn, leaveReason: person.leaveReason, leaveNote: person.leaveNote },
        after,
      }),
    ]);
    return c.json({ ok: true });
  })

  // ---- Employment History (ADR 0011) ----

  /** The roles held, newest first, and what is still owed from earlier roles. */
  .get('/staff/:id/history', async (c) => {
    const db = c.var.db;
    const person = await db.select().from(staff).where(eq(staff.id, c.req.param('id'))).get();
    if (!person) return fail(c, 404, 'not_found', 'Staff member not found.');
    const [terms, owed, ca] = await Promise.all([
      termsOf(db, person),
      db
        .select({ n: sql<number>`coalesce(sum(case when ${deductionLedger.entry} in ('opening', 'deferred') then ${deductionLedger.amount} else -${deductionLedger.amount} end), 0)` })
        .from(deductionLedger)
        .where(eq(deductionLedger.staffId, person.id))
        .get(),
      db
        .select({ n: sql<number>`coalesce(sum(case when ${caLedger.entry} in ('repayment', 'write_off') then -${caLedger.amount} else ${caLedger.amount} end), 0)` })
        .from(caLedger)
        .where(eq(caLedger.staffId, person.id))
        .get(),
    ]);
    return c.json({
      terms: terms.filter((t) => !t.id.startsWith('current:')).map(termOut).reverse(),
      hireDate: person.hireDate,
      /** Deferred Deductions still owed, e.g. from Therapist time before a role change; never taken from another role's pay automatically. */
      deferredDeductions: Math.max(0, Number(owed?.n ?? 0)),
      caBalance: Number(ca?.n ?? 0),
    });
  })

  /** Change role: the current term ends the day before `from` and a new one starts on it, with its own pay terms. */
  .post('/staff/:id/role', zValidator('json', roleBody, invalidInput), async (c) => {
    const db = c.var.db;
    const person = await db.select().from(staff).where(eq(staff.id, c.req.param('id'))).get();
    if (!person) return fail(c, 404, 'not_found', 'Staff member not found.');
    if (!person.active) return fail(c, 409, 'inactive', `${person.displayName} is not active. Reactivate them first.`);
    const input = c.req.valid('json');
    const terms = await termsOf(db, person);
    const current = terms.at(-1)!;
    const today = businessDayOf(new Date());
    const timing = roleChangeProblem(current, { kind: input.kind, from: input.from, today });
    if (timing) return fail(c, 409, 'invalid_change', timing);
    const fields: TermFields = {
      kind: input.kind,
      therapistClass: input.kind === 'therapist' ? (input.therapistClass ?? null) : null,
      isOnCall: input.kind === 'therapist' ? (input.isOnCall ?? false) : false,
      reliefPay: input.kind === 'reliever' ? (input.reliefPay ?? null) : null,
      dailyRate: input.kind === 'receptionist' ? (input.dailyRate ?? null) : null,
      caRepayment: input.caRepayment ?? person.caRepayment,
      contributionBase: input.kind === 'reliever' ? null : input.contributionBase !== undefined ? input.contributionBase : person.contributionBase,
      notEnrolled: input.notEnrolled ?? person.notEnrolled,
      govSss: input.kind === 'reliever' ? 0 : (input.govSss ?? person.govSss),
      govPhic: input.kind === 'reliever' ? 0 : (input.govPhic ?? person.govPhic),
      govPagibig: input.kind === 'reliever' ? 0 : (input.govPagibig ?? person.govPagibig),
    };
    const problem = staffProblem({ ...person, ...fields }, wasTherapist(terms) || current.kind === 'therapist');
    if (problem) return fail(c, 400, 'invalid_staff', problem);
    const paid = await paidFrom(db, person.id, current.kind, input.from);
    if (paid) return fail(c, 409, 'payroll_fixed', `The ${roleName(current.kind)} Payroll for the week of ${paid} is already approved, and it covers ${input.from}. Pick a later date, or send that Payroll back to draft first.`);
    if (current.kind === 'therapist') {
      const served = await db.select({ day: sales.businessDay }).from(sales).where(and(eq(sales.therapistId, person.id), gte(sales.businessDay, input.from))).orderBy(asc(sales.businessDay)).get();
      if (served) return fail(c, 409, 'has_services', `${person.displayName} has services as a Therapist on ${served.day}. Pick a date after it.`);
    }
    if (await openPayout(db, person.id)) return fail(c, 409, 'leave_payout', payoutFirst(person.displayName));
    const stranded = await strandedLeave(db, person.id, input.from);
    if (stranded) return fail(c, 409, 'leave_unpaid', `${person.displayName}’s paid leave on ${stranded.day} is still to be paid on the Receptionist Payroll for the week of ${stranded.payWeekStart}. Pick a date after that week starts.`);
    const leave = await cancelLeaveFrom(db, person.id, input.from, c.var.user.id, 'Changed role');
    const now = nowIso();
    const id = crypto.randomUUID();
    // Someone from before Employment History gets their first term written down now.
    const closeCurrent = current.id.startsWith('current:')
      ? db.insert(employmentTerms).values({ ...firstTerm(person.id, person, [person.hireDate ?? person.createdAt.slice(0, 10), dayBefore(input.from)].sort()[0]!, now, c.var.user.id), endsOn: dayBefore(input.from) })
      : db.update(employmentTerms).set({ endsOn: dayBefore(input.from) }).where(eq(employmentTerms.id, current.id));
    await db.batch([
      closeCurrent as BatchItem<'sqlite'>,
      db.insert(employmentTerms).values({ id, staffId: person.id, startsOn: input.from, endsOn: null, ...fields, note: input.note || null, createdAt: now, createdBy: c.var.user.id }),
      db.update(staff).set(fields).where(eq(staff.id, person.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'staff.role_change', entity: 'staff', entityId: person.id, before: termFieldsOf(person), after: { from: input.from, ...fields, note: input.note || null } }),
      ...leave.statements,
    ]);
    for (const week of leave.weeks) await refreshDraftFor(db, person.id, week, c.var.user.id);
    return c.json({ id }, 201);
  })

  /** Undo the latest role change while no approved Payroll has used it; the role before it carries on. */
  .delete('/staff/:id/role', async (c) => {
    const db = c.var.db;
    const person = await db.select().from(staff).where(eq(staff.id, c.req.param('id'))).get();
    if (!person) return fail(c, 404, 'not_found', 'Staff member not found.');
    const terms = (await termsOf(db, person)).filter((t) => !t.id.startsWith('current:'));
    const latest = terms.at(-1);
    const previous = terms.at(-2);
    if (!latest || !previous) return fail(c, 409, 'nothing_to_undo', 'There is no role change to undo.');
    const paid = await paidFrom(db, person.id, latest.kind, latest.startsOn);
    if (paid) return fail(c, 409, 'payroll_fixed', `The ${roleName(latest.kind)} Payroll for the week of ${paid} is already approved. Send it back to draft first.`);
    if (await openPayout(db, person.id)) return fail(c, 409, 'leave_payout', payoutFirst(person.displayName));
    await db.batch([
      db.delete(employmentTerms).where(eq(employmentTerms.id, latest.id)),
      db.update(employmentTerms).set({ endsOn: null }).where(eq(employmentTerms.id, previous.id)),
      db.update(staff).set(termFieldsOf(previous)).where(eq(staff.id, person.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'staff.role_change_undo', entity: 'staff', entityId: person.id, before: termOut(latest), after: termOut(previous) }),
    ]);
    return c.json({ ok: true });
  })

  /** What merging another record of the same person into this one would move, and anything that stops it. */
  .get('/staff/:id/merge', zValidator('query', mergeBody, invalidInput), async (c) => {
    const pair = await mergePair(c.var.db, c.req.param('id'), c.req.valid('query').otherId);
    if (!pair) return fail(c, 404, 'not_found', 'Staff member not found.');
    const { keep: _k, drop: _d, ...plan } = await mergePlan(c.env.DB, c.var.db, pair.keeps, pair.goes, c.req.valid('query').from);
    return c.json(plan);
  })

  /**
   * Merge two records of one person (ADR 0011): this one (the older role) keeps its id and everything of the
   * other moves onto it; the other's role starts on `from`. Only ids change, never an amount.
   */
  .post('/staff/:id/merge', zValidator('json', mergeBody, invalidInput), async (c) => {
    const { otherId, from } = c.req.valid('json');
    const pair = await mergePair(c.var.db, c.req.param('id'), otherId);
    if (!pair) return fail(c, 404, 'not_found', 'Staff member not found.');
    const plan = await mergePlan(c.env.DB, c.var.db, pair.keeps, pair.goes, from);
    if (plan.problems.length || !plan.keep || !plan.drop) return c.json({ error: 'cannot_merge', message: plan.problems.join(' '), problems: plan.problems }, 409);
    await mergeStaff(c.env.DB, c.var.db, pair.keeps, pair.goes, from, c.var.user.id, { keep: plan.keep, drop: plan.drop, moves: plan.moves });
    return c.json({ ok: true, terms: plan.terms });
  })

  // ---- Certificates ----
  .post('/staff/:id/certificates', zValidator('json', certificateFields, invalidInput), async (c) => {
    const db = c.var.db;
    const person = await db.select({ id: staff.id, kind: staff.kind }).from(staff).where(eq(staff.id, c.req.param('id'))).get();
    if (!person) return fail(c, 404, 'not_found', 'Staff member not found.');
    if (person.kind !== 'therapist') return fail(c, 400, 'not_therapist', 'Certificates are for therapists.');
    const input = c.req.valid('json');
    if (input.issuedOn && input.expiresOn && input.expiresOn < input.issuedOn) return fail(c, 400, 'bad_dates', 'It cannot expire before it was issued.');
    const id = crypto.randomUUID();
    const row = { id, staffId: person.id, ...input, number: input.number ?? null, issuedOn: input.issuedOn ?? null, expiresOn: input.expiresOn ?? null, scanUrl: input.scanUrl ?? null };
    await db.batch([
      db.insert(certificates).values({ ...row, createdAt: nowIso(), createdBy: c.var.user.id }),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'certificate.add', entity: 'staff', entityId: person.id, after: row }),
    ]);
    return c.json({ id }, 201);
  })
  .patch('/certificates/:id', zValidator('json', certificateFields.partial(), invalidInput), async (c) => {
    const db = c.var.db;
    const before = await db.select().from(certificates).where(eq(certificates.id, c.req.param('id'))).get();
    if (!before) return fail(c, 404, 'not_found', 'Certificate not found.');
    const changes = c.req.valid('json');
    const after = { ...before, ...changes };
    if (after.issuedOn && after.expiresOn && after.expiresOn < after.issuedOn) return fail(c, 400, 'bad_dates', 'It cannot expire before it was issued.');
    await db.batch([
      db.update(certificates).set(changes).where(eq(certificates.id, before.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'certificate.update', entity: 'staff', entityId: before.staffId, before, after: changes }),
    ]);
    return c.json({ ok: true });
  })
  .delete('/certificates/:id', async (c) => {
    const db = c.var.db;
    const before = await db.select().from(certificates).where(eq(certificates.id, c.req.param('id'))).get();
    if (!before) return fail(c, 404, 'not_found', 'Certificate not found.');
    await db.batch([
      db.delete(certificates).where(eq(certificates.id, before.id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'certificate.delete', entity: 'staff', entityId: before.staffId, before }),
    ]);
    return c.json({ ok: true });
  })

  .post('/staff/:id/pin', zValidator('json', pinBody, invalidInput), async (c) => {
    const db = c.var.db;
    const id = c.req.param('id');
    const person = await db.select({ id: staff.id }).from(staff).where(eq(staff.id, id)).get();
    if (!person) return fail(c, 404, 'not_found', 'Staff member not found.');
    await db.batch([
      db.update(staff).set({ pinHash: await hashPassword(c.req.valid('json').pin) }).where(eq(staff.id, id)),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'staff.pin_set', entity: 'staff', entityId: id }),
    ]);
    return c.json({ ok: true });
  })

  // ---- Commission rates ----
  .get('/commission-rates', async (c) => {
    const rows = await c.var.db
      .select()
      .from(commissionRates)
      .orderBy(asc(commissionRates.therapistClass), asc(commissionRates.effectiveFrom));
    return c.json({ commissionRates: rows });
  })
  .post('/commission-rates', zValidator('json', newRate, invalidInput), async (c) => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const id = crypto.randomUUID();
    const clash = await db
      .select({ id: commissionRates.id, effectiveFrom: commissionRates.effectiveFrom })
      .from(commissionRates)
      .where(eq(commissionRates.therapistClass, input.therapistClass))
      .all();
    if (clash.some((r) => r.effectiveFrom === input.effectiveFrom)) {
      return fail(c, 409, 'date_taken', 'A rate for this class already starts on that date.');
    }
    await db.batch([
      db.insert(commissionRates).values({ id, ...input, createdAt: nowIso(), createdBy: c.var.user.id }),
      auditInsert(db, { actorUserId: c.var.user.id, action: 'commission_rate.add', entity: 'commission_rate', entityId: id, after: input }),
    ]);
    return c.json({ id }, 201);
  })

  // ---- Pay rules ----
  .get('/pay-rules', async (c) => {
    const rows = await c.var.db.select().from(payRules).all();
    return c.json({ payRules: Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.valueJson) as unknown])) });
  })
  .put('/pay-rules/:key', zValidator('json', z.object({ value: z.unknown() }), invalidInput), async (c) => {
    const key = c.req.param('key');
    if (!isPayRuleKey(key)) return fail(c, 404, 'not_found', 'Unknown pay rule.');
    const parsed = PAY_RULE_SCHEMAS[key].safeParse(c.req.valid('json').value);
    if (!parsed.success) {
      return c.json({ error: 'invalid_input', message: 'That value is not valid.', issues: parsed.error.issues }, 400);
    }
    const db = c.var.db;
    if (key === 'standard_voucher') {
      const { prefix } = parsed.data as { prefix: string };
      const clash = (await db.select({ name: services.name, prefix: services.voucherPrefix }).from(services)).find((s) => s.prefix && compactSerial(s.prefix) === compactSerial(prefix));
      if (clash) return fail(c, 409, 'code_taken', `${clash.name} cards already use that code.`);
    }
    const before = await db.select().from(payRules).where(eq(payRules.key, key)).get();
    const valueJson = JSON.stringify(parsed.data);
    const now = nowIso();
    await db.batch([
      db
        .insert(payRules)
        .values({ key, valueJson, updatedAt: now, updatedBy: c.var.user.id })
        .onConflictDoUpdate({ target: payRules.key, set: { valueJson, updatedAt: now, updatedBy: c.var.user.id } }),
      auditInsert(db, {
        actorUserId: c.var.user.id,
        action: 'pay_rule.update',
        entity: 'pay_rule',
        entityId: key,
        before: before ? JSON.parse(before.valueJson) : undefined,
        after: parsed.data,
      }),
    ]);
    return c.json({ ok: true });
  });
