import { useState } from 'react';
import { LEAVE_KIND_NAMES, leaveDaysText, type LeaveKind } from '@spa/domain';
import { Alert, Badge, Button, Card, Field, FormPanel, Input, Select, td, th } from '../components/ui';
import { longDate } from '../lib/format';
import { leaveName, LEAVE_STATUS_LABELS, LEAVE_STATUS_TONE, useLeaveAction, useMyLeave, type LeaveYear, type MyLeave } from '../lib/leave';
import { payWeekEnd } from '../lib/payroll';

function Balance({ title, over, left, pending, approved, allowance }: { title: string; over: boolean; left: number; pending: number; approved: number; allowance: number }) {
  return (
    <div>
      <p className="text-sm font-medium">{title}</p>
      <p className="mt-1 text-lg font-semibold tabular-nums">
        {left} of {allowance} {over ? 'unused' : 'left'}
      </p>
      <p className="text-xs text-stone-500">
        {approved} approved · {pending} waiting
      </p>
    </div>
  );
}

function YearBalance({ y, over }: { y: LeaveYear; over: boolean }) {
  return (
    <Card title={`Paid leave ${y.year}`}>
      <div className="grid sm:grid-cols-2 gap-4">
        <Balance title={LEAVE_KIND_NAMES.incentive} over={over} {...y} />
        {y.sick && <Balance title={LEAVE_KIND_NAMES.sick} over={over} allowance={y.allowance} {...y.sick} />}
      </div>
      {y.paidOut > 0 && <p className="mt-3 text-sm text-stone-600">{leaveDaysText(y.paidOut)} of unused Service Incentive Leave paid in cash.</p>}
    </Card>
  );
}

const shiftDay = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysLeft = (n: number, of: string, year: string) => `${n} ${n === 1 ? 'day' : 'days'} of ${of} of ${year} left`;

/** What filing this kind on this day means: what is sent, a line of help, and whether it can be filed at all. */
function choose(picked: LeaveKind, day: string, years: LeaveYear[], limits: NonNullable<MyLeave['limits']>): { kind: LeaveKind; forIllness: boolean; hint?: string; blocked?: boolean } {
  const plain = { kind: picked, forIllness: false };
  if (!day) return plain;
  const year = day.slice(0, 4);
  const y = years.find((x) => String(x.year) === year);
  const incentive = limits.incentiveFrom && day >= limits.incentiveFrom ? (y?.left ?? 0) : 0;
  const sick = limits.sickFrom && day >= limits.sickFrom ? (y?.sick?.left ?? 0) : 0;
  if (picked === 'sick') {
    if (sick) return { ...plain, hint: daysLeft(sick, LEAVE_KIND_NAMES.sick, year) };
    if (incentive) return { kind: 'incentive', forIllness: true, hint: `No Sick Leave is available, so this uses Service Incentive Leave: ${incentive} left` };
    return { ...plain, blocked: true, hint: 'No paid leave is available for this day. It is an unpaid absence, with nothing to file' };
  }
  if (picked === 'unpaid') return incentive ? { ...plain, blocked: true, hint: `Use your Service Incentive Leave first: ${incentive} left in ${year}` } : plain;
  if (incentive) return { ...plain, hint: daysLeft(incentive, LEAVE_KIND_NAMES.incentive, year) };
  return { ...plain, blocked: true, hint: limits.incentiveFrom && day < limits.incentiveFrom ? `Starts on ${longDate(limits.incentiveFrom)}. You can file unpaid leave` : `None of ${year} is left. You can file unpaid leave` };
}

