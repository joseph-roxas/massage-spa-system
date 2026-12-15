import { useState } from 'react';
import { leaveDaysText } from '@spa/domain';
import { Alert, Badge, Button, Card, Field, FormPanel, Input, Select, td, th } from '../components/ui';
import { longDate } from '../lib/format';
import { LEAVE_KIND_LABELS, LEAVE_STATUS_LABELS, LEAVE_STATUS_TONE, useLeaveAction, useMyLeave, type LeaveKind, type LeaveYear, type MyLeave } from '../lib/leave';
import { payWeekEnd } from '../lib/payroll';

function YearBalance({ y }: { y: LeaveYear }) {
  const box = 'rounded-md bg-stone-50 p-3';
  return (
    <Card title={`Paid leave ${y.year}`}>
      <div className="grid grid-cols-3 gap-3 text-center">
        <div className="rounded-md bg-teal-50 p-3">
          <p className="text-xs text-stone-500">Left to file</p>
          <p className="text-lg font-semibold tabular-nums">
            {y.left} of {y.allowance}
          </p>
        </div>
        <div className={box}>
          <p className="text-xs text-stone-500">Waiting</p>
          <p className="text-lg font-semibold tabular-nums">{y.pending}</p>
        </div>
        <div className={box}>
          <p className="text-xs text-stone-500">Approved</p>
          <p className="text-lg font-semibold tabular-nums">{y.approved}</p>
        </div>
      </div>
      {y.paidOut > 0 && <p className="mt-3 text-sm text-stone-600">{leaveDaysText(y.paidOut)} unused, paid in cash.</p>}
    </Card>
  );
}

function FileLeave({ data }: { data: MyLeave }) {
  const act = useLeaveAction();
  const [day, setDay] = useState('');
  const [picked, setPicked] = useState<LeaveKind>('paid');
  const [reason, setReason] = useState('');
  const [filed, setFiled] = useState<string | null>(null);
  const { limits } = data;
  const year = day.slice(0, 4);
  const tooEarly = day !== '' && day < limits.paidFrom;
  const left = data.years.find((y) => String(y.year) === year)?.left ?? 0;
  const noPaid = day !== '' && (tooEarly || left === 0);
  const kind: LeaveKind = noPaid ? 'unpaid' : picked;
  const hint = tooEarly
    ? `Paid leave starts on ${longDate(limits.paidFrom)}`
    : noPaid
      ? `No paid leave of ${year} is left; you can file unpaid leave`
      : day !== ''
        ? `${left} paid ${left === 1 ? 'day' : 'days'} of ${year} left`
        : undefined;

  return (
    <FormPanel
      onSubmit={(e) => {
        e.preventDefault();
        setFiled(null);
        act.mutate({ path: '/me/leave', body: { day, kind, reason } }, { onSuccess: () => (setFiled(day), setDay(''), setReason(''), setPicked('paid')) });
      }}
    >
      {act.error && <Alert>{act.error.message}</Alert>}
      {filed && <Alert tone="success">Leave filed for {longDate(filed)}. It is now waiting for the owner&rsquo;s approval.</Alert>}
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Day off" hint="One day each; file again for another">
          <Input type="date" required min={limits.from} max={limits.to} value={day} onChange={(e) => setDay(e.target.value)} />
        </Field>
        <Field label="Leave" hint={hint}>
          <Select value={kind} onChange={(e) => setPicked(e.target.value as LeaveKind)}>
            <option value="paid" disabled={noPaid}>
              Paid leave
            </option>
            <option value="unpaid">Unpaid leave</option>
          </Select>
        </Field>
        <div className="sm:col-span-2">
          <Field label="Reason">
            <Input required minLength={3} maxLength={300} placeholder="e.g. family matter, sick" value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </div>
      </div>
      <Button type="submit" disabled={act.isPending}>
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
  return (
    // Keeps to the screen on a phone, where the owner may be approving; the tables scroll on their own.
    <div className="w-0 min-w-full space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">My Leave</h1>
        <p className="text-sm text-stone-600">5 days of paid leave (Service Incentive Leave) each year from January 2027. The owner approves every day, paid or unpaid.</p>
      </div>
      {!data.staff && <Alert tone="info">Your login is not linked to a staff record yet. Ask the owner to link it under Settings → Staff.</Alert>}
      {data.staff && !data.canFile && <Alert tone="info">Only the Receptionist files leave here.</Alert>}
      {data.years.length > 0 && (
        <div className="grid gap-4 lg:grid-cols-2">
          {data.years.map((y) => (
            <YearBalance key={y.year} y={y} />
          ))}
        </div>
      )}
      {data.canFile && (
        <Card title="File leave">
          <FileLeave data={data} />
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
                      <td className={td}>{LEAVE_KIND_LABELS[r.kind]}</td>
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
