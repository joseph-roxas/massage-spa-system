import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { businessDayOf, daysOf, lastCompletedPayWeek, manilaInstant, weekFrom } from '@spa/domain';
import { loggedIn, PERSON, type Client } from './helpers';

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

type Payroll = { id: string; staffId: string; status: string; gross: number; govSss: number; govDeferred: number; govCollected: number; govOverride: number | null; govAgreed: boolean; deferredOwed: { total: number; weeks: { weekStart: string; number: number; amount: number }[] } | null; commissionBefore: number; net: number; lines: { deductions: Record<string, number> } };

const thisWeek = () => lastCompletedPayWeek(businessDayOf(new Date()), 'therapist');
const earlier = () => {
  const d = new Date(`${thisWeek().start}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 7);
  return weekFrom(d.toISOString().slice(0, 10));
};

let n = 0;
async function therapist(admin: Client, fields: Record<string, unknown> = {}) {
  const name = `D${++n}`;
  const res = await admin.post('/settings/staff', { ...PERSON, firstName: name, lastName: 'Test', displayName: name, kind: 'therapist', therapistClass: 'regular', govSss: 10_000, govPhic: 6_250, govPagibig: 4_200, ...fields });
  expect(res.status).toBe(201);
  return (await json<{ id: string }>(res)).id;
}

async function worked(staffId: string, day: string, commission: number) {
  const now = new Date().toISOString();
  const booking = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO business_days (date, opened_at, closed_at) VALUES (?, ?, ?)`).bind(day, now, now),
    env.DB.prepare(`INSERT INTO bookings (id, business_day, kind, status, service_id, duration_min, created_at) VALUES (?, ?, 'walk_in', 'done', 'swedish-60', 60, ?)`).bind(booking, day, now),
    env.DB.prepare(
      `INSERT INTO sales (id, booking_id, business_day, status, service_id, therapist_id, regular_price, discount_type, service_amount, amount_due, commission_bp, commission_amount, created_at) VALUES (?, ?, ?, 'paid', 'swedish-60', ?, 50000, 'none', 50000, 50000, 3000, ?, ?)`,
    ).bind(crypto.randomUUID(), booking, day, staffId, commission, now),
    env.DB.prepare(`INSERT INTO dtr (id, staff_id, business_day, clock_in, clock_out, source, created_at) VALUES (?, ?, ?, ?, ?, 'manual', ?)`).bind(crypto.randomUUID(), staffId, day, manilaInstant(day, '14:00').toISOString(), manilaInstant(day, '23:00').toISOString(), now),
  ]);
}

const week = async (c: Client, start: string) => json<{ payrolls: Payroll[]; beforeGoLive: { staffId: string; amount: number | null }[] | null; unclosedDays: string[] }>(await c.get(`/payroll/weeks/${start}`));
const generate = (c: Client, start: string) => c.post(`/payroll/weeks/${start}/generate`, { kind: 'therapist' });
const mine = async (c: Client, start: string, id: string) => (await week(c, start)).payrolls.find((p) => p.staffId === id)!;
const owed = async (c: Client, id: string) => (await json<{ people: { staffId: string; balance: number; opening: number | null; suggested: number }[] }>(await c.get('/deferred-deductions'))).people.find((p) => p.staffId === id)!;

let admin: Client;
let desk: Client;

