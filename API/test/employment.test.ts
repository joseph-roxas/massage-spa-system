import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { businessDayOf, lastCompletedPayWeek, manilaInstant, weekFrom, type PayWeek } from '@spa/domain';
import { STAFF_REFS } from '../src/lib/staff-merge';
import { loggedIn, PERSON, type Client } from './helpers';

// Employment History (ADR 0011): one Staff record per person, whatever their role.

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** The last finished Receptionist week (Sun–Sat); the role changes on its Monday, so both weeks around it have ended. */
const recWeek = (): PayWeek => lastCompletedPayWeek(businessDayOf(new Date()));
const changeDay = () => addDays(recWeek().start, 1);
/** The Therapist week (Mon–Sun) ending on the Receptionist week's Sunday. */
const lastTherapistWeek = (): PayWeek => weekFrom(addDays(recWeek().start, -6));

let n = 0;
async function newStaff(admin: Client, fields: Record<string, unknown>): Promise<string> {
  const name = `Emp${++n}`;
  const res = await admin.post('/settings/staff', { ...PERSON, firstName: name, lastName: 'Sample', displayName: name, ...fields });
  expect(res.status).toBe(201);
  return (await json<{ id: string }>(res)).id;
}

async function sold(day: string, therapistId: string, commission: number) {
  const now = new Date().toISOString();
  const booking = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO business_days (date, opened_at, closed_at) VALUES (?, ?, ?)`).bind(day, now, now),
    env.DB.prepare(`INSERT INTO bookings (id, business_day, kind, status, service_id, duration_min, created_at) VALUES (?, ?, 'walk_in', 'done', 'swedish-60', 60, ?)`).bind(booking, day, now),
    env.DB.prepare(
      `INSERT INTO sales (id, booking_id, business_day, status, service_id, therapist_id, regular_price, discount_type, service_amount, amount_due, commission_bp, commission_amount, created_at)
       VALUES (?, ?, ?, 'paid', 'swedish-60', ?, 50000, 'none', 50000, 50000, 3000, ?, ?)`,
    ).bind(crypto.randomUUID(), booking, day, therapistId, commission, now),
  ]);
}

async function punched(staffId: string, day: string, inAt = '14:00', outAt = '23:00', relief = false) {
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO business_days (date, opened_at, closed_at) VALUES (?, ?, ?)`).bind(day, now, now),
    env.DB.prepare(`INSERT INTO dtr (id, staff_id, business_day, clock_in, clock_out, source, is_relief, created_at) VALUES (?, ?, ?, ?, ?, 'manual', ?, ?)`).bind(
      crypto.randomUUID(),
      staffId,
      day,
      manilaInstant(day, inAt).toISOString(),
      manilaInstant(day, outAt).toISOString(),
      relief ? 1 : 0,
      now,
    ),
  ]);
}

type Payroll = { id: string; staffId: string; kind: string; status: string; gross: number; net: number; basic: number; govSss: number; govPhic: number; govPagibig: number };
const payrollsOf = async (staffId: string) =>
  (await env.DB.prepare(`SELECT id, week_start AS weekStart, kind, status, gross, net, basic, gov_sss AS govSss, breakdown_json AS breakdownJson FROM payrolls WHERE staff_id = ? ORDER BY week_start`).bind(staffId).all<Payroll & { weekStart: string; breakdownJson: string }>()).results;

