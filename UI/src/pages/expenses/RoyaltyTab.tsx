import { Fragment, useState } from 'react';
import { totalsOf, type Column, type Report } from '@spa/domain';
import { Alert, Badge, Button, Card, Input, td, th } from '../../components/ui';
import { longDate, peso, percent } from '../../lib/format';
import { download } from '../../lib/reports';
import { monthLabel, shiftMonth, useExpenseAction, useRoyalty, useRoyaltyDays, type RoyaltyStatement } from '../../lib/expenses';
import { ReportTable } from '../reports/ReportView';

const DAY_COLUMNS: Column[] = [
  { key: 'date', label: 'Business Day', type: 'date' },
  { key: 'services', label: 'Services paid', type: 'money', definition: 'What guests paid for services that day, after discounts. Voucher redemptions and free services (FOC) add nothing.' },
  { key: 'setAside', label: 'Owner’s Set-aside', type: 'money', definition: 'The owner’s ₱50 on Aromatherapy, Hot Oil and Hot Stone, never more than the service paid. Not part of Gross Sales.' },
  { key: 'gross', label: 'Gross Sales', type: 'money', definition: 'Services paid less the Owner’s Set-aside. Vouchers sold are not counted.' },
];

/** The month's Gross Sales per day, to send with the Royalty; downloads as Excel or CSV. */
function MonthDays({ s }: { s: RoyaltyStatement }) {
  const { data, error } = useRoyaltyDays(s.month);
  if (error) return <Alert>{error.message}</Alert>;
  if (!data) return <p className="text-sm text-stone-500">Loading…</p>;
  const rows = data.days.map((d) => ({ ...d }));
  const report: Report = { title: `Royalty Gross Sales ${monthLabel(s.month)}`, columns: DAY_COLUMNS, rows, totals: totalsOf(DAY_COLUMNS, rows) };
  const total = Number(report.totals!.gross);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-stone-600">
          Gross Sales per day, {longDate(s.monthStart)} – {longDate(s.monthEnd)}. At {percent(s.bp)}: <strong>{peso(Math.round((total * s.bp) / 10_000))}</strong>
          {total !== s.grossSales && <span className="text-amber-800"> · differs from the statement’s {peso(s.grossSales)}: recompute it if sales were corrected</span>}
        </p>
        <div className="flex gap-2">
          <Button variant="secondary" className="h-8" onClick={() => download(report, 'xlsx', s.monthStart, s.monthEnd)}>
            Excel
          </Button>
          <Button variant="secondary" className="h-8" onClick={() => download(report, 'csv', s.monthStart, s.monthEnd)}>
            CSV
          </Button>
        </div>
      </div>
      <ReportTable report={report} />
    </div>
  );
}

function StatementRow({ s, open, onToggle }: { s: RoyaltyStatement; open: boolean; onToggle: () => void }) {
  const act = useExpenseAction();
  const [rate, setRate] = useState(String(s.bp / 100));
  const bp = Math.round(Number(rate) * 100);
  return (
    <Fragment>
      <tr>
        <td className={td}>
          <button type="button" className="font-medium text-teal-800 hover:underline" onClick={onToggle}>
            {open ? '▾' : '▸'} {monthLabel(s.month)}
          </button>
          <span className="block text-xs text-stone-500">
            {longDate(s.monthStart)} – {longDate(s.monthEnd)}
          </span>
          {act.error && <span className="block text-xs text-red-700">{act.error.message}</span>}
        </td>
        <td className={`${td} text-right tabular-nums`}>{peso(s.serviceSales)}</td>
        <td className={`${td} text-right tabular-nums text-stone-600`}>{s.setAside ? `−${peso(s.setAside)}` : '—'}</td>
        <td className={`${td} text-right tabular-nums`}>{s.voucherSales ? peso(s.voucherSales) : '—'}</td>
        <td className={`${td} text-right font-medium tabular-nums`}>{peso(s.grossSales)}</td>
        <td className={`${td} text-right`}>
          {s.status === 'draft' ? (
            <Input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} className="h-8 w-16 text-right" aria-label="Rate (%)" />
          ) : (
            percent(s.bp)
          )}
        </td>
        <td className={`${td} text-right font-semibold tabular-nums`}>{peso(s.amount)}</td>
        <td className={`${td} text-right`}>
          {s.status === 'confirmed' ? (
            <Badge>Paid {s.confirmedAt ? longDate(s.confirmedAt.slice(0, 10)) : ''}</Badge>
          ) : (
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" className="h-8" disabled={act.isPending || !(bp > 0)} onClick={() => act.mutate({ path: `/royalty/${s.month}/compute`, body: { bp } })}>
                Recompute
              </Button>
              <Button className="h-8" disabled={act.isPending} onClick={() => confirm(`Mark the ${monthLabel(s.month)} Royalty of ${peso(s.amount)} as paid?`) && act.mutate({ path: `/royalty/${s.month}/confirm` })}>
                Paid
              </Button>
            </div>
          )}
        </td>
      </tr>
      {open && (
        <tr className="bg-stone-50">
          <td colSpan={8} className="p-3">
            <MonthDays s={s} />
          </td>
        </tr>
      )}
    </Fragment>
  );
}

export function RoyaltyTab() {
  const { data, error } = useRoyalty();
  const act = useExpenseAction();
  const last = data ? shiftMonth(data.current.month, -1) : null;
  const missing = data && last && !data.statements.some((s) => s.month === last);
  const [open, setOpen] = useState<string | null>(null);

  return (
    <div className="space-y-6">
      {error && <Alert>{error.message}</Alert>}
      {data && (
        <Card title={`${monthLabel(data.current.month)} so far`}>
          <p className="text-sm text-stone-600">
            Gross Sales {peso(data.current.grossSales)} ({peso(data.current.serviceSales)} Services − {peso(data.current.setAside)} Owner’s Set-aside) →{' '}
            <strong>{peso(data.current.amount)}</strong> at {percent(data.current.bp)}. The statement is drafted automatically after the month ends.
          </p>
        </Card>
      )}
      <Card
        title="Royalty statements"
        actions={
          missing && (
            <Button disabled={act.isPending} onClick={() => act.mutate({ path: `/royalty/${last}/compute` })}>
              Compute {monthLabel(last!)}
            </Button>
          )
        }
      >
        {act.error && <Alert>{act.error.message}</Alert>}
        <p className="mb-3 text-sm text-stone-500">
          Gross Sales = what guests paid for Services after discounts (not Voucher redemptions or Real FOCs), less the Owner’s Set-aside. Vouchers sold are not counted (statements
          already paid before this change counted them). Click a month for its Gross Sales per day, to send to the franchisor. Each statement is a pending Expense until you mark it paid;
          recompute it if sales were corrected.
        </p>
        {data?.statements.length === 0 ? (
          <p className="text-sm text-stone-500">No statements yet.</p>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-stone-200">
                <th className={th}>Month</th>
                <th className={`${th} text-right`}>Services</th>
                <th className={`${th} text-right`}>Owner’s Set-aside</th>
                <th className={`${th} text-right`}>Vouchers sold</th>
                <th className={`${th} text-right`}>Gross Sales</th>
                <th className={`${th} text-right`}>Rate (%)</th>
                <th className={`${th} text-right`}>Royalty</th>
                <th className={th} />
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {data?.statements.map((s) => (
                <StatementRow key={`${s.month}-${s.computedAt}`} s={s} open={open === s.month} onToggle={() => setOpen(open === s.month ? null : s.month)} />
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