beforeEach(async () => {
  admin = await loggedIn('super_admin');
  desk = await loggedIn('receptionist');
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM deduction_ledger`),
    env.DB.prepare(`DELETE FROM past_therapist_weeks`),
    env.DB.prepare(`DELETE FROM ca_ledger`),
    env.DB.prepare(`DELETE FROM payroll_releases`),
    env.DB.prepare(`DELETE FROM cash_transfers`),
    env.DB.prepare(`DELETE FROM cash_advances`),
    env.DB.prepare(`DELETE FROM cash_outs`),
    env.DB.prepare(`DELETE FROM deduction_refunds`),
    env.DB.prepare(`DELETE FROM bonuses`),
    env.DB.prepare(`DELETE FROM pay_rules WHERE key = 'deduction_refund_plan'`),
    env.DB.prepare(`DELETE FROM payroll_adjustments`),
    env.DB.prepare(`DELETE FROM payrolls`),
    env.DB.prepare(`DELETE FROM payments`),
    env.DB.prepare(`DELETE FROM sales`),
    env.DB.prepare(`DELETE FROM bookings`),
    env.DB.prepare(`DELETE FROM dtr`),
    env.DB.prepare(`DELETE FROM business_days`),
    env.DB.prepare(`UPDATE pay_rules SET value_json = '100000' WHERE key = 'take_home_floor'`),
    env.DB.prepare(`UPDATE pay_rules SET value_json = '"2020-01-05"' WHERE key = 'go_live_date'`),
    env.DB.prepare(`UPDATE staff SET active = 0`),
  ]);
});

describe('Deferred Deductions', () => {
  it('hold a slow week over and leave it on the balance, once approved', async () => {
    const t = await therapist(admin);
    const [, slow] = daysOf(earlier());
    const [, good] = daysOf(thisWeek());
    await worked(t, slow!, 90_000);
    await worked(t, good!, 300_000);

    expect((await generate(desk, earlier().start)).status).toBe(200);
    const first = await mine(desk, earlier().start, t);
    expect(first).toMatchObject({ gross: 90_000, govSss: 10_000, govDeferred: 20_450, govCollected: 0, net: 90_000 });
    expect(first.lines.deductions.deferred).toBe(-20_450);
    expect((await owed(admin, t)).balance).toBe(0); // a draft owes nothing yet
    expect((await desk.post(`/payrolls/${first.id}/approve`)).status).toBe(403);
    expect((await admin.post(`/payrolls/${first.id}/approve`)).status).toBe(200);
    expect((await owed(admin, t)).balance).toBe(20_450);

    await generate(desk, thisWeek().start);
    const second = await mine(desk, thisWeek().start, t);
    expect(second).toMatchObject({ govDeferred: 0, govCollected: 0, net: 300_000 - 20_450 });
    expect(second.deferredOwed).toMatchObject({ total: 20_450, weeks: [{ weekStart: earlier().start, amount: 20_450 }] });

    // When the Therapist asks to pay sooner.
    expect((await admin.send('PUT', `/payrolls/${second.id}/deductions`, { amount: 40_900 })).status).toBe(200);
    const paying = await mine(desk, thisWeek().start, t);
    expect(paying).toMatchObject({ govCollected: 20_450, net: 300_000 - 40_900, deferredOwed: { total: 0, weeks: [] } });
    expect((await admin.post(`/payrolls/${paying.id}/approve`)).status).toBe(200);
    expect((await owed(admin, t)).balance).toBe(0);

    // Back to draft undoes what it did to the balance.
    expect((await admin.post(`/payrolls/${second.id}/unapprove`, { reason: 'Recheck' })).status).toBe(200);
    expect((await owed(admin, t)).balance).toBe(20_450);
  });

  it('won’t approve figures that have gone out of date', async () => {
    const t = await therapist(admin);
    const [, day] = daysOf(thisWeek());
    await worked(t, day!, 110_000);
    await generate(desk, thisWeek().start);
    const row = await mine(desk, thisWeek().start, t);
    expect(row.govDeferred).toBe(10_450);
    await env.DB.prepare(`UPDATE pay_rules SET value_json = '50000' WHERE key = 'take_home_floor'`).run();
    const res = await admin.post(`/payrolls/${row.id}/approve`);
    expect(res.status).toBe(409);
    expect((await json<{ error: string }>(res)).error).toBe('stale');
    await generate(desk, thisWeek().start);
    expect((await admin.post(`/payrolls/${(await mine(desk, thisWeek().start, t)).id}/approve`)).status).toBe(200);
  });

  it('a Cash Advance or Adjustment keeps the draft right', async () => {
    const t = await therapist(admin);
    const [, day] = daysOf(thisWeek());
    await worked(t, day!, 150_000);
    await generate(desk, thisWeek().start);
    const row = await mine(desk, thisWeek().start, t);
    expect(row.net).toBe(150_000 - 20_450);
    await admin.post(`/payrolls/${row.id}/adjustments`, { label: 'Correction', amount: -40_000, reason: 'Last week' });
    expect(await mine(desk, thisWeek().start, t)).toMatchObject({ gross: 110_000, govDeferred: 10_450, net: 100_000 });
    expect((await admin.post(`/payrolls/${row.id}/approve`)).status).toBe(200);
  });

  it('a week away with no work goes on the balance', async () => {
    const t = await therapist(admin);
    await generate(desk, thisWeek().start);
    const row = await mine(desk, thisWeek().start, t);
    expect(row).toMatchObject({ gross: 0, govSss: 10_000, govDeferred: 20_450, net: 0 });
    expect((await admin.post(`/payrolls/${row.id}/approve`)).status).toBe(200);
    expect((await owed(admin, t)).balance).toBe(20_450);
  });

  it('nothing is owed for a week after leaving or before starting', async () => {
    const gone = await therapist(admin, { active: false });
    const future = await therapist(admin, { hireDate: '2099-01-01' });
    await generate(desk, thisWeek().start);
    const rows = (await week(desk, thisWeek().start)).payrolls;
    expect(rows.find((p) => p.staffId === gone)).toBeUndefined();
    expect(rows.find((p) => p.staffId === future)).toBeUndefined();
  });

  it('the last working week can take everything owed, past the Take-home Floor', async () => {
    const t = await therapist(admin);
    await env.DB.prepare(`INSERT INTO deduction_ledger (id, staff_id, entry, amount, created_at, created_by) VALUES (?, ?, 'opening', 40_900, ?, NULL)`.replace('40_900', '40900')).bind(crypto.randomUUID(), t, new Date().toISOString()).run();
    const [, day] = daysOf(thisWeek());
    await worked(t, day!, 120_000);
    await generate(desk, thisWeek().start);
    const row = await mine(desk, thisWeek().start, t);
    expect(row).toMatchObject({ govDeferred: 450, govCollected: 0, net: 100_000 });
    expect((await admin.send('PUT', `/payrolls/${row.id}/deductions`, { amount: 61_350 })).status).toBe(200);
    expect(await mine(desk, thisWeek().start, t)).toMatchObject({ govCollected: 40_900, net: 58_650 });
    expect((await admin.post(`/payrolls/${row.id}/approve`)).status).toBe(200);
    expect((await owed(admin, t)).balance).toBe(0);
  });

  it('takes the week under the floor when the Therapist agrees, and remembers it', async () => {
    const t = await therapist(admin);
    const [, day] = daysOf(thisWeek());
    await worked(t, day!, 90_000);
    await generate(desk, thisWeek().start);
    const row = await mine(desk, thisWeek().start, t);
    expect((await admin.send('PUT', `/payrolls/${row.id}/deductions`, { amount: 20_450, agreed: true })).status).toBe(200);
    expect(await mine(desk, thisWeek().start, t)).toMatchObject({ govDeferred: 0, govAgreed: true, net: 69_550 });
    await generate(desk, thisWeek().start);
    const again = await mine(desk, thisWeek().start, t);
    expect(again).toMatchObject({ govAgreed: true, net: 69_550 });
    await admin.send('PUT', `/payrolls/${again.id}/deductions`, { amount: null });
    expect(await mine(desk, thisWeek().start, t)).toMatchObject({ govAgreed: false, govDeferred: 20_450 });
  });

  it('shows an opening balance by its weeks, oldest paid first', async () => {
    const t = await therapist(admin);
    const weeks = [{ weekStart: '2026-02-23', amount: 20_450 }, { weekStart: '2026-03-30', amount: 20_450 }];
    expect((await admin.send('PUT', '/deferred-deductions/opening', { staffId: t, amount: 40_900, weeks })).status).toBe(200);
    const [, day] = daysOf(thisWeek());
    await worked(t, day!, 300_000);
    await generate(desk, thisWeek().start);
    const row = await mine(desk, thisWeek().start, t);
    expect(row.deferredOwed).toMatchObject({ total: 40_900, weeks: [{ number: 9 }, { number: 14 }] });
    await admin.send('PUT', `/payrolls/${row.id}/deductions`, { amount: 40_900 });
    expect((await mine(desk, thisWeek().start, t)).deferredOwed).toMatchObject({ total: 20_450, weeks: [{ number: 14 }] });
  });

  it('only the Super Admin can set their own figure for a Payroll, and it survives recomputing', async () => {
    const t = await therapist(admin);
    const [, day] = daysOf(thisWeek());
    await worked(t, day!, 90_000);
    await generate(desk, thisWeek().start);
    const row = await mine(desk, thisWeek().start, t);
    expect((await desk.send('PUT', `/payrolls/${row.id}/deductions`, { amount: 20_450 })).status).toBe(403);
    expect((await admin.send('PUT', `/payrolls/${row.id}/deductions`, { amount: 20_450 })).status).toBe(200);
    expect(await mine(desk, thisWeek().start, t)).toMatchObject({ govDeferred: 0, govOverride: 20_450, net: 69_550 });
    await generate(desk, thisWeek().start);
    expect(await mine(desk, thisWeek().start, t)).toMatchObject({ govOverride: 20_450, net: 69_550 });
    expect((await admin.send('PUT', `/payrolls/${row.id}/deductions`, { amount: null })).status).toBe(404); // the draft was regenerated
    const again = await mine(desk, thisWeek().start, t);
    expect((await admin.send('PUT', `/payrolls/${again.id}/deductions`, { amount: null })).status).toBe(200);
    expect(await mine(desk, thisWeek().start, t)).toMatchObject({ govDeferred: 20_450, govOverride: null, net: 90_000 });
  });

  it('opening balances come from the record, and Not Enrolled staff owe nothing', async () => {
    const t = await therapist(admin);
    const none = await therapist(admin, { notEnrolled: true });
    const noneName = `D${n}`;
    const now = new Date().toISOString();
    await env.DB.prepare(`UPDATE pay_rules SET value_json = '"2026-11-08"' WHERE key = 'go_live_date'`).run();
    const week = (id: string, start: string, gross: number, net: number) => env.DB.prepare(`INSERT INTO past_therapist_weeks (id, week_start, staff_id, gross, days_worked, net, created_at) VALUES (?, ?, ?, ?, 5, ?, ?)`).bind(crypto.randomUUID(), start, id, gross, net, now);
    await env.DB.batch([week(t, '2026-03-02', 400_000, 379_550), week(t, '2026-03-09', 60_000, 60_000), week(t, '2026-03-16', 0, -20_450), week(none, '2026-03-02', 400_000, 400_000)]);

    expect(await owed(admin, t)).toMatchObject({ suggested: 40_900, opening: null, balance: 0 });
    expect((await owed(admin, none)).suggested).toBe(0);
    expect((await desk.send('PUT', '/deferred-deductions/opening', { staffId: t, amount: 40_900 })).status).toBe(403);
    expect((await desk.get('/deferred-deductions')).status).toBe(403);
    expect((await admin.send('PUT', '/deferred-deductions/opening', { staffId: t, amount: 40_900 })).status).toBe(200);
    expect((await admin.send('PUT', '/deferred-deductions/opening', { staffId: t, amount: 30_000 })).status).toBe(200);
    expect(await owed(admin, t)).toMatchObject({ opening: 30_000, balance: 30_000 });

    const [, day] = daysOf(thisWeek());
    await worked(none, day!, 300_000);
    await generate(desk, thisWeek().start);
    expect(await mine(desk, thisWeek().start, none)).toMatchObject({ govSss: 0, govDeferred: 0, net: 300_000 });
    const { items } = await json<{ items: { key: string; detail: string | null }[] }>(await admin.get('/attention'));
    expect(items.find((i) => i.key === 'government-ids')?.detail ?? '').not.toContain(noneName);
  });
});

describe('Draft payrolls reminder', () => {
  it('asks the Super Admin to approve payrolls of finished weeks still in draft, until they are approved', async () => {
    const reminder = async () => (await json<{ items: { key: string; tone: string; title: string; detail: string; link: string }[] }>(await admin.get('/attention'))).items.find((i) => i.key === 'draft-payrolls');
    const t = await therapist(admin);
    const u = await therapist(admin);
    expect(await reminder()).toBeUndefined();

    await generate(desk, earlier().start);
    await generate(desk, thisWeek().start);
    expect(await reminder()).toMatchObject({ title: 'Approve 4 payrolls still in draft', detail: expect.stringMatching(/^Therapists · 2 weeks, oldest the week of /), link: `/payroll?week=${earlier().start}` });

    // A week that ended before Go-live was paid outside the system.
    await env.DB.prepare(`UPDATE pay_rules SET value_json = ? WHERE key = 'go_live_date'`).bind(JSON.stringify(thisWeek().start)).run();
    expect(await reminder()).toMatchObject({ title: 'Approve 2 payrolls still in draft', link: `/payroll?week=${thisWeek().start}` });
    await env.DB.prepare(`UPDATE pay_rules SET value_json = '"2020-01-05"' WHERE key = 'go_live_date'`).run();

    for (const start of [earlier().start, thisWeek().start]) {
      for (const id of [t, u]) expect((await admin.post(`/payrolls/${(await mine(desk, start, id)).id}/approve`)).status).toBe(200);
    }
    expect(await reminder()).toBeUndefined();
  });
});

describe('The first Pay Week', () => {
  it('adds Commission from before Go-live and can’t be approved without it', async () => {
    const w = thisWeek();
    const days = daysOf(w);
    await env.DB.prepare(`UPDATE pay_rules SET value_json = ? WHERE key = 'go_live_date'`).bind(JSON.stringify(days[6])).run();
    const t = await therapist(admin);
    await worked(t, days[6]!, 50_000);
    // Days before Go-live were never run here, so they can stay open.
    await env.DB.prepare(`INSERT INTO business_days (date, opened_at) VALUES (?, 'x')`).bind(days[1]).run();
    expect((await week(desk, w.start)).unclosedDays).toEqual([]);

    expect((await week(desk, w.start)).beforeGoLive).toEqual([expect.objectContaining({ staffId: t, amount: null })]);
    expect((await generate(desk, w.start)).status).toBe(200);
    const row = await mine(desk, w.start, t);
    const blocked = await admin.post(`/payrolls/${row.id}/approve`);
    expect(blocked.status).toBe(409);
    expect((await json<{ error: string }>(blocked)).error).toBe('before_go_live_missing');

    expect((await desk.send('PUT', `/payroll/weeks/${w.start}/before-go-live`, { staffId: t, amount: 200_000 })).status).toBe(200);
    await generate(desk, w.start);
    const ready = await mine(desk, w.start, t);
    expect(ready).toMatchObject({ gross: 250_000, commissionBefore: 200_000, govDeferred: 0, net: 250_000 - 20_450 });
    expect((await admin.post(`/payrolls/${ready.id}/approve`)).status).toBe(200);
    expect((await desk.send('PUT', `/payroll/weeks/${w.start}/before-go-live`, { staffId: t, amount: 1 })).status).toBe(409);
  });

  it('doesn’t ask for it in any other week', async () => {
    const w = thisWeek();
    expect((await week(desk, w.start)).beforeGoLive).toBeNull();
    expect((await desk.send('PUT', `/payroll/weeks/${w.start}/before-go-live`, { staffId: 'x', amount: 1 })).status).toBe(409);
  });
});

describe('Government Deduction Refund', () => {
  type Refund = { weekStart: string | null; bonusYear: number | null; sss: number; phic: number; pagibig: number; total: number; applied: number; cash: number; status?: string | null };
  const refunds = async (c: Client) => json<{ people: { staffId: string; fullName: string; kind: string; owed: number; bonus?: { refund: number; paidAt: string | null } | null; refund: Refund | null }[] }>(await c.get('/deduction-refunds'));
  const refund = (c: Client, staffId: string, shares = { sss: -3_200, phic: 20_000, pagibig: 16_000 }) => c.post('/deduction-refunds', { staffId, ...shares });
  const deskRefund = (staffId: string, weekStart: string, shares: { sss: number; phic: number; pagibig: number }) => admin.post('/deduction-refunds', { staffId, weekStart, ...shares });
  const opening = (t: string, weeks: { weekStart: string; amount: number }[]) => admin.send('PUT', '/deferred-deductions/opening', { staffId: t, amount: weeks.reduce((s, w) => s + w.amount, 0), weeks });

  type Yeb = { id: string; staffId: string; fullName: string; bonus: number; deduction: number; refund: number; refundBy: { sss: number; phic: number; pagibig: number }; refundNote: string | null; deferredWeekStarts: { number: number; weekStart: string }[]; takesHome: number };
  const bonusYear = () => Number(businessDayOf(new Date()).slice(0, 4));
  const yebs = async () => (await json<{ yearEnd: { people: Yeb[] } }>(await admin.get(`/bonuses/breakdown?year=${bonusYear()}`))).yearEnd.people;
  const computeBonus = () => admin.post('/bonuses/year-end', { year: bonusYear(), bp: 1000 });
  /** Mark paid waits for a period reaching December; tests run any day of the year. */
  const asIfDecember = () => env.DB.prepare(`UPDATE bonuses SET period_end = max(period_end, ?) WHERE paid_at IS NULL`).bind(`${bonusYear()}-12-13`).run();

  it('pays a Therapist’s refund with the Year-end Bonus, beside all the Deferred Deductions it takes, and nothing on a Payroll', async () => {
    const t = await therapist(admin, { firstName: 'Ana Lisa', lastName: 'Zabala' });
    const other = await therapist(admin, { firstName: 'Ben', lastName: 'Abad' });
    await opening(t, [
      { weekStart: '2025-12-29', amount: 20_450 },
      { weekStart: '2026-01-05', amount: 20_450 },
      { weekStart: '2026-03-30', amount: 20_450 },
    ]);
    const [, day] = daysOf(thisWeek());
    await worked(t, day!, 3_000_000); // a ₱3,000 bonus covers all ₱613.50 owed
    await worked(other, day!, 100_000);
    await generate(desk, thisWeek().start);
    const before = await mine(desk, thisWeek().start, t);

    expect((await desk.post('/deduction-refunds', { staffId: t, sss: -3_200, phic: 20_000, pagibig: 16_000 })).status).toBe(403);
    expect((await desk.get('/deduction-refunds')).status).toBe(403);
    // Entered before the bonus is computed: the bonus picks it up.
    const res = await refund(admin, t);
    expect(res.status).toBe(201);
    expect(await json<Refund>(res)).toMatchObject({ total: 32_800, applied: 0, cash: 0, bonusYear: bonusYear(), weekStart: null });
    expect((await owed(admin, t)).balance).toBe(61_350); // what they owe stays whole: the bonus takes it all
    expect(await mine(desk, thisWeek().start, t)).toMatchObject({ gross: before.gross, net: before.net, refund: null });
    expect((await refund(admin, t)).status).toBe(409); // one refund each

    expect((await computeBonus()).status).toBe(200);
    // Listed by surname: Abad before Zabala.
    expect((await yebs()).map((p) => p.fullName)).toEqual(['Abad, Ben', 'Zabala, Ana Lisa']);
    const yeb = (await yebs()).find((p) => p.staffId === t)!;
    expect(yeb).toMatchObject({ deduction: 61_350, refund: 32_800, refundBy: { sss: -3_200, phic: 20_000, pagibig: 16_000 }, takesHome: yeb.bonus - 61_350 + 32_800 });

    // Removed and entered again after the bonus is computed: the bonus follows at once.
    expect((await admin.send('DELETE', `/deduction-refunds/${t}`)).status).toBe(200);
    expect((await yebs()).find((p) => p.staffId === t)).toMatchObject({ refund: 0, takesHome: yeb.bonus - 61_350 });
    await admin.post('/deduction-refunds', { staffId: t, sss: -9_200, phic: 13_750, pagibig: 11_000, note: 'March was not remitted.' });
    // The printout gets the reason and the weeks with their dates.
    expect((await yebs()).find((p) => p.staffId === t)).toMatchObject({
      refund: 15_550,
      refundNote: 'March was not remitted.',
      deferredWeekStarts: [{ number: 1, weekStart: '2025-12-29' }, { number: 2, weekStart: '2026-01-05' }, { number: 14, weekStart: '2026-03-30' }],
      takesHome: yeb.bonus - 61_350 + 15_550,
    });
    const people = (await refunds(admin)).people;
    expect(people.find((p) => p.staffId === t)).toMatchObject({ fullName: 'Zabala, Ana Lisa', bonus: { refund: 15_550, paidAt: null } });
    expect(people.findIndex((p) => p.staffId === other)).toBeLessThan(people.findIndex((p) => p.staffId === t));

    // Paid: what they owe is cleared by the bonus, and the refund can no longer change.
    await asIfDecember();
    expect((await admin.post(`/bonuses/${yeb.id}/paid`)).status).toBe(200);
    expect((await owed(admin, t)).balance).toBe(0);
    expect((await admin.send('DELETE', `/deduction-refunds/${t}`)).status).toBe(409);
  });

  it('refuses to pay a bonus on an old refund, or a refund on a paid bonus', async () => {
    const t = await therapist(admin);
    const [, day] = daysOf(thisWeek());
    await worked(t, day!, 300_000);
    await computeBonus();
    await asIfDecember();
    const yeb = (await yebs()).find((p) => p.staffId === t)!;
    // A refund changed behind the bonus's back (an older computation) is caught when paying.
    await refund(admin, t);
    await env.DB.prepare(`UPDATE bonuses SET refund = 0 WHERE id = ?`).bind(yeb.id).run();
    expect(await json(await admin.post(`/bonuses/${yeb.id}/paid`))).toMatchObject({ error: 'stale' });
    await computeBonus();
    await asIfDecember();
    const fresh = (await yebs()).find((p) => p.staffId === t)!;
    expect(fresh.refund).toBe(32_800);
    expect((await admin.post(`/bonuses/${fresh.id}/paid`)).status).toBe(200);
    await admin.send('DELETE', '/deduction-refunds/' + t).then((r) => expect(r.status).toBe(409));
    const t2 = await therapist(admin);
    await worked(t2, day!, 300_000);
    await computeBonus();
    await asIfDecember();
    await admin.post(`/bonuses/${(await yebs()).find((p) => p.staffId === t2)!.id}/paid`);
    expect(await json(await refund(admin, t2))).toMatchObject({ error: 'bonus_paid' });
  });

  it('reminds the Super Admin from two weeks before payout until the bonus carrying the refund is paid', async () => {
    type Plan = { payoutDate: string; done: number; finished: boolean; steps: { key: string; done: boolean }[] };
    const reminder = async () => (await json<{ items: { key: string; tone: string; detail: string; link: string }[] }>(await admin.get('/attention'))).items.find((i) => i.key === 'deduction-refund');
    const shift = (days: number) => {
      const d = new Date(`${businessDayOf(new Date())}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + days);
      return d.toISOString().slice(0, 10);
    };
    const t = await therapist(admin);
    const [, day] = daysOf(thisWeek());
    await worked(t, day!, 300_000);
    await generate(desk, thisWeek().start);

    expect((await desk.send('PUT', '/deduction-refunds/plan', { payoutDate: shift(20), ticked: [] })).status).toBe(403);
    expect((await admin.send('PUT', '/deduction-refunds/plan', { payoutDate: shift(20), ticked: ['released'] })).status).toBe(400); // ticks itself
    expect((await admin.send('PUT', '/deduction-refunds/plan', { payoutDate: shift(20), ticked: [] })).status).toBe(200);
    expect(await reminder()).toBeUndefined();

    const res = await admin.send('PUT', '/deduction-refunds/plan', { payoutDate: shift(10), ticked: ['recompute'] });
    expect(await json<Plan>(res)).toMatchObject({ payoutDate: shift(10), done: 1, finished: false });
    expect(await reminder()).toMatchObject({ tone: 'normal', link: '/payroll?tab=deferred', detail: expect.stringContaining('1 of 7 steps done · payout in 10 days') });

    // Past payout it stays, now urgent, until the bonus carrying the refund is paid.
    await admin.send('PUT', '/deduction-refunds/plan', { payoutDate: shift(-1), ticked: [] });
    await refund(admin, t);
    expect(await reminder()).toMatchObject({ tone: 'urgent', detail: expect.stringContaining('payout was 1 day ago') });
    const step = async (key: string) => ((await refunds(admin)) as unknown as { plan: Plan }).plan.steps.find((s) => s.key === key)!.done;
    expect(await step('approved')).toBe(false);
    await computeBonus();
    expect(await step('approved')).toBe(true);
    await asIfDecember();
    expect((await admin.post(`/bonuses/${(await yebs()).find((p) => p.staffId === t)!.id}/paid`)).status).toBe(200);
    expect(await reminder()).toBeUndefined();
    expect(((await refunds(admin)) as unknown as { plan: Plan }).plan.finished).toBe(true);
  });

  it('pays the Receptionist in cash on a Sunday Pay Week, and never refunds below zero', async () => {
    const { id: r } = await json<{ id: string }>(await admin.post('/settings/staff', { ...PERSON, firstName: 'Desk', lastName: 'Test', displayName: 'Desk', kind: 'receptionist', dailyRate: 69_200 }));
    const sunday = lastCompletedPayWeek(businessDayOf(new Date())).start;
    expect((await deskRefund(r, thisWeek().start, { sss: 100, phic: 0, pagibig: 0 })).status).toBe(422); // a Monday
    expect((await deskRefund(r, sunday, { sss: -10_000, phic: 5_000, pagibig: 5_000 })).status).toBe(422);
    const res = await deskRefund(r, sunday, { sss: 38_740, phic: 25_154, pagibig: 37_361 });
    expect(await json<Refund>(res)).toMatchObject({ total: 101_255, applied: 0, cash: 101_255 });
    expect((await refunds(admin)).people.find((p) => p.staffId === r)).toMatchObject({ kind: 'receptionist', owed: 0, refund: { cash: 101_255, status: null } });
  });
});

describe('Pay Weeks by kind', () => {
  it('a Therapist’s Payroll needs a Monday, the Receptionist’s a Sunday', async () => {
    const t = thisWeek().start;
    const sunday = lastCompletedPayWeek(businessDayOf(new Date())).start;
    expect((await admin.post(`/payroll/weeks/${t}/generate`, { kind: 'receptionist' })).status).toBe(409);
    expect((await admin.post(`/payroll/weeks/${sunday}/generate`, { kind: 'therapist' })).status).toBe(409);
    expect((await json<{ kinds: string[] }>(await admin.get(`/payroll/weeks/${t}`))).kinds).toEqual(['therapist']);
    expect((await json<{ kinds: string[] }>(await admin.get(`/payroll/weeks/${sunday}`))).kinds).toEqual(['receptionist', 'reliever']);
    expect((await json<{ kinds: string[] }>(await desk.get(`/payroll/weeks/${sunday}`))).kinds).toEqual([]);
  });
});