beforeEach(async () => {
  const from = addDays(lastTherapistWeek().start, -7);
  await env.DB.batch([
    env.DB.prepare(`UPDATE pay_rules SET value_json = '0' WHERE key = 'take_home_floor'`),
    env.DB.prepare(`UPDATE pay_rules SET value_json = '"2020-01-05"' WHERE key = 'go_live_date'`),
    env.DB.prepare(`DELETE FROM holidays WHERE date >= ?`).bind(from),
    env.DB.prepare(`DELETE FROM deduction_refunds`),
    env.DB.prepare(`DELETE FROM ca_ledger`),
    env.DB.prepare(`DELETE FROM deduction_ledger`),
    env.DB.prepare(`DELETE FROM unpaid_days`),
    env.DB.prepare(`DELETE FROM payroll_releases`),
    env.DB.prepare(`DELETE FROM payroll_adjustments`),
    env.DB.prepare(`DELETE FROM payrolls`),
    env.DB.prepare(`DELETE FROM bonuses`),
    env.DB.prepare(`DELETE FROM payments`),
    env.DB.prepare(`DELETE FROM sales`),
    env.DB.prepare(`DELETE FROM bookings`),
    env.DB.prepare(`DELETE FROM dtr`),
    env.DB.prepare(`DELETE FROM business_days`),
  ]);
});

