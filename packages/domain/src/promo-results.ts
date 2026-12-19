import type { IsoDate } from './calendar';
import { WEEKDAY_NAMES } from './catalogue';
import type { Insight } from './minimum-wage';
import { weekdayOf } from './payroll';

/** One finished day the shop was open. `timed` when its Sales are known one by one, not only as a Daily Summary. */
export type PromoDay = { date: IsoDate; guests: number; sales: number; commission: number; timed: boolean };
export type DayAverage = { guests: number; sales: number; /** Sales less Commission. */ kept: number };

/** A run needs this many open days before it is judged. */
export const PROMO_MIN_DAYS = 14;
/** Fewer earlier stretches than this can't show what an ordinary up or down is. */
const MIN_STRETCHES = 8;

const shift = (d: IsoDate, by: number): IsoDate => new Date(Date.parse(`${d}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a: IsoDate, b: IsoDate) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

export function averageDay(days: readonly PromoDay[]): DayAverage | null {
  if (!days.length) return null;
  const mean = (of: (d: PromoDay) => number) => days.reduce((s, d) => s + of(d), 0) / days.length;
  return { guests: mean((d) => d.guests), sales: mean((d) => d.sales), kept: mean((d) => d.sales - d.commission) };
}

/**
 * An ordinary day for the days of a run: the same weekdays in the `weeks` before `from`, in the same mix.
 * `skip` leaves out Holidays and days a Promo ran. Null unless every weekday has at least two such days.
 */
export function normalDay(days: readonly PromoDay[], run: readonly PromoDay[], from: IsoDate, weeks: number, skip: (date: IsoDate) => boolean): DayAverage | null {
  if (!run.length) return null;
  const before = days.filter((d) => d.date < from && d.date >= shift(from, -7 * weeks) && !skip(d.date));
  const byWeekday = new Map<number, DayAverage>();
  for (const w of new Set(run.map((d) => weekdayOf(d.date)))) {
    const mine = before.filter((d) => weekdayOf(d.date) === w);
    if (mine.length < 2) return null;
    byWeekday.set(w, averageDay(mine)!);
  }
  const mean = (k: keyof DayAverage) => run.reduce((s, d) => s + byWeekday.get(weekdayOf(d.date))![k], 0) / run.length;
  return { guests: mean('guests'), sales: mean('sales'), kept: mean('kept') };
}

const change = (now: number, normal: number) => (normal > 0 ? now / normal - 1 : null);

/**
 * The shop's usual ups and downs: how far Guests a day moved from normal, either way, in 4 of 5 ordinary
 * stretches of `length` days before the run. Null without enough history.
 */
export function usualSwing(days: readonly PromoDay[], length: number, weekdays: readonly number[], before: IsoDate, skip: (date: IsoDate) => boolean): number | null {
  const first = days.reduce<IsoDate | null>((m, d) => (!m || d.date < m ? d.date : m), null);
  if (!first) return null;
  const moves: number[] = [];
  for (let start = shift(first, 28); shift(start, length) <= before; start = shift(start, 7)) {
    const end = shift(start, length);
    const all = days.filter((d) => d.date >= start && d.date < end && weekdays.includes(weekdayOf(d.date)));
    const plain = all.filter((d) => !skip(d.date));
    if (!plain.length || plain.length < all.length / 2) continue;
    const normal = normalDay(days, plain, start, 4, skip);
    const move = normal && change(averageDay(plain)!.guests, normal.guests);
    if (move !== null) moves.push(Math.abs(move));
  }
  if (moves.length < MIN_STRETCHES) return null;
  return moves.sort((a, b) => a - b)[Math.ceil(moves.length * 0.8) - 1]!;
}

export type PromoRun = {
  from: IsoDate;
  /** The last finished day counted. */
  to: IsoDate;
  weekdays: readonly number[];
  /** It can still be used. */
  running: boolean;
  /** Sales that used it, and what they took off. Known only for days with Sales recorded one by one. */
  used: number;
  discounts: number;
};
export type PromoVerdict = 'worth_it' | 'not_worth_it' | 'too_early';
export const PROMO_VERDICTS: Record<PromoVerdict, string> = { worth_it: 'Worth it', not_worth_it: 'Not worth it', too_early: 'Too early to tell' };

/**
 * One run against ordinary days. Extra Guests are worth what the shop usually keeps of a Guest after
 * Commission; the run was worth it when that beats the Discounts given. Never judged on a short run, or
 * on a change no bigger than the usual ups and downs.
 */
export function promoResult(run: PromoRun, days: readonly PromoDay[], skip: (date: IsoDate) => boolean) {
  const open = days.filter((d) => d.date >= run.from && d.date <= run.to && run.weekdays.includes(weekdayOf(d.date)));
  const during = averageDay(open);
  const normal = normalDay(days, open, run.from, 4, skip);
  const normal8 = normalDay(days, open, run.from, 8, skip);
  const swing = usualSwing(days, daysBetween(run.from, run.to) + 1, run.weekdays, run.from, skip);
  // 52 weeks back, so the weekdays match.
  const yearAgo = new Set(open.map((d) => shift(d.date, -364)));
  const lastYearDays = days.filter((d) => yearAgo.has(d.date));
  const lastYear = lastYearDays.length * 2 >= open.length ? averageDay(lastYearDays) : null;

  // Discounts from before Sales were recorded one by one are estimated from the days that have them.
  const timed = open.filter((d) => d.timed).length;
  const cost = timed ? Math.round((run.discounts * open.length) / timed) : null;
  const keptPerGuest = normal && normal.guests > 0 ? normal.kept / normal.guests : null;
  const move = during && normal ? change(during.guests, normal.guests) : null;
  const extraGuests = during && normal ? (during.guests - normal.guests) * open.length : null;
  const brought = extraGuests !== null && keptPerGuest !== null ? Math.round(extraGuests * keptPerGuest) : null;
  /** More Guests a day than normal needed to pay for the Discounts. */
  const breakEven = cost !== null && keptPerGuest && keptPerGuest > 0 && open.length ? cost / keptPerGuest / open.length : null;

  const figures = { open: open.length, during, normal, normal8, lastYear, move, swing, cost, costEstimated: timed < open.length, extraGuests, brought, breakEven };
  const early = (why: string) => ({ ...figures, verdict: 'too_early' as PromoVerdict, why });
  if (open.length < PROMO_MIN_DAYS) return early(`it has ${open.length} day${open.length === 1 ? '' : 's'} of results and needs at least ${PROMO_MIN_DAYS}.`);
  if (move === null) return early('there are not enough regular days in the 4 weeks before it to compare with.');
  if (swing === null) return early('there is not enough history before it to know the shop’s usual ups and downs.');
  if (Math.abs(move) <= swing) return early(`guests changed by ${signedPercent(move)}, and a stretch this long often moves by up to ${Math.round(swing * 100)}% either way without a promo.`);
  if (brought === null || cost === null) return early('the discounts given are not recorded for these dates.');
  return { ...figures, verdict: (brought > cost ? 'worth_it' : 'not_worth_it') as PromoVerdict, why: '' };
}
export type PromoResult = ReturnType<typeof promoResult>;

/** "+12%", "-3%". */
export function signedPercent(x: number): string {
  const p = Math.round(x * 100);
  return `${p > 0 ? '+' : ''}${p === 0 ? 0 : p}%`;
}
const one = (x: number) => x.toFixed(1);
const php = (c: number) => `₱${Math.round(Math.abs(c) / 100).toLocaleString('en-US')}`;
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long' });

/** The same three averages for only the Promo's hours; a normal is null when times aren't known that far back. */
export type PromoHours = { during: DayAverage | null; normal: DayAverage | null; normal8: DayAverage | null };

/** One run in plain words: the verdict, then the figures behind it. */
export function promoRunInsight(title: string, run: PromoRun, r: PromoResult, hours: PromoHours): Insight {
  const soFar = run.running ? ' so far' : '';
  const cost = r.cost === null ? '' : `${r.costEstimated ? 'about' : 'the'} ${php(r.cost)} of discounts`;
  const extra = r.extraGuests === null || !r.open ? 0 : r.extraGuests / r.open;
  const lead =
    r.verdict === 'too_early'
      ? `Too early to tell: ${r.why}`
      : r.verdict === 'worth_it'
        ? `Worth it${soFar}. About ${one(extra)} more guests came each day than normal (${signedPercent(r.move!)}). They brought in about ${php(r.brought!)} after commission, more than ${cost}.`
        : extra > 0
          ? `Not worth it${soFar}. About ${one(extra)} more guests came each day than normal (${signedPercent(r.move!)}), but they brought in only about ${php(r.brought!)} after commission, less than ${cost}.`
          : `Not worth it${soFar}. Fewer guests came than normal (${signedPercent(r.move!)}), and ${cost} did not pay for themselves.`;

  const points = [
    `${run.used} service${run.used === 1 ? '' : 's'} used it, with ${php(run.discounts)} of discounts.${r.costEstimated && r.cost !== null ? ` Some of its days are from before go-live, when its discounts were not recorded; for all its days it would be about ${php(r.cost)}.` : ''}`,
  ];
  if (r.breakEven && r.extraGuests !== null) points.push(`To pay for itself it needed about ${one(r.breakEven)} more guests a day than normal. It had ${one(Math.abs(extra))} ${extra >= 0 ? 'more' : 'fewer'}.`);
  if (hours.during && hours.normal) {
    const inHours = change(hours.during.guests, hours.normal.guests);
    if (inHours !== null && inHours > 0 && r.move !== null && r.move <= 0) points.push('More guests came in its hours but not over the whole day, so some may only have changed the time they came.');
  } else if (hours.during) points.push('Its hours can’t be compared yet: there are not enough regular days with service times before it. Times are recorded from go-live on.');
  if (r.lastYear && r.during) points.push(`On the same days a year earlier there were ${one(r.lastYear.guests)} guests and ${php(r.lastYear.sales)} a day.`);

  const row = (label: string, key: 'guests' | 'sales', x: PromoHours) => {
    const show = (a: DayAverage | null) => (a ? (key === 'guests' ? one(a.guests) : php(a.sales)) : '—');
    const against = (a: DayAverage | null) => {
      const c = x.during && a ? change(x.during[key], a[key]) : null;
      return c === null ? '—' : signedPercent(c);
    };
    return [label, show(x.during), show(x.normal), against(x.normal), show(x.normal8), against(x.normal8)];
  };
  return {
    title,
    lead,
    points,
    table: {
      head: ['Each day', 'With the promo', '4 weeks before', 'Change from 4', '8 weeks before', 'Change from 8'],
      rows: [row('Guests, whole day', 'guests', r), row('Sales, whole day', 'sales', r), row('Guests in its hours', 'guests', hours), row('Sales in its hours', 'sales', hours)],
    },
  };
}

/** The slowest weekdays and months in these ordinary days, and how to run a Promo so it can be judged. */
export function promoTiming(days: readonly PromoDay[]): Insight | null {
  const group = (key: (d: PromoDay) => string, least: number) => {
    const by = new Map<string, number[]>();
    for (const d of days) by.set(key(d), [...(by.get(key(d)) ?? []), d.guests]);
    return [...by]
      .filter(([, g]) => g.length >= least)
      .map(([name, g]) => ({ name, guests: g.reduce((s, x) => s + x, 0) / g.length }))
      .sort((a, b) => a.guests - b.guests);
  };
  const week = group((d) => WEEKDAY_NAMES[weekdayOf(d.date)]!, 4);
  const months = group((d) => d.date.slice(0, 7), 20);
  if (week.length < 7) return null;
  const say = (list: { name: string; guests: number }[], name = (x: string) => x) => list.map((x) => `${name(x.name)} (${one(x.guests)} a day)`).join(', ');
  const points = [`Slowest days of the week: ${say(week.slice(0, 3))}. Busiest: ${say(week.slice(-2).reverse())}.`];
  if (months.length >= 6) points.push(`Slowest months: ${say(months.slice(0, 3), monthName)}. Busiest: ${say(months.slice(-2).reverse(), monthName)}.`);
  return {
    title: 'When to run one again',
    points,
    steps: [
      'Choose the slow days. On busy days a discount mostly goes to guests who would have come anyway.',
      'In Settings → Promos press Run again, then pick the weekdays and new dates. Each run keeps its own results.',
      `Let it run for at least ${PROMO_MIN_DAYS} open days: two weeks if it runs every day, five weeks for three days a week. Longer is easier to judge.`,
      'Leave four weeks without a promo before it, so there are regular days to compare with.',
    ],
  };
}
