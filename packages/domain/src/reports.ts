import { toManila } from './calendar';
import type { Insight } from './minimum-wage';
import type { Role } from './permissions';

/** Every report is a table: typed columns and rows keyed by column. */
export type ColumnType = 'text' | 'int' | 'money' | 'date';
/** `definition` explains the column in plain words, under the table and on its header; `bold` makes a key figure easy to spot. */
export type Column = { key: string; label: string; type: ColumnType; definition?: string; bold?: boolean; /** Its heading can be pressed to sort the table. */ sortable?: boolean };
export type Row = Record<string, string | number | null>;

/**
 * The row key holding a warning for column `key`: the cell shows in red and the
 * text explains why. Not a column, so it is never exported.
 */
export const warnKey = (key: string) => `${key}:warn`;
/**
 * The row key holding a short tag for column `key`, such as "Home service": shown as a badge
 * beside the cell, and in brackets after it in a download.
 */
export const tagKey = (key: string) => `${key}:tag`;
/** The tag on a report row for a Home Service. */
export const HOME_SERVICE_TAG = 'Home service';
/** A key figure shown above the table, e.g. the profit a what-if leaves. */
export type Figure = { label: string; value: string | number; type: 'money' | 'text'; definition?: string; bold?: boolean };
export type Report = { title: string; columns: Column[]; rows: Row[]; totals?: Row; note?: string; summary?: Figure[]; /** The report explained in plain words. */ insights?: Insight[] };

export const REPORTS = [
  'daily-sales',
  'payments',
  'therapist-sales',
  'therapist-detail',
  'therapist-changes',
  'guests',
  'service-times',
  'foc',
  'promo-results',
  'payroll',
  'payroll-payments',
  'bonuses',
  'minimum-wage',
  'inventory',
  'expenses',
] as const;
export type ReportName = (typeof REPORTS)[number];

/** What a Reliever may run: today only, except where `choosesReportDates` says otherwise. */
export const DAILY_REPORTS: readonly ReportName[] = ['daily-sales', 'payments', 'guests', 'service-times'];

/** What the Receptionist may run, for any dates. */
export const RECEPTIONIST_REPORTS: readonly ReportName[] = [...DAILY_REPORTS, 'therapist-detail', 'therapist-changes'];

export function reportsFor(role: Role): readonly ReportName[] {
  return role === 'super_admin' ? REPORTS : role === 'receptionist' ? RECEPTIONIST_REPORTS : DAILY_REPORTS;
}

/**
 * The shared Reliever Login may be used by a Therapist, so it stays on today's figures. Services by
 * time of day is open to any dates: it has only counts, no money and no names.
 */
export const choosesReportDates = (role: Role, report: ReportName) => role !== 'reliever' || report === 'service-times';

export type SortBy = { key: string; dir: 'asc' | 'desc' };
/** Rows in order of one column. Empty cells go last either way; equal ones keep their order. */
export function sortRows(rows: readonly Row[], { key, dir }: SortBy): Row[] {
  return [...rows].sort((a, b) => {
    const [x, y] = [a[key] ?? null, b[key] ?? null];
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    const order = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'en', { sensitivity: 'base', numeric: true });
    return dir === 'asc' ? order : -order;
  });
}

/** "Label: definition" for each column that has one, in column order. */
export function columnDefinitions(columns: readonly Column[]): string[] {
  return columns.filter((c) => c.definition).map((c) => `${c.label}: ${c.definition}`);
}

/** Sums the money and count columns of `rows`. */
export function totalsOf(columns: readonly Column[], rows: readonly Row[], label = 'Total'): Row {
  const out: Row = {};
  columns.forEach((c, i) => {
    if (c.type === 'int' || c.type === 'money') out[c.key] = rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0);
    else out[c.key] = i === 0 ? label : null;
  });
  return out;
}

/** `rows`, already grouped by `groupKey`, with a marked subtotal after each group. One group needs none. */
export function withSubtotals(columns: readonly Column[], rows: readonly Row[], groupKey: string): Row[] {
  const groups = new Map<unknown, Row[]>();
  for (const r of rows) groups.set(r[groupKey], [...(groups.get(r[groupKey]) ?? []), r]);
  if (groups.size < 2) return [...rows];
  return [...groups.values()].flatMap((group) => [...group, { ...totalsOf(columns, group, 'Subtotal'), rowKind: 'subtotal' }]);
}

/** The Manila hour (0–23) a Service started. */
export function manilaHour(iso: string): number {
  return Number(toManila(new Date(iso)).time.slice(0, 2));
}

/**
 * Services × hour of day they started: how busy each hour is for each Service.
 * Hours run from the earliest to the latest seen, wrapping past midnight
 * (a 1am start sorts after 11pm).
 */
export function serviceTimes(starts: readonly { service: string; startedAt: string }[]): { hours: number[]; rows: { service: string; counts: Record<number, number>; total: number }[] } {
  const order = (h: number) => (h < 6 ? h + 24 : h);
  const byService = new Map<string, Record<number, number>>();
  const seen = new Set<number>();
  for (const s of starts) {
    const h = manilaHour(s.startedAt);
    seen.add(h);
    const counts = byService.get(s.service) ?? {};
    counts[h] = (counts[h] ?? 0) + 1;
    byService.set(s.service, counts);
  }
  const hours = [...seen].sort((a, b) => order(a) - order(b));
  const span = hours.length ? Array.from({ length: order(hours.at(-1)!) - order(hours[0]!) + 1 }, (_, i) => (order(hours[0]!) + i) % 24) : [];
  const rows = [...byService]
    .map(([service, counts]) => ({ service, counts, total: Object.values(counts).reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.total - a.total || a.service.localeCompare(b.service));
  return { hours: span, rows };
}

export const FOC_LABELS = {
  senior: 'Senior Citizen (20%)',
  pwd: 'PWD (20%)',
  promo: 'Promo',
  voucher_paid: 'Voucher, paid · Prepaid FOC',
  voucher_free: 'Voucher, free 5+1 · Real FOC',
  complimentary: 'Complimentary · Real FOC',
  unpaid: 'Unpaid cancellation · Real FOC',
} as const;
export type FocGroup = keyof typeof FOC_LABELS;

/** Which FOC / Discount group a sale belongs to, or null for a full-price sale. */
export function focGroup(discountType: string, focKind: string): FocGroup | null {
  switch (discountType) {
    case 'senior':
    case 'pwd':
    case 'promo':
    case 'complimentary':
    case 'unpaid':
      return discountType;
    case 'voucher':
      return focKind === 'real' ? 'voucher_free' : 'voucher_paid';
    default:
      return null;
  }
}