describe('Change role', () => {
  it('ends the Therapist role the day before and pays each day under one role only', async () => {
    const admin = await loggedIn('super_admin');
    const t = await newStaff(admin, { kind: 'therapist', therapistClass: 'regular' });
    const tw = lastTherapistWeek();
    const sunday = recWeek().start;
    const monday = changeDay();
    await sold(tw.start, t, 15000);
    await sold(sunday, t, 12000);
    await punched(t, tw.start);
    await punched(t, sunday);
    await punched(t, monday);

    const res = await admin.post(`/settings/staff/${t}/role`, { kind: 'receptionist', from: monday, dailyRate: 60000, note: 'Moved to the front desk' });
    expect(res.status).toBe(201);
    const { staff } = await json<{ staff: { id: string; kind: string; therapistClass: string | null; dailyRate: number; terms: { kind: string; startsOn: string; endsOn: string | null }[] }[] }>(await admin.get('/settings/staff'));
    const me = staff.find((s) => s.id === t)!;
    expect(me).toMatchObject({ kind: 'receptionist', therapistClass: null, dailyRate: 60000 });
    expect(me.terms.map((x) => [x.kind, x.endsOn])).toEqual([
      ['receptionist', null],
      ['therapist', sunday],
    ]);

    // The Therapist week up to Sunday has both days of Commission.
    expect((await admin.post(`/payroll/weeks/${tw.start}/generate`, { kind: 'therapist' })).status).toBe(200);
    // The Receptionist week starting that Sunday pays from Monday: Sunday was Therapist time.
    expect((await admin.post(`/payroll/weeks/${recWeek().start}/generate`, { kind: 'receptionist' })).status).toBe(200);
    const rows = await payrollsOf(t);
    expect(rows.map((r) => [r.weekStart, r.kind])).toEqual([
      [tw.start, 'therapist'],
      [recWeek().start, 'receptionist'],
    ]);
    expect(rows[0]!.gross).toBe(27000);
    const days = JSON.parse(rows[1]!.breakdownJson) as { date: string; worked: boolean; basic: number; unpaidReason?: string }[];
    expect(days.find((d) => d.date === sunday)).toMatchObject({ worked: false, basic: 0 });
    expect(days.find((d) => d.date === monday)).toMatchObject({ worked: true });
    expect(rows[1]!.basic).toBeGreaterThan(0);
    // Sunday can't be marked paid on the Receptionist Payroll: it belongs to the Therapist week.
    expect((await admin.send('DELETE', `/payrolls/${rows[1]!.id}/unpaid-days/${sunday}`)).status).toBe(409);

    // The history panel lists both roles, newest first.
    const history = await json<{ terms: { kind: string; startsOn: string; note: string | null }[]; deferredDeductions: number }>(await admin.get(`/settings/staff/${t}/history`));
    expect(history.terms.map((x) => x.kind)).toEqual(['receptionist', 'therapist']);
    expect(history.terms[0]).toMatchObject({ startsOn: monday, note: 'Moved to the front desk' });

    // What they owe from Therapist time stays listed after the change.
    const owed = await json<{ people: { staffId: string }[] }>(await admin.get('/deferred-deductions'));
    expect(owed.people.map((p) => p.staffId)).toContain(t);

    // The desk corrects Therapists' time, but not the Receptionist's, even on a day they were still a Therapist.
    const desk = await loggedIn('receptionist');
    const entry = (day: string) => ({ staffId: t, clockIn: manilaInstant(day, '09:00').toISOString(), clockOut: manilaInstant(day, '10:00').toISOString(), reason: 'Forgot to clock in' });
    expect((await desk.post('/dtr', entry(addDays(sunday, -1)))).status).toBe(403);
    expect((await desk.post('/dtr', entry(monday))).status).toBe(403);
    const { entries } = await json<{ entries: { staffId: string; businessDay: string; kind: string; canEdit: boolean }[] }>(await admin.get(`/dtr?from=${tw.start}&to=${monday}&staff=${t}`));
    expect(entries.map((e) => [e.businessDay, e.kind])).toEqual([
      [tw.start, 'therapist'],
      [sunday, 'therapist'],
      [monday, 'receptionist'],
    ]);
  });

  it('refuses a future date, a date an approved Payroll covers, and Therapist services after it; undo restores the role', async () => {
    const admin = await loggedIn('super_admin');
    const t = await newStaff(admin, { kind: 'therapist', therapistClass: 'lmt', qualification: 'doh' });
    const tw = lastTherapistWeek();
    const today = businessDayOf(new Date());
    const change = (from: string) => admin.post(`/settings/staff/${t}/role`, { kind: 'receptionist', from, dailyRate: 60000 });

    expect(await json(await change(addDays(today, 1)))).toMatchObject({ error: 'invalid_change', message: expect.stringMatching(/not in the future/) });
    expect(await json(await admin.post(`/settings/staff/${t}/role`, { kind: 'receptionist', from: today }))).toMatchObject({ message: expect.stringMatching(/daily rate/) });

    await sold(tw.end, t, 10000);
    expect(await json(await change(tw.end))).toMatchObject({ error: 'has_services' });

    await admin.post(`/payroll/weeks/${tw.start}/generate`, { kind: 'therapist' });
    const [row] = await payrollsOf(t);
    expect((await admin.post(`/payrolls/${row!.id}/approve`)).status).toBe(200);
    expect(await json(await change(addDays(tw.end, -1)))).toMatchObject({ error: 'payroll_fixed' });

    // The day after the approved week is fine; the LMT keeps the Qualification on record as a Receptionist.
    expect((await change(addDays(tw.end, 1))).status).toBe(201);
    expect((await admin.send('PATCH', `/settings/staff/${t}`, { dailyRate: 65000 })).status).toBe(200);
    const term = await env.DB.prepare(`SELECT daily_rate AS r FROM employment_terms WHERE staff_id = ? AND ends_on IS NULL`).bind(t).first<{ r: number }>();
    expect(term!.r).toBe(65000);

    expect((await admin.send('DELETE', `/settings/staff/${t}/role`)).status).toBe(200);
    const after = await env.DB.prepare(`SELECT kind, therapist_class AS c, daily_rate AS r FROM staff WHERE id = ?`).bind(t).first();
    expect(after).toEqual({ kind: 'therapist', c: 'lmt', r: null });
    expect((await admin.send('DELETE', `/settings/staff/${t}/role`)).status).toBe(409);
  });

  // The Sunday that ends the Therapist week also starts the Receptionist's (ADR 0007). A Relief Shift on it
  // that the released Therapist Payroll left out is paid on the first Receptionist Payroll instead, and only there.
  describe('a Relief Shift on the last Therapist day', () => {
    type Day = { date: string; total: number; reliefPay?: number; notPaid?: string; relief?: { dailyRate: number; total: number } };
    const daysOf = (row: { breakdownJson: string }) => JSON.parse(row.breakdownJson) as Day[];
    const minimumWage = 58200;

    async function changedOnMonday(admin: Client) {
      const t = await newStaff(admin, { kind: 'therapist', therapistClass: 'regular' });
      await punched(t, changeDay());
      expect((await admin.post(`/settings/staff/${t}/role`, { kind: 'receptionist', from: changeDay(), dailyRate: 60000 })).status).toBe(201);
      return t;
    }
    const generate = (admin: Client, start: string, kind: string) => admin.post(`/payroll/weeks/${start}/generate`, { kind });
    const releaseTherapistWeek = async (admin: Client, t: string) => {
      expect((await generate(admin, lastTherapistWeek().start, 'therapist')).status).toBe(200);
      const [row] = await payrollsOf(t);
      expect((await admin.post(`/payrolls/${row!.id}/approve`)).status).toBe(200);
      expect((await admin.post(`/payrolls/${row!.id}/release`, { fromShopCash: false })).status).toBe(200);
      return row!;
    };

    it('goes on the first Receptionist Payroll when the released Therapist Payroll left it out', async () => {
      const admin = await loggedIn('super_admin');
      const t = await changedOnMonday(admin);
      const sunday = recWeek().start;
      await sold(lastTherapistWeek().start, t, 15000);
      const released = await releaseTherapistWeek(admin, t);
      // The Relief Shift reaches this record only after its Therapist week was paid (e.g. moved here by a Merge).
      await punched(t, sunday, '14:00', '23:00', true);

      expect((await generate(admin, sunday, 'receptionist')).status).toBe(200);
      const rec = (await payrollsOf(t)).find((r) => r.kind === 'receptionist')!;
      const day = daysOf(rec).find((d) => d.date === sunday)!;
      expect(day.notPaid).toBeUndefined();
      expect(day).toMatchObject({ reliefPay: minimumWage, total: minimumWage, relief: { dailyRate: minimumWage, total: minimumWage } });
      expect(rec.gross).toBe(daysOf(rec).reduce((s, d) => s + d.total, 0));
      // 13th Month Pay counts basic pay only: Relief pay is not basic.
      expect(rec.basic).toBe(daysOf(rec).filter((d) => d.date !== sunday).reduce((s, d) => s + d.total, 0));
      const { payroll } = await json<{ payroll: { lines: { earnings: { reliefPay: number }; totalEarned: number } } }>(await admin.get(`/payrolls/${rec.id}`));
      expect(payroll.lines.earnings.reliefPay).toBe(minimumWage);
      expect(payroll.lines.totalEarned).toBe(rec.gross);
      // The released Therapist Payroll is not touched.
      const after = (await payrollsOf(t)).find((r) => r.id === released.id)!;
      expect([after.status, after.gross, after.breakdownJson]).toEqual(['released', released.gross, released.breakdownJson]);
    });

    it('stays on the Therapist Payroll while that week can still be generated again', async () => {
      const admin = await loggedIn('super_admin');
      const t = await changedOnMonday(admin);
      const sunday = recWeek().start;
      await punched(t, sunday, '14:00', '23:00', true);

      // Not generated, then a draft, then approved: the Therapist week still pays it.
      for (const step of ['none', 'draft', 'approved'] as const) {
        if (step === 'draft') expect((await generate(admin, lastTherapistWeek().start, 'therapist')).status).toBe(200);
        if (step === 'approved') expect((await admin.post(`/payrolls/${(await payrollsOf(t))[0]!.id}/approve`)).status).toBe(200);
        expect((await generate(admin, sunday, 'receptionist')).status).toBe(200);
        const rec = (await payrollsOf(t)).find((r) => r.kind === 'receptionist')!;
        expect(daysOf(rec).find((d) => d.date === sunday)).toMatchObject({ total: 0, notPaid: 'Another role on this day' });
      }
      const therapist = (await payrollsOf(t)).find((r) => r.kind === 'therapist')!;
      expect(daysOf(therapist).find((d) => d.date === sunday)).toMatchObject({ reliefPay: minimumWage });

      // Released with it: the Receptionist Payroll still doesn't pay it, so it is never paid twice.
      expect((await admin.post(`/payrolls/${therapist.id}/release`, { fromShopCash: false })).status).toBe(200);
      expect((await generate(admin, sunday, 'receptionist')).status).toBe(200);
      const rec = (await payrollsOf(t)).find((r) => r.kind === 'receptionist')!;
      expect(daysOf(rec).find((d) => d.date === sunday)).toMatchObject({ total: 0, notPaid: 'Another role on this day' });
    });
  });

  it('is the Super Admin’s', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const t = await newStaff(admin, { kind: 'therapist', therapistClass: 'regular' });
    expect((await desk.post(`/settings/staff/${t}/role`, { kind: 'receptionist', from: changeDay(), dailyRate: 60000 })).status).toBe(403);
  });
});

