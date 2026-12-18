import type { Centavos } from './money';

/** Work a Therapist did at one go: one day, or a past week known only by its total. */
export type CommissionSpan = { days: number; commission: number };

/**
 * What a guaranteed daily minimum adds to Commission: nothing when Commission is already
 * at or above it. A past week is compared as a whole, so a good day there hides a slow
 * one and the real figure, day by day, is this or more.
 */
export const minimumTopUp = (span: CommissionSpan, dailyMinimum: number): Centavos => Math.max(0, dailyMinimum * span.days - span.commission) as Centavos;

/** How many therapist-days this Commission could pay at the minimum, with no top-up if shared evenly. */
export const daysCovered = (commission: number, dailyMinimum: number): number => (dailyMinimum > 0 ? commission / dailyMinimum : 0);

/** One Business Day of the whole shop: who worked, what they served and earned. */
export type ShopDay = { date: string; therapists: number; services: number; commission: number };

/** More than this many services each is a long day for a Therapist. */
export const LONG_DAY_SERVICES = 5;

/**
 * The top-up if at most `cap` Therapists had worked each day and served the same Guests, shared in turn
 * as the Rotation does, each service earning that day's average. An estimate, not a record.
 */
export function staffingWhatIf(days: readonly ShopDay[], dailyMinimum: number, cap = Infinity) {
  let topUp = 0;
  let therapistDays = 0;
  let longDays = 0;
  for (const d of days) {
    const k = Math.min(d.therapists, cap);
    if (k <= 0) continue;
    therapistDays += k;
    if (d.services / k > LONG_DAY_SERVICES) longDays += 1;
    if (!d.services) {
      topUp += k * Math.max(0, dailyMinimum - d.commission / k);
      continue;
    }
    const each = d.commission / d.services;
    const few = Math.floor(d.services / k);
    const extra = d.services % k;
    topUp += extra * Math.max(0, dailyMinimum - (few + 1) * each) + (k - extra) * Math.max(0, dailyMinimum - few * each);
  }
  return { cap, topUp: Math.round(topUp) as Centavos, therapistDays, longDays };
}

export type Insight = { title: string; /** The answer, shown large. */ lead?: string; points?: string[]; /** Numbered, in order. */ steps?: string[]; table?: { head: string[]; rows: string[][] } };

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const monthOf = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' });
/** Whole pesos: the explanation is for reading, the table has the centavos. */
const php = (c: number) => `₱${Math.round(Math.abs(c) / 100).toLocaleString('en-US')}`;
const result = (c: number) => (c < 0 ? `a loss of ${php(c)}` : `a profit of ${php(c)}`);
const one = (x: number) => x.toFixed(1);

const CHECK_FIRST: Insight = {
  title: 'Check these before deciding',
  points: [
    'The minimum wage may already apply to therapists on commission. Ask the DOLE office in Cebu whether it does, how a day is counted, and whether past shortfalls are owed.',
    'Ask DOLE about the two exemptions for small shops: registering as a BMBE (total assets of ₱3 million or less, not counting land), and applying to the Regional Wage Board as a service shop with 10 workers or fewer.',
    'A guaranteed wage can also bring 13th Month Pay, holiday, overtime and night pay, and higher SSS, PhilHealth and Pag-IBIG. None of these are in the figures here.',
  ],
};

