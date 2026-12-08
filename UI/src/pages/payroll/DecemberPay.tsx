import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { yearEndBonusPayable } from '@spa/domain';
import { Alert, Badge, Button, Card, Field, Input, td, th } from '../../components/ui';
import { longDate, parsePesos, peso, percent, pesosText, todayManila } from '../../lib/format';
import { useBranding } from '../../lib/branding';
import { monthLabel } from '../../lib/expenses';
import { useBonusBreakdown, useBonusSuggestion, useOpeningBasic, usePayrollAction, type MonthAmount, type OpeningBasic, type ThirteenthPerson, type YearEndPerson } from '../../lib/payroll';

const monthsOf = (people: { months: MonthAmount[] }[]) => [...new Set(people.flatMap((p) => p.months.map((m) => m.month)))].sort();
const amountIn = (p: { months: MonthAmount[] }, month: string) => p.months.find((m) => m.month === month)?.amount ?? 0;
const shortMonth = (month: string) => monthLabel(month).replace(/^(\w{3})\w*/, '$1');
const sum = <T,>(rows: T[], f: (r: T) => number) => rows.reduce((t, r) => t + f(r), 0);

/** Who to put on paper: everyone in one card, or one person. */
type Printing = { kind: 'yeb' | 'thirteenth'; ids: string[] } | null;

function PaidCell({ paidAt, children }: { paidAt: string | null; children: ReactNode }) {
  return <>{paidAt ? <Badge>Paid {longDate(paidAt.slice(0, 10))}</Badge> : children}</>;
}