function FileLeave({ limits, years }: { limits: NonNullable<MyLeave['limits']>; years: LeaveYear[] }) {
  const act = useLeaveAction();
  const [day, setDay] = useState('');
  const [picked, setPicked] = useState<LeaveKind>('incentive');
  const [reason, setReason] = useState('');
  const [filed, setFiled] = useState<string | null>(null);
  const ill = picked === 'sick';
  const { kind, forIllness, hint, blocked } = choose(picked, day, years, limits);

  return (
    <FormPanel
      onSubmit={(e) => {
        e.preventDefault();
        setFiled(null);
        act.mutate({ path: '/me/leave', body: { day, kind, forIllness, reason } }, { onSuccess: () => (setFiled(day), setDay(''), setReason('')) });
      }}
    >
      {act.error && <Alert>{act.error.message}</Alert>}
      {filed && <Alert tone="success">Leave filed for {longDate(filed)}. It is now waiting for the owner&rsquo;s approval.</Alert>}
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Leave" hint={hint}>
          <Select
            value={picked}
            onChange={(e) => {
              // Sick days are past or today and the others ahead, so a date picked for one doesn't suit the other.
              if ((e.target.value === 'sick') !== ill) setDay('');
              setPicked(e.target.value as LeaveKind);
            }}
          >
            {(['incentive', 'sick', 'unpaid'] as const).map((k) => (
              <option key={k} value={k}>
                {LEAVE_KIND_NAMES[k]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={ill ? 'Day you were sick' : 'Day off'} hint={ill ? 'File within 2 days of coming back to work' : 'At least one day ahead, one day each'}>
          <Input type="date" required min={ill ? (limits.sickOpenFrom ?? undefined) : shiftDay(limits.today, 1)} max={ill ? limits.today : limits.to} value={day} onChange={(e) => setDay(e.target.value)} />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Reason">
            <Input required minLength={3} maxLength={300} placeholder={ill ? 'e.g. fever' : 'e.g. family matter, rest'} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </div>
      </div>
      <Button type="submit" disabled={act.isPending || blocked}>
        File leave
      </Button>
    </FormPanel>
  );
}

/** The Receptionist's own leave: what is left, filing a day, and every day filed. */
export function MyLeavePage() {
  const { data, error } = useMyLeave();
  const withdraw = useLeaveAction();
  if (error) return <Alert>{error.message}</Alert>;
  if (!data) return null;
  // Last year stays while its unused days are being paid; older years are done.
  const thisYear = Number(data.limits?.today.slice(0, 4) ?? 0);
  const years = data.years.filter((y) => y.year >= thisYear - 1);
  return (
    // Keeps to the screen on a phone, where the owner may be approving; the tables scroll on their own.
    <div className="w-0 min-w-full space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">My Leave</h1>
        <p className="text-sm text-stone-600">5 days of Service Incentive Leave and 5 days of Sick Leave each year, after one year of service. Sick Leave starts in January 2027. The owner approves every day.</p>
      </div>
      {!data.staff && <Alert tone="info">Your login is not linked to a staff record yet. Ask the owner to link it under Settings → Staff.</Alert>}
      {data.staff && !data.canFile && <Alert tone="info">Only the Receptionist files leave here.</Alert>}
      {years.length > 0 && (
        <div className="grid gap-4 lg:grid-cols-2">
          {years.map((y) => (
            <YearBalance key={y.year} y={y} over={y.year < thisYear} />
          ))}
        </div>
      )}
      {data.canFile && data.limits && !data.limits.incentiveFrom && <Alert tone="info">Your hire date is missing, and paid leave needs one year of service. Ask the owner to add it under Settings → Staff.</Alert>}
      {data.canFile && data.limits && (
        <Card title="File leave">
          <FileLeave limits={data.limits} years={data.years} />
        </Card>
      )}
      {data.staff && (
        <Card title="Leave filed">
          {withdraw.error && <Alert>{withdraw.error.message}</Alert>}
          {data.requests.length === 0 ? (
            <p className="text-sm text-stone-500">No leave filed yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-stone-200">
                    <th className={th}>Day</th>
                    <th className={th}>Leave</th>
                    <th className={th}>Reason</th>
                    <th className={th}>Status</th>
                    <th className={th} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {data.requests.map((r) => (
                    <tr key={r.id}>
                      <td className={`${td} whitespace-nowrap`}>{longDate(r.day)}</td>
                      <td className={td}>{leaveName(r)}</td>
                      <td className={td}>{r.reason}</td>
                      <td className={td}>
                        <Badge tone={LEAVE_STATUS_TONE[r.status]}>{LEAVE_STATUS_LABELS[r.status]}</Badge>
                        {r.decisionNote && <span className="mt-1 block text-xs text-stone-600">{r.decisionNote}</span>}
                        {r.payWeekStart && (
                          <span className="mt-1 block text-xs text-stone-600">
                            On the pay for {longDate(r.payWeekStart)} – {longDate(payWeekEnd(r.payWeekStart))}
                          </span>
                        )}
                      </td>
                      <td className={`${td} text-right`}>
                        {r.status === 'pending' && (
                          <Button
                            variant="secondary"
                            className="h-8 px-3"
                            disabled={withdraw.isPending}
                            onClick={() => confirm(`Withdraw your leave for ${longDate(r.day)}?`) && withdraw.mutate({ path: `/me/leave/${r.id}/withdraw` })}
                          >
                            Withdraw
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