describe('Merging two records of one person', () => {
  it('lists every column that holds a Staff id', async () => {
    const tables = (await env.DB.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations'`).all<{ name: string }>()).results;
    const refs: string[] = [];
    for (const { name } of tables) {
      const fks = (await env.DB.prepare(`SELECT "table" AS t, "from" AS f FROM pragma_foreign_key_list(?)`).bind(name).all<{ t: string; f: string }>()).results;
      for (const fk of fks) if (fk.t === 'staff') refs.push(`${name}.${fk.f}`);
    }
    const listed = STAFF_REFS.map(([t, c]) => `${t}.${c}`);
    expect(refs.filter((r) => !listed.includes(r))).toEqual([]);
  });

  it('refuses a last day worked from before the current role', async () => {
    const admin = await loggedIn('super_admin');
    const monday = changeDay();
    const id = await newStaff(admin, { kind: 'therapist', therapistClass: 'regular', hireDate: '2019-09-01' });
    expect((await admin.post(`/settings/staff/${id}/role`, { kind: 'receptionist', from: monday, dailyRate: 60000 })).status).toBe(201);
    const before = new Date(Date.parse(`${monday}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    expect((await admin.post(`/settings/staff/${id}/leave`, { reason: 'resigned', lastDay: before })).status).toBe(400);
    expect((await admin.post(`/settings/staff/${id}/leave`, { reason: 'resigned', lastDay: monday })).status).toBe(200);
  });

  it('moves everything onto the older record without changing a figure', async () => {
    const admin = await loggedIn('super_admin');
    const desk = await loggedIn('receptionist');
    const tw = lastTherapistWeek();
    const monday = changeDay();
    // The old way: the Therapist record deactivated and a second record added for the Receptionist.
    const older = await newStaff(admin, { kind: 'therapist', therapistClass: 'regular', hireDate: '2019-09-01' });
    await sold(tw.start, older, 15000);
    await punched(older, tw.start);
    await admin.post(`/payroll/weeks/${tw.start}/generate`, { kind: 'therapist' });
    const [paid] = await payrollsOf(older);
    expect((await admin.post(`/payrolls/${paid!.id}/approve`)).status).toBe(200);
    await env.DB.prepare(`INSERT INTO deduction_ledger (id, staff_id, entry, amount, created_at) VALUES (?, ?, 'opening', 4321, ?)`).bind(crypto.randomUUID(), older, new Date().toISOString()).run();
    expect((await admin.post(`/settings/staff/${older}/leave`, { reason: 'other', lastDay: PERSON.hireDate })).status).toBe(200);

    const newer = await newStaff(admin, { kind: 'receptionist', dailyRate: 60000, hireDate: '2019-09-01', userId: desk.id });
    await punched(newer, monday);
    await env.DB.prepare(`INSERT INTO ca_ledger (id, staff_id, entry, amount, created_at) VALUES (?, ?, 'opening', 2500, ?)`).bind(crypto.randomUUID(), newer, new Date().toISOString()).run();
    await admin.post(`/payroll/weeks/${recWeek().start}/generate`, { kind: 'receptionist' });

    const figures = async () =>
      env.DB.prepare(
        `SELECT (SELECT group_concat(week_start || ':' || kind || ':' || gross || ':' || net, ',') FROM (SELECT * FROM payrolls ORDER BY week_start, kind, gross, net)) AS p,
                (SELECT sum(amount) FROM deduction_ledger) AS d, (SELECT sum(amount) FROM ca_ledger) AS ca, (SELECT sum(commission_amount) FROM sales) AS s`,
      ).first();
    const before = await figures();

    // A date the newer record already worked before is refused in the preview.
    const early = await json<{ problems: string[] }>(await admin.get(`/settings/staff/${older}/merge?otherId=${newer}&from=${addDays(monday, 1)}`));
    expect(early.problems.join(' ')).toMatch(/newer record has time records before the change/);

    const preview = await json<{ problems: string[]; moves: { table: string; rows: number }[]; terms: { kind: string; startsOn: string; endsOn: string | null }[] }>(
      await admin.get(`/settings/staff/${older}/merge?otherId=${newer}&from=${monday}`),
    );
    expect(preview.problems).toEqual([]);
    expect(preview.moves.map((m) => m.table)).toEqual(expect.arrayContaining(['dtr', 'payrolls', 'ca_ledger', 'employment_terms', 'audit_log']));
    expect(preview.terms).toEqual([
      { kind: 'therapist', startsOn: '2019-09-01', endsOn: addDays(monday, -1) },
      { kind: 'receptionist', startsOn: monday, endsOn: null },
    ]);

    expect((await desk.post(`/settings/staff/${older}/merge`, { otherId: newer, from: monday })).status).toBe(403);
    expect((await admin.post(`/settings/staff/${older}/merge`, { otherId: newer, from: monday })).status).toBe(200);

    expect(await figures()).toEqual(before);
    expect(await env.DB.prepare(`SELECT id FROM staff WHERE id = ?`).bind(newer).first()).toBeNull();
    for (const [table, column] of STAFF_REFS) {
      expect(await env.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${column} = ?`).bind(newer).first(), `${table}.${column}`).toEqual({ n: 0 });
    }
    const kept = await env.DB.prepare(`SELECT kind, active, user_id AS userId, daily_rate AS rate, hire_date AS hired FROM staff WHERE id = ?`).bind(older).first();
    expect(kept).toEqual({ kind: 'receptionist', active: 1, userId: desk.id, rate: 60000, hired: '2019-09-01' });
    expect((await payrollsOf(older)).map((p) => p.kind)).toEqual(['therapist', 'receptionist']);
    const merged = await env.DB.prepare(`SELECT after_json AS a FROM audit_log WHERE action = 'staff.merge' AND entity_id = ?`).bind(older).first<{ a: string }>();
    expect(JSON.parse(merged!.a)).toMatchObject({ from: monday, mergedId: newer });

    // My Pay now finds the person's record, with both kinds of Payslip once released.
    const me = await json<{ staff: { kind: string } | null }>(await desk.get('/me/pay'));
    expect(me.staff).toMatchObject({ kind: 'receptionist' });
  });

  it('is refused when both records hold something only one may have', async () => {
    const admin = await loggedIn('super_admin');
    const older = await newStaff(admin, { kind: 'therapist', therapistClass: 'regular', hireDate: '2019-09-01' });
    const newer = await newStaff(admin, { kind: 'receptionist', dailyRate: 60000, hireDate: '2019-09-01' });
    const refund = `INSERT INTO deduction_refunds (id, staff_id, sss, phic, pagibig, applied, cash, created_at) VALUES (?, ?, 100, 0, 0, 0, 0, ?)`;
    const now = new Date().toISOString();
    await env.DB.batch([env.DB.prepare(refund).bind(crypto.randomUUID(), older, now), env.DB.prepare(refund).bind(crypto.randomUUID(), newer, now)]);
    const res = await admin.post(`/settings/staff/${older}/merge`, { otherId: newer, from: changeDay() });
    expect(res.status).toBe(409);
    expect((await json<{ message: string }>(res)).message).toMatch(/Government Deduction Refund/);
    expect(await env.DB.prepare(`SELECT count(*) AS n FROM staff WHERE id IN (?, ?)`).bind(older, newer).first()).toEqual({ n: 2 });
  });
});
