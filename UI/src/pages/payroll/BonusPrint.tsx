import { useEffect, useState } from 'react';
import { longDate, peso, percent } from '../../lib/format';
import { monthLabel } from '../../lib/expenses';
import type { MonthAmount, ThirteenthPerson, YearEndPerson } from '../../lib/payroll';

/*
 * December pay on paper: one portrait page per person. The December pay page, Reports → Bonuses and
 * My Pay all print from here, so a paid bonus reprints exactly as it was handed out.
 */

/** "Mar 30 – Apr 5": a Therapist's Pay Week, Monday to Sunday. */
export function weekSpan(monday: string) {
  const day = (iso: string, shift: number) => {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + shift);
    return d.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  };
  return `${day(monday, 0)} – ${day(monday, 6)}`;
}

/** Why the bonus takes Deferred Deductions, in words a Therapist can read on the printout. */
function deferredReason(weeks: { number: number; weekStart: string }[]) {
  const list = weeks.map((w) => `Week ${w.number} (${weekSpan(w.weekStart)})`).join(', ');
  return `SSS, PhilHealth and Pag-IBIG for weeks when your pay was too low to take them or you were away${list ? `: ${list}` : ''}. The shop paid them to the agencies for you, so they come off this bonus.`;
}

/** Why there is a refund, with each agency's part; an agency taken short is said so. */
function refundReason(r: { sss: number; phic: number; pagibig: number }, note: string | null) {
  const all = [['SSS', r.sss], ['PhilHealth', r.phic], ['Pag-IBIG', r.pagibig]] as const;
  const back = all.filter(([, n]) => n > 0).map(([label, n]) => `${label} ${peso(n)}`);
  const short = all.filter(([, n]) => n < 0).map(([label, n]) => `${label} ${peso(-n)}`);
  const parts = `${back.join(' + ')}${short.length ? `, less ${short.join(' and ')} where too little was taken` : ''}`;
  return `Before the new payroll system, SSS, PhilHealth and Pag-IBIG were taken at the same amount every week. Months with five pay weeks took more than your share for that month, and four-week months a little less. This returns the difference for January to November 2026: ${parts}.${note ? ` ${note}` : ''}`;
}

/** One portrait page: the months in order, the totals, what comes off, and a line to sign. */
export function PrintPage({ business, title, period, name, months, extra, lines, takesHome }: {
  business: string;
  title: string;
  period: string;
  name: string;
  months: MonthAmount[];
  extra?: { label: string; amount: number };
  lines: { label: string; amount: string; strong?: boolean; note?: string }[];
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
          <div key={l.label} className="border-b border-stone-400 py-1">
            <p className={`flex justify-between ${l.strong ? 'font-semibold' : ''}`}>
              <span>{l.label}</span>
              <span className="tabular-nums">{l.amount}</span>
            </p>
            {l.note && <p className="mt-0.5 text-xs leading-snug text-stone-700">{l.note}</p>}
          </div>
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

/** A Therapist's Year-end Bonus page, with the reasons for what comes off and what is added. */
export function YearEndPage({ business, year, period, person: p }: { business: string; year: number; period: { start: string; end: string } | null; person: YearEndPerson }) {
  return (
    <PrintPage
      business={business}
      title={`Year-end Bonus ${year}`}
      period={period ? `${longDate(period.start)} to ${longDate(period.end)}` : ''}
      name={p.fullName}
      months={p.months}
      lines={[
        { label: 'Total commission', amount: peso(p.total), strong: true },
        { label: `Bonus (${p.bp ? percent(p.bp) : '—'} of commission)`, amount: peso(p.bonus), strong: true },
        {
          label: 'Deferred Deductions',
          amount: p.deduction ? `−${peso(p.deduction)}` : '—',
          note: p.deduction ? deferredReason(p.deferredWeekStarts) : undefined,
        },
        ...(p.refund ? [{ label: 'Government Deduction Refund', amount: `+${peso(p.refund)}`, note: refundReason(p.refundBy, p.refundNote) }] : []),
      ]}
      takesHome={p.takesHome}
    />
  );
}

/** The Receptionist's 13th Month Pay page. */
export function ThirteenthPage({ business, year, person: p }: { business: string; year: number; person: ThirteenthPerson }) {
  return (
    <PrintPage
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
  );
}

/**
 * One page at a time on paper: `print(id)` puts only that one in the print area, opens the print
 * dialog, and clears it once the dialog closes.
 */
export function usePrintOne() {
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => {
    if (!chosen) return;
    const done = () => setChosen(null);
    window.addEventListener('afterprint', done, { once: true });
    window.print();
    return () => window.removeEventListener('afterprint', done);
  }, [chosen]);
  return { chosen, print: setChosen };
}