/** The report in plain words, for the whole shop: what it says, what could work, and what to do next. */
export function minimumWageInsights(x: {
  wage: number;
  commission: number;
  topUp: number;
  therapistDays: number;
  /** Therapist-days known only from weekly totals, where the top-up is the least it could be. */
  weeklyDays: number;
  profit: number;
  /** Expenses entered but not yet confirmed, which the profit leaves out. */
  pending: number;
  days: readonly ShopDay[];
  months: readonly { month: string; days: number; commission: number }[];
}): Insight[] {
  if (!x.therapistDays) return [];
  const out: Insight[] = [];
  const average = x.commission / x.therapistDays;
  const after = x.profit - x.topUp;
  const least = x.weeklyDays > 0 ? 'at least ' : '';
  if (x.topUp === 0) {
    return [{ title: 'In short', lead: `Every therapist already reached ${php(x.wage)} in these dates, so guaranteeing it would have cost nothing extra.` }, CHECK_FIRST];
  }

  out.push({
    title: 'In short',
    lead:
      x.profit < 0
        ? `The shop already lost ${php(x.profit)} in these dates. Guaranteeing ${php(x.wage)} a day with the same staffing would add ${least}${php(x.topUp)} to that loss.`
        : after < 0
          ? `Not with the staffing in these dates. Guaranteeing ${php(x.wage)} a day would have cost ${least}${php(x.topUp)}, more than the ${php(x.profit)} profit. The shop would have lost ${least}${php(after)}.`
          : `The shop could have paid it, before the other costs listed below. Guaranteeing ${php(x.wage)} a day would have cost ${least}${php(x.topUp)} and left ${x.weeklyDays ? 'at most ' : ''}${php(after)} of the ${php(x.profit)} profit.`,
  });

  const services = x.days.reduce((s, d) => s + d.services, 0);
  const shifts = x.days.reduce((s, d) => s + d.therapists, 0);
  const earned = x.days.reduce((s, d) => s + d.commission, 0);
  const perService = services ? earned / services : 0;
  const now = staffingWhatIf(x.days, x.wage);
  // A past week hides its slow days, so the day-by-day estimate is the fairer figure when it is higher.
  const likely = Math.max(x.topUp, now.topUp);

  const says = [
    average < x.wage
      ? `A therapist earned ${php(average)} a day on average. That is ${php(x.wage - average)} short of ${php(x.wage)}, and the shop would pay the difference.`
      : `A therapist earned ${php(average)} a day on average, above ${php(x.wage)}. The top-up is for slow days only: a good day does not make up for one.`,
  ];
  if (perService && shifts) {
    const has = services / shifts;
    const needs = x.wage / perService;
    says.push(
      has < needs
        ? `One service pays a therapist about ${php(perService)}, so it takes about ${one(needs)} services to reach the minimum. They had ${one(has)} each. The gap comes from too few guests per therapist, not from poor work.`
        : `One service pays a therapist about ${php(perService)}, so it takes about ${one(needs)} services to reach the minimum. They had ${one(has)} each, so it is the sharing and the slow days that fall short.`,
    );
    says.push(`About ${one(shifts / x.days.length)} therapists worked each day. The commission earned could pay ${one(x.commission / x.wage / x.days.length)} of them the minimum.`);
  }
  if (x.months.length > 1) {
    const byPay = [...x.months].filter((m) => m.days).sort((a, b) => a.commission / a.days - b.commission / b.days);
    const low = byPay[0]!;
    const high = byPay.at(-1)!;
    says.push(`The best month was ${monthOf(high.month)} (${php(high.commission / high.days)} a day each) and the slowest was ${monthOf(low.month)} (${php(low.commission / low.days)}).`);
  }
  const slow = slowWeekdays(x.days);
  if (slow) says.push(`The slowest days of the week are ${slow.names.join(' and ')}, with ${one(slow.average)} services per therapist.`);
  if (x.weeklyDays) says.push(`For ${x.weeklyDays} of the ${x.therapistDays} days worked, only weekly totals are known, so the true cost is higher than the top-up shown.${likely > x.topUp ? ` Going by each day’s sales it is nearer ${php(likely)} or more.` : ''}`);
  if (x.pending > 0) says.push(`${php(x.pending)} of expenses are not confirmed yet. They would lower every profit here.`);
  out.push({ title: 'What the numbers say', points: says });

  // Fewer Therapists a day, same Guests.
  const usual = shifts && x.days.length ? Math.ceil(shifts / x.days.length - 0.05) : 0;
  const options = services ? [1, 2, 3, 4].map((less) => usual - less).filter((cap) => cap >= 2).map((cap) => staffingWhatIf(x.days, x.wage, cap)) : [];
  const manageable = (o: (typeof options)[number]) => o.longDays <= x.days.length * 0.1;
  const best = options.find((o) => x.profit - o.topUp >= 0 && manageable(o)) ?? null;
  if (options.length && after < 0) {
    out.push({
      title: 'What if fewer therapists worked each day?',
      points: [
        'This uses the same guests, sales and expenses, shared among fewer therapists. Each one gets more services, so fewer days need a top-up.',
        `“Long days” are days when each would have had more than ${LONG_DAY_SERVICES} services. Guests may be turned away then unless an on-call therapist helps.`,
        'These are estimates. They assume no guest is lost and guests are shared evenly.',
      ],
      table: {
        head: ['Therapists a day', 'Top-up', 'Result', 'Long days', 'Workdays for therapists'],
        rows: options.map((o) => [`At most ${o.cap}`, php(o.topUp), result(x.profit - o.topUp), `${o.longDays} of ${x.days.length}`, `${Math.round((1 - o.therapistDays / shifts) * 100)}% fewer`]),
      },
    });
  }

  const gap = likely - x.profit;
  const steps: string[] = [];
  if (after >= 0) {
    steps.push(
      'Add the other costs listed below to the top-up, with your bookkeeper, and see whether a profit you can live with is left.',
      'Run this report for the slowest three months on their own. The shop must be able to carry those too.',
      'If it still works, choose a start date, put the rule in writing for the therapists, and ask for the payroll to be changed. This report does not change any pay.',
    );
  } else {
    steps.push('Don’t promise a daily minimum yet while staffing stays the same.');
    if (best) {
      steps.push(
        `Try at most ${best.cap} therapists a day for four weeks${slow ? `, starting with ${slow.names.join(' and ')}` : ''}. In these dates that would have left ${result(x.profit - best.topUp)}.`,
        'Rotate the days off so every therapist loses about the same number of days. Talk to them first: in total they would be paid a little more, but for fewer days.',
        'Keep on-call therapists ready for busy days, so guests are not turned away.',
      );
    } else if (options.length) {
      steps.push('Cutting therapists alone is not enough here: the shop would still lose money, or too many days would be too busy. It needs more guests or higher prices as well.');
    }
    if (services && gap > 0) {
      steps.push(`If you would rather keep the same staffing, it takes about ${php(Math.ceil(gap / services / 500) * 500)} more per service just to break even, and only if no guest leaves because of it.`);
    }
    if (perService) steps.push(`Bring in guests on slow days. The number to watch is services per therapist a day: aim for about ${one(x.wage / perService)}.`);
    steps.push('After four weeks, run this report for those dates. If the top-up and the turned-away guests stay low, the guarantee is within reach.');
  }
  out.push({ title: 'What to do next', steps });
  out.push(CHECK_FIRST);
  return out;
}

