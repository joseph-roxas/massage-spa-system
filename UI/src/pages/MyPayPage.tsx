import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { Alert, Button, Card, td, th } from '../components/ui';
import { longDate, peso } from '../lib/format';
import { useBranding } from '../lib/branding';
import { payWeekEnd, useMyPay, useMyPayslip, usePayrollAction, type MyPay } from '../lib/payroll';
import { ThirteenthPage, usePrintOne, YearEndPage } from './payroll/BonusPrint';
import { PayslipSheet } from './payroll/PayslipPage';
import { payLeft, PayTag, TakePayDialog } from './payroll/TakePay';

const ENTRY_LABEL = { opening: 'Owed before the system', advance: 'Cash Advance', repayment: 'Repaid from payroll', write_off: 'Written off' } as const;

function CashAdvanceHistory({ ca, repayment }: { ca: NonNullable<MyPay['ca']>; repayment: number }) {
  return (
    <Card title="Cash Advances">
      <div className="mb-4 grid grid-cols-3 gap-3 text-center">
        <div className="rounded-md bg-stone-50 p-3">
          <p className="text-xs text-stone-500">Total taken</p>
          <p className="text-lg font-semibold tabular-nums">{peso(ca.totalTaken)}</p>
        </div>
        <div className="rounded-md bg-stone-50 p-3">
          <p className="text-xs text-stone-500">Paid off</p>
          <p className="text-lg font-semibold tabular-nums">{peso(ca.totalRepaid)}</p>
        </div>
        <div className="rounded-md bg-amber-50 p-3">
          <p className="text-xs text-stone-500">Still owed</p>
          <p className="text-lg font-semibold tabular-nums">{peso(ca.balance)}</p>
        </div>
      </div>
      {ca.balance > 0 && <p className="mb-3 text-sm text-stone-600">{peso(Math.min(repayment, ca.balance))} comes off each payroll until it is paid off.</p>}
      {ca.entries.length === 0 ? (
        <p className="text-sm text-stone-500">No Cash Advances.</p>
      ) : (
        <table className="w-full">
          <thead>
            <tr className="border-b border-stone-200">
              <th className={th}>Date</th>
              <th className={th}>What</th>
              <th className={`${th} text-right`}>Amount</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {ca.entries.map((e) => (
              <tr key={e.id}>
                <td className={td}>{longDate(e.date)}</td>
                <td className={td}>
                  {ENTRY_LABEL[e.entry]}
                  {e.weekStart && <span className="text-stone-500"> · week of {longDate(e.weekStart)}</span>}
                  {e.note && <span className="text-stone-500"> · {e.note}</span>}
                </td>
                <td className={`${td} text-right tabular-nums`}>{e.entry === 'repayment' || e.entry === 'write_off' ? `−${peso(e.amount)}` : peso(e.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

/**
 * December pay already paid, one row per year, each printing the same page that was handed out.
 * The Receptionist's 13th Month Pay, and a Year-end Bonus from any time as a Therapist (ADR 0011).
 */
function DecemberPayHistory({ bonuses, onPrint }: { bonuses: MyPay['bonuses']; onPrint: (id: string) => void }) {
  const kinds = [
    {
      key: 'thirteenth',
      title: '13th Month Pay',
      amount: '13th Month Pay',
      less: 'Cash Advance deducted',
      rows: bonuses.flatMap((b) => b.thirteenthMonth.map((p) => ({ year: b.year, id: p.id, amount: p.amount, deduction: p.deduction, takesHome: p.takesHome, paidAt: p.paidAt }))),
    },
    {
      key: 'yeb',
      title: 'Year-end Bonus',
      amount: 'Bonus and refund',
      less: 'Deferred Deductions',
      rows: bonuses.flatMap((b) => b.yearEnd.map((p) => ({ year: b.year, id: p.id, amount: p.bonus + p.refund, deduction: p.deduction, takesHome: p.takesHome, paidAt: p.paidAt }))),
    },
  ].filter((k) => k.rows.length);
  return (
    <>
      {kinds.map((k) => (
        <Card key={k.key} title={k.title}>
          <table className="w-full">
            <thead>
              <tr className="border-b border-stone-200">
                <th className={th}>Year</th>
                <th className={`${th} text-right`}>{k.amount}</th>
                <th className={`${th} text-right`}>{k.less}</th>
                <th className={`${th} text-right`}>Took home</th>
                <th className={th}>Paid on</th>
                <th className={th} />
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {k.rows.map((r) => (
                <tr key={r.id}>
                  <td className={`${td} font-medium`}>{r.year}</td>
                  <td className={`${td} text-right tabular-nums`}>{peso(r.amount)}</td>
                  <td className={`${td} text-right tabular-nums`}>{r.deduction ? `−${peso(r.deduction)}` : '—'}</td>
                  <td className={`${td} text-right font-semibold tabular-nums`}>{peso(r.takesHome)}</td>
                  <td className={td}>{r.paidAt ? longDate(r.paidAt.slice(0, 10)) : '—'}</td>
                  <td className={`${td} text-right`}>
                    <Button variant="secondary" className="h-8" onClick={() => onPrint(r.id)}>
                      Print
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ))}
    </>
  );
}

/** The one page chosen for printing; everything else on My Pay stays off the paper. */
function DecemberPayPrint({ bonuses, chosen }: { bonuses: MyPay['bonuses']; chosen: string | null }) {
  const branding = useBranding();
  const business = branding.data?.businessName ?? 'Payroll';
  return (
    <section className="hidden text-sm text-black print:block">
      {bonuses.map((b) => (
        <div key={b.year}>
          {b.thirteenthMonth
            .filter((p) => p.id === chosen)
            .map((p) => (
              <ThirteenthPage key={p.id} business={business} year={b.year} person={p} />
            ))}
          {b.yearEnd
            .filter((p) => p.id === chosen)
            .map((p) => (
              <YearEndPage key={p.id} business={business} year={b.year} period={b.period} person={p} />
            ))}
        </div>
      ))}
    </section>
  );
}

/** The Receptionist's own approved and released Payslips, taking the pay, and Cash Advances. */
export function MyPayPage() {
  const { data, error } = useMyPay();
  const { chosen, print } = usePrintOne();
  const [taking, setTaking] = useState<MyPay['payslips'][number] | null>(null);
  if (error) return <Alert>{error.message}</Alert>;
  if (!data) return null;
  if (!data.staff) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold">My Pay</h1>
        <Alert tone="info">Your login is not linked to a staff record yet. Ask the owner to link it under Settings → Staff.</Alert>
      </div>
    );
  }
  // Someone whose role changed sees each role's Payslips, labelled (ADR 0011).
  const roles = new Set(data.payslips.map((p) => p.kind)).size > 1;
  return (
    <>
      <div className="space-y-6 print:hidden">
      <h1 className="text-2xl font-semibold">My Pay</h1>
      <Card title="Payslips">
        {data.payslips.length === 0 ? (
          <p className="text-sm text-stone-500">No payslips yet. Each one shows here once the owner approves that week’s pay.</p>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-stone-200">
                <th className={th}>Pay Week</th>
                {roles && <th className={th}>As</th>}
                <th className={th}>Paid on</th>
                <th className={`${th} text-right`}>Net pay</th>
                <th className={th} />
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {data.payslips.map((p) => (
                <tr key={p.id}>
                  <td className={td}>
                    <Link to={`/my-pay/${p.id}`} className="font-medium text-teal-800 hover:underline">
                      {longDate(p.weekStart)} – {longDate(payWeekEnd(p.weekStart))}
                    </Link>
                  </td>
                  {roles && <td className={td}>{p.kind === 'therapist' ? 'Therapist' : p.kind === 'receptionist' ? 'Receptionist' : 'Outside Reliever'}</td>}
                  <td className={td}>{p.releasedAt ? longDate(p.releasedAt.slice(0, 10)) : <PayTag slip={p} />}</td>
                  <td className={`${td} text-right font-semibold tabular-nums`}>{peso(p.net)}</td>
                  <td className={`${td} text-right`}>
                    {payLeft(p) > 0 && (
                      <Button className="h-8" onClick={() => setTaking(p)}>
                        Take pay
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {data.bonuses.length > 0 && <DecemberPayHistory bonuses={data.bonuses} onPrint={print} />}
      {data.pastPayslips.length > 0 && (
        <Card title="Before go-live">
          <table className="w-full">
            <thead>
              <tr className="border-b border-stone-200">
                <th className={th}>Pay Week</th>
                <th className={th}>Paid on</th>
                <th className={`${th} text-right`}>Net pay</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {data.pastPayslips.map((p) => (
                <tr key={p.id}>
                  <td className={td}>
                    <Link to={`/past-payslip/${p.id}`} className="font-medium text-teal-800 hover:underline">
                      {longDate(p.weekStart)} – {longDate(p.weekEnd)}
                    </Link>
                  </td>
                  <td className={td}>{p.paidOn ? longDate(p.paidOn) : '—'}</td>
                  <td className={`${td} text-right font-semibold tabular-nums`}>{peso(p.net)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {data.ca && <CashAdvanceHistory ca={data.ca} repayment={data.staff.caRepayment} />}
      </div>
      {taking && <TakePayDialog slip={taking} onClose={() => setTaking(null)} />}
      <DecemberPayPrint bonuses={data.bonuses} chosen={chosen} />
    </>
  );
}

export function MyPayslipPage() {
  const { id = '' } = useParams();
  const { data, error } = useMyPayslip(id);
  const act = usePayrollAction();
  const [taking, setTaking] = useState(false);
  if (error) return <Alert>{error.message}</Alert>;
  if (!data) return null;
  const { payroll: p, week, removable } = data;
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex items-center justify-between print:hidden">
        <Link to="/my-pay" className="text-sm text-teal-800 hover:underline">
          ← Back to My Pay
        </Link>
        <div className="flex flex-wrap gap-2">
          {payLeft({ ...p, status: p.status === 'released' ? 'released' : 'approved' }) > 0 && <Button onClick={() => setTaking(true)}>Take pay</Button>}
          <Button variant="secondary" onClick={() => window.print()}>
            Print payslip
          </Button>
        </div>
      </div>
      {act.error && <Alert>{act.error.message}</Alert>}
      {p.releases.length > 0 && (
        <section className="rounded-lg border border-stone-200 bg-white p-4 text-sm print:hidden">
          <p className="font-semibold">
            Released {peso(p.paid)} of {peso(p.net)}
          </p>
          <ul className="mt-1 text-stone-600">
            {p.releases.map((r) => (
              <li key={r.id}>
                {longDate(r.businessDay)}: {peso(r.amount)}
                {r.fromShopCash && ' · from the shop’s cash'}
                {removable.includes(r.id) && (
                  <button
                    type="button"
                    className="ml-3 text-teal-800 underline"
                    disabled={act.isPending}
                    onClick={() => confirm(`Remove this ${peso(r.amount)}? Only if you did not take it: the cash must be back in the drawer.`) && act.mutate({ path: `/me/pay-releases/${r.id}`, method: 'DELETE' })}
                  >
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <PayslipSheet payroll={p} week={week} tag={<PayTag slip={{ status: p.status === 'released' ? 'released' : 'approved', net: p.net, paid: p.paid }} />} />
      {taking && <TakePayDialog slip={{ id: p.id, weekStart: p.weekStart, status: 'approved', net: p.net, paid: p.paid }} onClose={() => setTaking(false)} />}
    </div>
  );
}