function YearEndTable({ people, year, periodEnd, onPrint }: { people: YearEndPerson[]; year: number; periodEnd: string | null; onPrint: (ids: string[]) => void }) {
  const act = usePayrollAction();
  if (!people.length) return <p className="text-sm text-stone-500">Not computed yet.</p>;
  const months = monthsOf(people);
  const preview = !yearEndBonusPayable(year, periodEnd);
  return (
    <>
      {act.error && <Alert>{act.error.message}</Alert>}
      {people.some((p) => p.stale) && <Alert>Commission changed since this was computed. Compute again before marking anyone paid.</Alert>}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-stone-200">
              <th className={th}>Name</th>
              {months.map((m) => (
                <th key={m} className={`${th} text-right`}>
                  {shortMonth(m)}
                </th>
              ))}
              <th className={`${th} text-right`}>Total commission</th>
              <th className={`${th} text-right`}>Bonus %</th>
              <th className={`${th} text-right`}>Bonus</th>
              <th className={th}>Deferred weeks</th>
              <th className={`${th} text-right`}>Deferred Deductions</th>
              <th className={`${th} text-right`}>Takes home</th>
              <th className={th} />
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {people.map((p) => (
              <tr key={p.id}>
                <td className={td}>{p.displayName}</td>
                {months.map((m) => (
                  <td key={m} className={`${td} text-right tabular-nums`}>
                    {amountIn(p, m) ? peso(amountIn(p, m)) : '—'}
                  </td>
                ))}
                <td className={`${td} text-right tabular-nums`}>{peso(p.total)}</td>
                <td className={`${td} text-right tabular-nums`}>{p.bp ? percent(p.bp) : '—'}</td>
                <td className={`${td} text-right tabular-nums`}>{peso(p.bonus)}</td>
                <td className={td}>{p.deferredWeeks.length ? p.deferredWeeks.map((w) => `Week ${w}`).join(', ') : '—'}</td>
                <td className={`${td} text-right tabular-nums`}>{p.deduction ? `−${peso(p.deduction)}` : '—'}</td>
                <td className={`${td} text-right font-semibold tabular-nums`}>{peso(p.takesHome)}</td>
                <td className={`${td} whitespace-nowrap text-right`}>
                  <span className="inline-flex items-center gap-2">
                    <PaidCell paidAt={p.paidAt}>
                      {preview ? (
                        <span title="Compute again after the cut-off week in December, then mark it paid.">
                          <Badge tone="amber">Preview</Badge>
                        </span>
                      ) : (
                        <Button variant="secondary" className="h-8" disabled={act.isPending || p.stale} onClick={() => act.mutate({ path: `/bonuses/${p.id}/paid` })}>
                          Mark paid
                        </Button>
                      )}
                    </PaidCell>
                    <Button variant="secondary" className="h-8" onClick={() => onPrint([p.id])}>
                      Print
                    </Button>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-stone-200 font-semibold">
              <td className={td}>Total</td>
              {months.map((m) => (
                <td key={m} className={`${td} text-right tabular-nums`}>
                  {peso(sum(people, (p) => amountIn(p, m)))}
                </td>
              ))}
              <td className={`${td} text-right tabular-nums`}>{peso(sum(people, (p) => p.total))}</td>
              <td className={td} />
              <td className={`${td} text-right tabular-nums`}>{peso(sum(people, (p) => p.bonus))}</td>
              <td className={td} />
              <td className={`${td} text-right tabular-nums`}>{peso(sum(people, (p) => p.deduction))}</td>
              <td className={`${td} text-right tabular-nums`}>{peso(sum(people, (p) => p.takesHome))}</td>
              <td className={td} />
            </tr>
          </tfoot>
        </table>
      </div>
    </>
  );
}

/** The Cash Advance to take off the 13th Month Pay, up to what is owed and what is paid. */
function CaDeduction({ person }: { person: ThirteenthPerson }) {
  const act = usePayrollAction();
  const [text, setText] = useState(person.deduction ? pesosText(person.deduction) : '');
  const amount = text.trim() === '' ? 0 : parsePesos(text);
  const max = Math.min(person.caBalance, person.amount);
  if (person.paidAt) return <>{person.deduction ? `−${peso(person.deduction)}` : '—'}</>;
  if (!person.caBalance && !person.deduction) return <span className="text-stone-400">No Cash Advance owed</span>;
  const tooMuch = amount !== null && amount > max;
  return (
    <form
      className="flex items-center justify-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (amount !== null && !tooMuch) act.mutate({ path: `/bonuses/${person.id}/deduction`, method: 'PUT', body: { amount } });
      }}
    >
      <span className="text-xs text-stone-500" title="Cash Advance still owed">
        Owes {peso(person.caBalance)}
      </span>
      <Input inputMode="decimal" aria-label="Cash Advance deduction" value={text} onChange={(e) => setText(e.target.value)} placeholder="0.00" className={`h-8 w-28 text-right ${tooMuch ? 'border-red-500' : ''}`} title={`At most ${peso(max)}`} />
      <Button type="submit" variant="secondary" className="h-8" disabled={amount === null || tooMuch || amount === person.deduction || act.isPending}>
        Save
      </Button>
      {act.error && <span className="text-xs text-red-700">{act.error.message}</span>}
    </form>
  );
}

function ThirteenthTable({ people, onPrint }: { people: ThirteenthPerson[]; onPrint: (ids: string[]) => void }) {
  const act = usePayrollAction();
  if (!people.length) return <p className="text-sm text-stone-500">Not computed yet.</p>;
  const months = monthsOf(people);
  const adjusted = people.some((p) => p.adjustment);
  return (
    <>
      {act.error && <Alert>{act.error.message}</Alert>}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-stone-200">
              <th className={th}>Name</th>
              {months.map((m) => (
                <th key={m} className={`${th} text-right`}>
                  {shortMonth(m)}
                </th>
              ))}
              {adjusted && (
                <th className={`${th} text-right`} title="The basic pay before Go-live you set, less what the Past Payslips show by month.">
                  Adjustment
                </th>
              )}
              <th className={`${th} text-right`}>Total basic pay</th>
              <th className={`${th} text-right`}>13th Month Pay</th>
              <th className={`${th} text-right`}>Cash Advance deduction</th>
              <th className={`${th} text-right`}>Takes home</th>
              <th className={th} />
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {people.map((p) => (
              <tr key={p.id}>
                <td className={td}>{p.displayName}</td>
                {months.map((m) => (
                  <td key={m} className={`${td} text-right tabular-nums`}>
                    {amountIn(p, m) ? peso(amountIn(p, m)) : '—'}
                  </td>
                ))}
                {adjusted && <td className={`${td} text-right tabular-nums`}>{p.adjustment ? peso(p.adjustment) : '—'}</td>}
                <td className={`${td} text-right tabular-nums`}>{peso(p.total)}</td>
                <td className={`${td} text-right tabular-nums`}>{peso(p.amount)}</td>
                <td className={`${td} text-right tabular-nums`}>
                  <CaDeduction key={`${p.id}-${p.deduction}`} person={p} />
                </td>
                <td className={`${td} text-right font-semibold tabular-nums`}>{peso(p.takesHome)}</td>
                <td className={`${td} whitespace-nowrap text-right`}>
                  <span className="inline-flex items-center gap-2">
                    <PaidCell paidAt={p.paidAt}>
                      <Button variant="secondary" className="h-8" disabled={act.isPending} onClick={() => act.mutate({ path: `/bonuses/${p.id}/paid` })}>
                        Mark paid
                      </Button>
                    </PaidCell>
                    <Button variant="secondary" className="h-8" onClick={() => onPrint([p.id])}>
                      Print
                    </Button>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** One portrait page: the months in order, the totals, what comes off, and a line to sign. */
function PrintPage({ business, title, period, name, months, extra, lines, takesHome }: {
  business: string;
  title: string;
  period: string;
  name: string;
  months: MonthAmount[];
  extra?: { label: string; amount: number };
  lines: { label: string; amount: string; strong?: boolean }[];
  takesHome: number;
}) {
  const row = 'flex justify-between border-b border-stone-400 py-1';
  return (
    <article className="break-after-page last:break-after-auto">
      <h1 className="text-lg font-bold">{business}</h1>
      <h2 className="mt-1 text-base font-bold">{title}</h2>
      <p>{period}</p>
      <p className="mt-4 mb-2">
        Name: <span className="font-semibold">{name}</span>
      </p>
      <div className="max-w-md">
        {months.map((m) => (
          <p key={m.month} className={row}>
            <span>{monthLabel(m.month)}</span>
            <span className="tabular-nums">{peso(m.amount)}</span>
          </p>
        ))}
        {extra && (
          <p className={row}>
            <span>{extra.label}</span>
            <span className="tabular-nums">{peso(extra.amount)}</span>
          </p>
        )}
        {lines.map((l) => (
          <p key={l.label} className={`${row} ${l.strong ? 'font-semibold' : ''}`}>
            <span>{l.label}</span>
            <span className="tabular-nums">{l.amount}</span>
          </p>
        ))}
        <p className="flex justify-between border-b-2 border-black py-2 text-base font-bold">
          <span>Takes home</span>
          <span className="tabular-nums">{peso(takesHome)}</span>
        </p>
      </div>
      <div className="mt-16 flex max-w-md justify-between gap-8">
        <p className="flex-1 border-t border-black pt-1">Received by</p>
        <p className="w-40 border-t border-black pt-1">Date</p>
      </div>
    </article>
  );
}

/** What percentage the year can carry. The owner still chooses. */
function Suggestion({ year, onUse }: { year: number; onUse: (percentage: string) => void }) {
  const [share, setShare] = useState('30');
  const shareBp = Math.round(Number(share) * 100);
  const valid = share !== '' && shareBp >= 0 && shareBp <= 10_000;
  const { data, error } = useBonusSuggestion(year, valid ? shareBp : 3000);
  if (error) return <Alert>{error.message}</Alert>;
  if (!data) return null;
  return (
    <div className="mb-4 rounded-md border border-stone-200 bg-stone-50 p-3">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <Field label="Share of profit to give (%)">
          <Input type="number" min={0} max={100} step={1} value={share} onChange={(e) => setShare(e.target.value)} className="w-24" />
        </Field>
        <div className="text-sm">
          <p className="text-stone-500">Profit, {longDate(data.period.start)} to {longDate(data.period.end)}</p>
          <p className="font-semibold tabular-nums">{peso(data.profit)}</p>
        </div>
        <div className="text-sm">
          <p className="text-stone-500">Commission</p>
          <p className="font-semibold tabular-nums">{peso(data.commission)}</p>
        </div>
        <div className="text-sm">
          <p className="text-stone-500">Suggested</p>
          <p className="font-semibold tabular-nums">{data.bp ? percent(data.bp) : 'None'}</p>
        </div>
      </div>
      <p className="mt-2 text-xs text-stone-500">
        Profit is after {peso(data.thirteenthMonth)} 13th Month Pay. Bills for the last month that aren’t entered yet would lower it. Your usual range is 5% to 7%.
      </p>
      {!data.bp && <p className="mt-2 text-sm text-stone-700">There is no profit to share in this period. The choice is still yours.</p>}
      <table className="mt-3 w-full">
        <thead>
          <tr className="border-b border-stone-200">
            <th className={th}>Percentage</th>
            <th className={`${th} text-right`}>Bonus cost</th>
            <th className={`${th} text-right`}>Profit left</th>
            <th className={th} />
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {data.scenarios.map((s) => (
            <tr key={s.bp}>
              <td className={td}>
                {percent(s.bp)}
                {s.bp === data.bp && <span className="ml-2 text-xs text-stone-500">Suggested</span>}
              </td>
              <td className={`${td} text-right tabular-nums`}>{peso(s.cost)}</td>
              <td className={`${td} text-right tabular-nums ${s.left < 0 ? 'text-red-700' : ''}`}>{peso(s.left)}</td>
              <td className={`${td} text-right`}>
                <button type="button" className="text-xs text-stone-500 underline" onClick={() => onUse(String(s.bp / 100))}>
                  Use
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function OpeningBasicRow({ year, person }: { year: number; person: OpeningBasic }) {
  const act = usePayrollAction();
  const [text, setText] = useState(pesosText(person.amount ?? person.suggested));
  const amount = parsePesos(text);
  return (
    <form
      className="mb-4 flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (amount !== null) act.mutate({ path: '/bonuses/opening-basic', method: 'PUT', body: { year, staffId: person.staffId, amount } });
      }}
    >
      <Field label={`${person.displayName}: basic pay before Go-live`}>
        <Input inputMode="decimal" required value={text} onChange={(e) => setText(e.target.value)} className="w-40" />
      </Field>
      <Button type="submit" variant="secondary" disabled={amount === null || act.isPending}>
        {person.amount === null ? 'Set' : 'Save'}
      </Button>
      <p className="basis-full text-xs text-stone-500">
        {person.amount === null ? 'Not set yet. ' : ''}
        The Past Payslips add up to {peso(person.suggested)}, less late and undertime. Add any days they don’t cover.
      </p>
      {act.error && <Alert>{act.error.message}</Alert>}
    </form>
  );
}

/** Year-end Bonus for Therapists and 13th Month Pay for the Receptionist. */
export function DecemberPay() {
  const [year, setYear] = useState(Number(todayManila().slice(0, 4)));
  const { data } = useBonusBreakdown(year);
  const opening = useOpeningBasic(year);
  const branding = useBranding();
  const act = usePayrollAction();
  const yeb = data?.yearEnd.people ?? [];
  const thirteenth = data?.thirteenthMonth.people ?? [];
  const period = data?.yearEnd.period ?? null;
  const lastBp = yeb.find((p) => p.bp)?.bp ?? null;
  const [pct, setPct] = useState('');
  const shown = pct || (lastBp ? String(lastBp / 100) : '');
  const [printing, setPrinting] = useState<Printing>(null);

  // Print once the chosen pages are on the page, then go back to printing everyone.
  useEffect(() => {
    if (!printing) return;
    const done = () => setPrinting(null);
    window.addEventListener('afterprint', done, { once: true });
    window.print();
    return () => window.removeEventListener('afterprint', done);
  }, [printing]);

  function computeYeb(e: FormEvent) {
    e.preventDefault();
    act.mutate({ path: '/bonuses/year-end', body: { year, bp: Math.round(Number(shown) * 100) } });
  }

  const business = branding.data?.businessName ?? 'Payroll';
  const printYeb = !printing || printing.kind === 'yeb' ? yeb.filter((p) => !printing || printing.ids.includes(p.id)) : [];
  const printThirteenth = !printing || printing.kind === 'thirteenth' ? thirteenth.filter((p) => !printing || printing.ids.includes(p.id)) : [];

  return (
    <>
      <div className="space-y-6 print:hidden">
        <div className="flex items-end gap-3">
          <Field label="Year">
            <Input type="number" min={2020} max={2100} value={year} onChange={(e) => setYear(Number(e.target.value))} className="w-28" />
          </Field>
        </div>
        {act.error && <Alert>{act.error.message}</Alert>}

        <Card
          title="Year-end Bonus · Therapists"
          actions={
            yeb.length > 0 && (
              <Button variant="secondary" onClick={() => setPrinting({ kind: 'yeb', ids: yeb.map((p) => p.id) })}>
                Print all
              </Button>
            )
          }
        >
          <p className="mb-3 text-sm text-stone-500">
            Each Therapist’s Commission since last year’s cut-off, through the last finished Pay Week, times the percentage you choose. Commission counts in the month of the day the Service was done. Any Deferred Deductions they still owe come off when you mark it paid.
            On-call Therapists are not included. Computing again keeps bonuses already paid.
            {yeb.length > 0 && !yeb.some((p) => p.paidAt) && !yearEndBonusPayable(year, period?.end ?? null)
              ? ` This is a preview through ${longDate(period!.end)}: compute again after the cut-off week in December before marking any paid, since the first one paid fixes the cut-off.`
              : ''}
            {lastBp ? ` Last computed at ${percent(lastBp)}.` : ''}
          </p>
          <Suggestion key={year} year={year} onUse={setPct} />
          <form onSubmit={computeYeb} className="mb-4 flex flex-wrap items-end gap-3">
            <Field label="Percentage (%)">
              <Input type="number" min={0.01} max={100} step={0.01} required value={shown} onChange={(e) => setPct(e.target.value)} placeholder="E.g. 6" className="w-32" />
            </Field>
            <Button type="submit" disabled={act.isPending || !shown}>
              Compute
            </Button>
          </form>
          <YearEndTable people={yeb} year={year} periodEnd={period?.end ?? null} onPrint={(ids) => setPrinting({ kind: 'yeb', ids })} />
        </Card>

        <Card
          title="13th Month Pay · Receptionist"
          actions={
            <span className="flex gap-2">
              {thirteenth.length > 0 && (
                <Button variant="secondary" onClick={() => setPrinting({ kind: 'thirteenth', ids: thirteenth.map((p) => p.id) })}>
                  Print all
                </Button>
              )}
              <Button variant={thirteenth.length ? 'secondary' : 'primary'} disabled={act.isPending} onClick={() => act.mutate({ path: '/bonuses/thirteenth-month', body: { year } })}>
                {thirteenth.length ? 'Recompute' : 'Compute'}
              </Button>
            </span>
          }
        >
          <p className="mb-3 text-sm text-stone-500">
            The basic pay before Go-live plus the basic pay in {year}’s approved payrolls, divided by 12. Basic pay leaves out overtime, premiums and unworked holiday pay. Each day counts in its own month.
            To take a Cash Advance off, enter the amount and save; it is recorded as a repayment when you mark the pay paid.
          </p>
          {opening.data?.people.map((p) => <OpeningBasicRow key={`${year}-${p.staffId}-${p.amount}-${p.suggested}`} year={year} person={p} />)}
          <ThirteenthTable people={thirteenth} onPrint={(ids) => setPrinting({ kind: 'thirteenth', ids })} />
        </Card>
      </div>

      <section className="hidden text-sm text-black print:block">
        {printYeb.map((p) => (
          <PrintPage
            key={p.id}
            business={business}
            title={`Year-end Bonus ${year}`}
            period={period ? `${longDate(period.start)} to ${longDate(period.end)}` : ''}
            name={p.displayName}
            months={p.months}
            lines={[
              { label: 'Total commission', amount: peso(p.total), strong: true },
              { label: `Bonus (${p.bp ? percent(p.bp) : '—'} of commission)`, amount: peso(p.bonus), strong: true },
              {
                label: `Deferred Deductions${p.deferredWeeks.length ? ` (Week ${p.deferredWeeks.join(', ')})` : ''}`,
                amount: p.deduction ? `−${peso(p.deduction)}` : '—',
              },
            ]}
            takesHome={p.takesHome}
          />
        ))}
        {printThirteenth.map((p) => (
          <PrintPage
            key={p.id}
            business={business}
            title={`13th Month Pay ${year}`}
            period={`January to December ${year}`}
            name={p.displayName}
            months={p.months}
            extra={p.adjustment ? { label: 'Adjustment to the basic pay before Go-live', amount: p.adjustment } : undefined}
            lines={[
              { label: 'Total basic pay', amount: peso(p.total), strong: true },
              { label: '13th Month Pay (total ÷ 12)', amount: peso(p.amount), strong: true },
              { label: 'Cash Advance deduction', amount: p.deduction ? `−${peso(p.deduction)}` : '—' },
            ]}
            takesHome={p.takesHome}
          />
        ))}
      </section>
    </>
  );
}