/** The same in a few lines for one Therapist. */
export function therapistMinimumInsights(x: { name: string; wage: number; commission: number; topUp: number; days: number; weeklyDays: number }): Insight[] {
  if (!x.days) return [];
  const average = x.commission / x.days;
  return [
    {
      title: 'In short',
      lead: x.topUp
        ? `${x.name} earned ${php(average)} a day on average over ${x.days} days. Guaranteeing ${php(x.wage)} would have added ${x.weeklyDays ? 'at least ' : ''}${php(x.topUp)}.`
        : `${x.name} reached ${php(x.wage)} throughout these dates, so no top-up was needed.`,
      points: [
        'A low average usually means there were too few guests to share, not poor work.',
        'To see why, open Sales per therapist for the same dates and compare the number of services and requests.',
        'Choose All staff to see what this means for the shop.',
      ],
    },
  ];
}

/** The one or two weekdays with the fewest services per Therapist, once there are enough weeks to tell. */
function slowWeekdays(days: readonly ShopDay[]): { names: string[]; average: number } | null {
  const by = WEEKDAYS.map((name, i) => {
    const mine = days.filter((d) => new Date(`${d.date}T00:00:00Z`).getUTCDay() === i);
    return { name, count: mine.length, services: mine.reduce((s, d) => s + d.services, 0), shifts: mine.reduce((s, d) => s + d.therapists, 0) };
  }).filter((w) => w.shifts > 0);
  if (by.length < 5 || by.some((w) => w.count < 4)) return null;
  const two = by.sort((a, b) => a.services / a.shifts - b.services / b.shifts).slice(0, 2);
  return { names: two.map((w) => w.name), average: two.reduce((s, w) => s + w.services, 0) / two.reduce((s, w) => s + w.shifts, 0) };
}
