import { useEffect, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { businessDayOf, choosesReportDates, monthRange, payWeekOf, previousMonth, tagKey, warnKey, type Column, type Figure, type Insight, type Report, type ReportName, type Row, sortRows, type SortBy } from '@spa/domain';
import { Alert, Button, Card, Checkbox, Field, Input, Select, td, th } from '../../components/ui';
import { useStaff } from '../../lib/catalogue';
import { useClockStaff } from '../../lib/attendance';
import { useCan, useCurrentUser } from '../../lib/auth';
import { longDate, parsePesos, peso, pesosText } from '../../lib/format';
import { useBranding } from '../../lib/branding';
import { useBonusBreakdown } from '../../lib/payroll';
import { download, REPORT_LABELS, useBonusYears, useReport } from '../../lib/reports';
import { ThirteenthPage, usePrintOne, YearEndPage } from '../payroll/BonusPrint';
import { DailyBars, Heatmap, RankedBars } from './Charts';

function presets(today: string): [string, string, string][] {
  const month = today.slice(0, 7);
  const last = monthRange(previousMonth(month));
  return [
    ['Today', today, today],
    ['This week', payWeekOf(today).start, today],
    ['This month', `${month}-01`, today],
    ['Last month', last.start, last.end],
    ['This year', `${today.slice(0, 4)}-01-01`, today],
  ];
}

function cell(c: Column, v: Row[string] | undefined) {
  if (v === null || v === undefined || v === '') return '—';
  if (c.type === 'money') return peso(Number(v));
  // The totals row puts "Total" in the first column, which may be a date column.
  if (c.type === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? longDate(String(v)) : String(v);
  return String(v);
}

// Reports can run to a dozen columns; tighter cells keep them on a laptop screen.
const tightTh = th.replace('px-3', 'px-2');
const tightTd = td.replace('px-3', 'px-2');

/** `action` adds a last column to each row that isn't a subtotal, e.g. Print. */
export function ReportTable({ report, action, sort, onSort }: { report: Report; action?: (row: Row) => ReactNode; sort?: SortBy | null; onSort?: (sort: SortBy) => void }) {
  const num = (c: Column) => c.type === 'int' || c.type === 'money';
  if (!report.rows.length) return <p className="text-sm text-stone-500">Nothing in this range.</p>;
  // A dozen money columns only fit a laptop in smaller type.
  const wide = report.columns.length >= 10;
  const headClass = wide ? tightTh.replace('px-2', 'px-1').replace('tracking-wide', 'tracking-normal') : tightTh;
  const cellClass = wide ? tightTd.replace('text-sm', 'text-xs').replace('px-2', 'px-1') : tightTd;
  return (
    // On a phone the table scrolls sideways by itself, not the whole page: w-0 keeps its width from stretching the page.
    <div className="w-0 min-w-full overflow-x-auto print:w-auto print:overflow-visible">
      <table className="w-full">
        <thead>
          <tr className="border-b border-stone-200">
            {report.columns.map((c) => (
              <th
                key={c.key}
                title={c.definition}
                aria-sort={sort?.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                className={`${headClass} ${num(c) ? 'text-right' : ''} ${c.definition ? 'cursor-help underline decoration-dotted underline-offset-2' : ''} ${c.bold ? 'font-bold text-stone-900' : ''}`}
              >
                {c.sortable && onSort ? (
                  <button
                    type="button"
                    className="py-1 font-semibold uppercase hover:text-stone-900"
                    onClick={() => onSort({ key: c.key, dir: sort?.key === c.key && sort.dir === 'asc' ? 'desc' : 'asc' })}
                  >
                    {c.label} <span aria-hidden="true">{sort?.key !== c.key ? '↕' : sort.dir === 'asc' ? '▲' : '▼'}</span>
                  </button>
                ) : (
                  c.label
                )}
              </th>
            ))}
            {action && <th className={headClass} />}
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {report.rows.map((r, i) => (
            <tr key={i} className={r.rowKind === 'subtotal' ? 'bg-stone-50 font-semibold' : ''}>
              {report.columns.map((c) => {
                const warning = r[warnKey(c.key)];
                return (
                  <td
                    key={c.key}
                    title={warning ? String(warning) : undefined}
                    className={`${cellClass} ${num(c) ? 'whitespace-nowrap text-right tabular-nums' : ''} ${warning ? 'cursor-help font-semibold text-red-700' : c.bold ? 'font-bold text-stone-900' : ''}`}
                  >
                    {cell(c, r[c.key])}
                    {r[tagKey(c.key)] && (
                      <span className="ml-1.5 inline-block whitespace-nowrap rounded bg-teal-50 px-1.5 py-0.5 text-[11px] font-medium text-teal-800 ring-1 ring-teal-200">{r[tagKey(c.key)]}</span>
                    )}
                  </td>
                );
              })}
              {action && <td className={`${cellClass} text-right`}>{r.rowKind === 'subtotal' ? null : action(r)}</td>}
            </tr>
          ))}
        </tbody>
        {report.totals && report.rows.length > 1 && (
          <tfoot>
            <tr className="border-t-2 border-stone-200 font-semibold">
              {report.columns.map((c) => (
                <td key={c.key} className={`${cellClass} ${num(c) ? 'whitespace-nowrap text-right tabular-nums' : ''} ${c.bold ? 'font-bold text-stone-900' : ''}`}>
                  {report.totals![c.key] === null ? '' : cell(c, report.totals![c.key])}
                </td>
              ))}
              {action && <td />}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

/** The key figures above a what-if's table. */
function Figures({ figures }: { figures: Figure[] }) {
  return (
    <dl className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {figures.map((f) => (
        <div key={f.label} className="rounded-md border border-stone-200 px-3 py-2">
          <dt className="text-xs text-stone-500">{f.label}</dt>
          <dd className={`tabular-nums ${f.bold ? 'text-lg font-bold' : 'font-semibold'} ${f.type === 'money' && f.bold && Number(f.value) < 0 ? 'text-red-700' : 'text-stone-900'}`}>
            {f.type === 'money' ? peso(Number(f.value)) : f.value}
          </dd>
          {f.definition && <p className="text-xs text-stone-500">{f.definition}</p>}
        </div>
      ))}
    </dl>
  );
}

/** The report in plain words: the answer first, then why, what could work and what to do. */
function Insights({ insights }: { insights: Insight[] }) {
  // A wide table stretches the page on a phone; the words stay within the screen.
  return (
    <div className="mb-6 max-w-[min(56rem,calc(100vw-4.5rem))] space-y-5 text-sm leading-relaxed text-stone-700">
      {insights.map((i) => (
        <section key={i.title} className={i.lead ? 'rounded-lg border border-teal-200 bg-teal-50 p-4' : ''}>
          <h3 className="mb-1 font-semibold text-stone-900">{i.title}</h3>
          {i.lead && <p className="text-base font-medium text-stone-900">{i.lead}</p>}
          {i.points && (
            <ul className={`list-disc space-y-1 pl-5 ${i.lead ? 'mt-2' : ''}`}>
              {i.points.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          {i.table && (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-stone-200">
                    {i.table.head.map((h) => (
                      <th key={h} className={tightTh}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {i.table.rows.map((r) => (
                    <tr key={r[0]}>
                      {r.map((v, n) => (
                        <td key={i.table!.head[n]} className={`${tightTd} ${v.startsWith('a loss') ? 'text-red-700' : v.startsWith('a profit') ? 'text-teal-800' : ''}`}>{v}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {i.steps && (
            <ol className="list-decimal space-y-1 pl-5">
              {i.steps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
          )}
        </section>
      ))}
    </div>
  );
}

/** What each column means, always under the table so nobody has to remember. */
function Definitions({ columns }: { columns: Column[] }) {
  const defined = columns.filter((c) => c.definition);
  if (!defined.length) return null;
  return (
    <dl className="mt-4 grid gap-x-4 gap-y-1 border-t border-stone-100 pt-3 text-xs text-stone-600 sm:grid-cols-[max-content_1fr]">
      {defined.map((c) => (
        <div key={c.key} className="contents">
          <dt className="font-semibold text-stone-700">{c.label}</dt>
          <dd>{c.definition}</dd>
        </div>
      ))}
    </dl>
  );
}

function Chart({ name, report }: { name: ReportName; report: Report }) {
  switch (name) {
    case 'daily-sales':
      return <DailyBars report={report} valueKey="services" label="Services paid" />;
    case 'therapist-sales':
      return <RankedBars report={report} labelKey="name" valueKey="regular" label="Sales per therapist (Regular Price)" />;
    case 'service-times':
      return <Heatmap report={report} />;
    case 'expenses':
      return <RankedBars report={report} labelKey="category" valueKey="amount" label="Spending by category" />;
    default:
      return null;
  }
}

/**
 * One report with its dates, filters, chart, table and downloads. Used by Reports, Finance and
 * Settings → Promos; `keep` is what the page itself has in the address, e.g. its tab.
 */
export function ReportView({ name, keep }: { name: ReportName; keep: Record<string, string> }) {
  const all = useCan('reports.all');
  const today = businessDayOf(new Date());
  const { data: me } = useCurrentUser();
  const canPickDates = !!me && choosesReportDates(me.role, name);
  const [params, setParams] = useSearchParams();
  // The owner starts on the month, the desk on today; Therapist Commission always starts on today.
  // One day says little about busy hours, so Services by time of day starts on the month for everyone.
  // Promo results starts on the year, so a run that is over still shows.
  // Bonuses go by year, not dates: the newest year with any paid, until another is picked.
  const isBonuses = name === 'bonuses';
  const bonusYears = useBonusYears(isBonuses);
  const bonusYear = Number(params.get('year')) || bonusYears.data?.years[0] || Number(today.slice(0, 4));
  const from = isBonuses ? `${bonusYear}-01-01` : canPickDates ? (params.get('from') ?? (name === 'promo-results' ? `${today.slice(0, 4)}-01-01` : (all && name !== 'therapist-detail') || name === 'service-times' ? `${today.slice(0, 7)}-01` : today)) : today;
  const to = isBonuses ? `${bonusYear}-12-31` : canPickDates ? (params.get('to') ?? today) : today;
  const therapist = params.get('therapist') ?? '';
  const guest = params.get('guest') ?? '';
  const method = params.get('method') ?? '';
  const staffId = params.get('staff') ?? '';
  // By month only means something when the dates cover more than one month.
  const spansMonths = from.slice(0, 7) !== to.slice(0, 7);
  const isWhatIf = name === 'minimum-wage';
  const isPayments = name === 'payroll-payments';
  const source = params.get('source') ?? '';
  const wage = params.get('wage') ?? '';
  const [wageTyped, setWageTyped] = useState(wage ? pesosText(Number(wage)) : '');
  const by = spansMonths && params.get('by') === 'month' ? 'month' : '';
  const set = (patch: Record<string, string>) =>
    setParams(Object.fromEntries(Object.entries({ ...keep, ...(isBonuses ? { year: String(bonusYear) } : { from, to }), therapist, guest, method, staff: staffId, by, wage, source, ...patch }).filter(([, v]) => v)));
  // The Guest box waits for a pause in typing before asking again.
  const [guestTyped, setGuestTyped] = useState(guest);
  useEffect(() => {
    const t = setTimeout(() => guestTyped !== guest && set({ guest: guestTyped }), 400);
    return () => clearTimeout(t);
  });
  const filters = name === 'therapist-detail' ? { therapist } : name === 'payments' ? { guest, method } : name === 'payroll' ? { staff: staffId, by } : isBonuses ? { staff: staffId } : isPayments ? { staff: staffId, source } : isWhatIf ? { staff: staffId, by, wage } : {};
  const { data, error, isFetching } = useReport(name, from, to, filters);
  const staff = useClockStaff();
  const everyone = useStaff(name === 'payroll' || isPayments || isBonuses || isWhatIf);
  // Print reprints one paid bonus exactly as it was handed out.
  const { chosen, print } = usePrintOne();
  const printable = useBonusBreakdown(bonusYear, isBonuses);
  const branding = useBranding();
  // A report with sortable headings starts on the first of them, A to Z; downloads follow what is shown.
  const [picked, setPicked] = useState<SortBy | null>(null);
  const firstSortable = data?.report.columns.find((c) => c.sortable);
  const sort: SortBy | null = picked ?? (firstSortable ? { key: firstSortable.key, dir: 'asc' } : null);
  const report = data && (sort ? { ...data.report, rows: sortRows(data.report.rows, sort) } : data.report);

  const business = branding.data?.businessName ?? 'Payroll';
  const period = printable.data?.yearEnd.period ?? null;
  return (
    <>
      <div className={`space-y-4 ${chosen ? 'print:hidden' : ''}`}>
        {canPickDates && (
          <div className="flex flex-wrap items-end gap-3">
            {isBonuses ? (
              <Field label="Year">
                <Select value={bonusYear} onChange={(e) => set({ year: e.target.value })}>
                  {[...new Set([bonusYear, ...(bonusYears.data?.years ?? [])])]
                    .sort((a, b) => b - a)
                    .map((y) => (
                      <option key={y} value={y}>
                        {y}
                      </option>
                    ))}
                </Select>
              </Field>
            ) : (
              <>
                <Field label="From">
                  <Input type="date" className="w-36 sm:w-40" value={from} max={to} onChange={(e) => e.target.value && set({ from: e.target.value })} />
                </Field>
                <Field label="To">
                  <Input type="date" className="w-36 sm:w-40" value={to} min={from} onChange={(e) => e.target.value && set({ to: e.target.value })} />
                </Field>
              </>
            )}
            {name === 'payments' && (
              <>
                <Field label="Guest">
                  <Input value={guestTyped} placeholder="Any guest" onChange={(e) => setGuestTyped(e.target.value)} />
                </Field>
                <Field label="Payment">
                  <Select value={method} onChange={(e) => set({ method: e.target.value })}>
                    <option value="">Any payment</option>
                    <option value="cash">Cash</option>
                    <option value="gcash">GCash</option>
                    <option value="voucher">Voucher used</option>
                  </Select>
                </Field>
              </>
            )}
            {(name === 'payroll' || isPayments || isBonuses || isWhatIf) && (
              <>
                <Field label="Staff">
                  <Select value={staffId} onChange={(e) => set({ staff: e.target.value })}>
                    <option value="">All staff</option>
                    {[...(everyone.data?.staff ?? [])]
                      .filter((s) => !isWhatIf || s.kind === 'therapist')
                      .sort((a, b) => Number(b.active) - Number(a.active) || a.displayName.localeCompare(b.displayName))
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.displayName}
                          {s.active ? '' : ' (former)'}
                        </option>
                      ))}
                  </Select>
                </Field>
                {(name === 'payroll' || isWhatIf) && spansMonths && (
                  <div className="pb-2">
                    <Checkbox label="By month" checked={by === 'month'} onChange={(e) => set({ by: e.target.checked ? 'month' : '' })} />
                  </div>
                )}
              </>
            )}
            {isPayments && (
              <Field label="Paid from">
                <Select value={source} onChange={(e) => set({ source: e.target.value })}>
                  <option value="">All payments</option>
                  <option value="shop">Shop’s cash</option>
                  <option value="other">Other money</option>
                </Select>
              </Field>
            )}
            {isWhatIf && (
              <Field label="Daily minimum (₱)">
                <div className="w-36">
                  <Input
                    inputMode="decimal"
                    value={wageTyped}
                    placeholder="From Settings"
                    onChange={(e) => setWageTyped(e.target.value)}
                    onBlur={() => set({ wage: parsePesos(wageTyped) ? String(parsePesos(wageTyped)) : '' })}
                    onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                  />
                </div>
              </Field>
            )}
            {name === 'therapist-detail' && (
              <Field label="Therapist">
                <Select value={therapist} onChange={(e) => set({ therapist: e.target.value })}>
                  <option value="">All therapists</option>
                  {staff.data?.staff
                    .filter((s) => s.kind === 'therapist')
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.displayName}
                      </option>
                    ))}
                </Select>
              </Field>
            )}
            <div className={`flex flex-wrap gap-1 pb-0.5 ${isBonuses ? 'hidden' : ''}`}>
              {presets(today).map(([label, f, t]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => set({ from: f, to: t })}
                  className={`rounded-md border px-2.5 py-1.5 text-xs ${from === f && to === t ? 'border-teal-700 bg-teal-50 text-teal-800' : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-50'}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}

        <Card
          title={`${REPORT_LABELS[name].title} · ${isBonuses ? bonusYear : from === to ? longDate(from) : `${longDate(from)} – ${longDate(to)}`}`}
          actions={
            report && (
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" className="h-8" onClick={() => download(report, 'xlsx', from, to)}>
                  Excel
                </Button>
                <Button variant="secondary" className="h-8" onClick={() => download(report, 'csv', from, to)}>
                  CSV
                </Button>
              </div>
            )
          }
        >
          {error && <Alert>{error.message}</Alert>}
          {report && (
            <div className={isFetching ? 'opacity-60' : ''}>
              <Chart name={name} report={report} />
              {report.summary && <Figures figures={report.summary} />}
              {report.insights && <Insights insights={report.insights} />}
              <ReportTable
                report={report}
                sort={sort}
                onSort={setPicked}
                action={
                  isBonuses
                    ? (row) => (
                        <Button variant="secondary" className="h-8" disabled={!printable.data} onClick={() => print(String(row.id))}>
                          Print
                        </Button>
                      )
                    : isPayments
                      ? (row) => (
                          <Link to={`/payroll/${String(row.payrollId)}`} className="text-teal-800 underline">
                            Payslip
                          </Link>
                        )
                      : undefined
                }
              />
              {report.note && <p className="mt-3 text-xs text-stone-500">{report.note}</p>}
              <Definitions columns={report.columns} />
            </div>
          )}
        </Card>
      </div>
      {chosen && (
        <section className="hidden text-sm text-black print:block">
          {printable.data?.yearEnd.people.filter((p) => p.id === chosen).map((p) => <YearEndPage key={p.id} business={business} year={bonusYear} period={period} person={p} />)}
          {printable.data?.thirteenthMonth.people.filter((p) => p.id === chosen).map((p) => <ThirteenthPage key={p.id} business={business} year={bonusYear} person={p} />)}
        </section>
      )}
    </>
  );
}
