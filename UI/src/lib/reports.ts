import { useQuery } from '@tanstack/react-query';
import { columnDefinitions, toCsv, toXlsx, type Report, type ReportName } from '@spa/domain';
import { api } from './api';

export const REPORT_LABELS: Record<ReportName, { title: string; blurb: string }> = {
  'daily-sales': { title: 'Daily sales', blurb: 'Sales, cash in and out, and cash to hand over per day' },
  payments: { title: 'Payments', blurb: 'Each payment: time, guest, amount, cash, GCash or voucher' },
  'therapist-sales': { title: 'Sales per therapist', blurb: 'Services, requests, FOCs and commission' },
  'therapist-detail': { title: 'Therapist Commission', blurb: 'Each service, its price and commission' },
  'therapist-changes': { title: 'Therapist Changes', blurb: 'Who took over a service, and why' },
  guests: { title: 'Guests per day', blurb: 'Walk-ins, scheduled, Senior and PWD, no-shows' },
  'service-times': { title: 'Services by time of day', blurb: 'Which services start at which hour' },
  foc: { title: 'Discounts & FOCs', blurb: 'Senior, PWD, promo, vouchers, complimentary' },
  'promo-results': { title: 'Promo results', blurb: 'Whether each promo brought more guests and paid for itself' },
  payroll: { title: 'Payroll', blurb: 'Pay per person: deductions, net, paid' },
  'payroll-payments': { title: 'Payroll payments', blurb: 'Each payment handed over, from the shop’s cash or not' },
  bonuses: { title: 'Bonuses', blurb: 'Year-end Bonus and 13th Month Pay paid, by year' },
  'minimum-wage': { title: 'Minimum wage what-if', blurb: 'What topping up slow days to the minimum would cost' },
  inventory: { title: 'Inventory', blurb: 'Received, spent, taken out, on hand' },
  expenses: { title: 'Expenses', blurb: 'Spending by category' },
};

/** Reports shown on another page than Reports, and what opens them there. */
export const REPORT_HOMES: Partial<Record<ReportName, { path: string; params: Record<string, string> }>> = {
  payroll: { path: '/finance', params: { tab: 'payroll' } },
  'payroll-payments': { path: '/finance', params: { tab: 'payroll-payments' } },
  bonuses: { path: '/finance', params: { tab: 'bonuses' } },
  'minimum-wage': { path: '/finance', params: { tab: 'minimum-wage' } },
  foc: { path: '/finance', params: { tab: 'foc' } },
  expenses: { path: '/finance', params: { tab: 'expenses' } },
  'promo-results': { path: '/settings/promos', params: { view: 'results' } },
};

/** Filters some reports take besides the dates; empty ones are left out. */
export type ReportFilters = { therapist?: string; guest?: string; method?: string; staff?: string; by?: string; wage?: string; source?: string };

/** Years with December pay already paid, newest first. */
export const useBonusYears = (enabled: boolean) => useQuery({ queryKey: ['bonuses', 'years'], queryFn: () => api<{ years: number[] }>('/bonuses/years'), enabled });

export const useReport = (name: ReportName, from: string, to: string, filters: ReportFilters = {}) =>
  useQuery({
    queryKey: ['reports', name, from, to, filters],
    queryFn: () => {
      const q = new URLSearchParams({ from, to });
      for (const [k, v] of Object.entries(filters)) if (v) q.set(k, v);
      return api<{ report: Report }>(`/reports/${name}?${q}`);
    },
    // Keep the last figures while new dates load, but never another report's rows under this one's chart.
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[1] === name ? prev : undefined),
  });

function save(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Downloads the table as shown, with the totals row last. */
export function download(report: Report, format: 'csv' | 'xlsx', from: string, to: string) {
  const figures = (report.summary ?? []).map((f) => `${f.label}: ${f.type === 'money' ? (Number(f.value) / 100).toFixed(2) : f.value}`);
  const rows = report.totals ? [...report.rows, report.totals] : report.rows;
  const base = `${report.title} ${from === to ? from : `${from} to ${to}`}`;
  const words = (report.insights ?? []).flatMap((i) => [
    i.title.toUpperCase(),
    ...(i.lead ? [i.lead] : []),
    ...(i.points ?? []),
    ...(i.table ? [i.table.head, ...i.table.rows].map((r) => r.join(' | ')) : []),
    ...(i.steps ?? []).map((s, n) => `${n + 1}. ${s}`),
  ]);
  const notes = [...figures, ...words, ...columnDefinitions(report.columns)];
  if (format === 'csv') save(new Blob([toCsv(report.columns, rows, notes)], { type: 'text/csv;charset=utf-8' }), `${base}.csv`);
  else save(new Blob([toXlsx(report.title, report.columns, rows, notes)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${base}.xlsx`);
}
