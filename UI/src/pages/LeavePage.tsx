import { Link } from 'react-router';
import { LEAVE_KIND_NAMES, leaveDaysText } from '@spa/domain';
import { Alert, Badge, Button, Card, td, th } from '../components/ui';
import { longDate, peso } from '../lib/format';
import { leaveName, LEAVE_STATUS_LABELS, LEAVE_STATUS_TONE, useAllLeave, useLeaveAction, type LeaveYear } from '../lib/leave';
import { payWeekEnd } from '../lib/payroll';

const weekText = (start: string) => `${longDate(start)} – ${longDate(payWeekEnd(start))}`;

const DUE_REASON = { year_end: 'End of the year', left: 'Left', role_change: 'Changed role' } as const;

/** Asks for a reason the Receptionist will read; null when dismissed or too short. */
function askReason(question: string): string | null {
  const text = prompt(`${question} The Receptionist sees this reason:`)?.trim();
  if (text === undefined) return null;
  if (text.length < 3) {
    alert('Give a short reason.');
    return null;
  }
  return text;
}

function DueRow({ name, staffId, y }: { name: string; staffId: string; y: LeaveYear & { due: NonNullable<LeaveYear['due']> } }) {
  const act = useLeaveAction();
  const { due } = y;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
      <div className="min-w-64 flex-1">
        <p className="font-semibold">
          {name}: {leaveDaysText(due.unused)} of {y.year} × {peso(due.dailyRate)} = {peso(due.amount)}
        </p>
        <p className="text-xs">
          {DUE_REASON[due.reason]} · earned {leaveDaysText(due.earned)} up to {longDate(due.until)}
          {due.earned < y.allowance * 100 && ` (pro-rated from ${y.allowance})`}, {y.approved} taken
          {y.paidOut > 0 && `, ${leaveDaysText(y.paidOut)} already paid`}.
          {y.pending > 0 && ' Decide the waiting requests first.'}
        </p>
        {act.error && <p className="mt-1 text-red-700">{act.error.message}</p>}
      </div>
      <Button
        disabled={act.isPending || y.pending > 0}
        onClick={() => confirm(`Add ${peso(due.amount)} of unused Service Incentive Leave to ${name}’s next payroll?`) && act.mutate({ path: '/leave/payouts', body: { staffId, year: y.year } })}
      >
        Add to payroll
      </Button>
    </div>
  );
}

/** The Super Admin approves or declines leave, sees what is left, and pays unused leave. */
export function LeavePage() {
  const { data, error } = useAllLeave();
  const act = useLeaveAction();
  if (error) return <Alert>{error.message}</Alert>;
  if (!data) return null;
  const waiting = data.requests.filter((r) => r.status === 'pending').sort((a, b) => a.day.localeCompare(b.day));
  const decided = data.requests.filter((r) => r.status !== 'pending');
  const due = data.people.flatMap((p) => p.years.flatMap((y) => (y.due ? [{ staffId: p.staffId, name: p.displayName, y: { ...y, due: y.due } }] : [])));
  const balances = data.people
    .flatMap((p) =>
      p.years.flatMap((y) => [
        { ...p, year: y.year, leave: LEAVE_KIND_NAMES.incentive, allowance: y.allowance, approved: y.approved, pending: y.pending, left: y.left },
        ...(y.sick ? [{ ...p, year: y.year, leave: LEAVE_KIND_NAMES.sick, allowance: y.allowance, ...y.sick }] : []),
      ]),
    )
    .sort((a, b) => b.year - a.year);

  return (
    // Keeps to the screen on a phone, where the owner may be approving; the tables scroll on their own.
    <div className="w-0 min-w-full space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Leave</h1>
        <p className="text-sm text-stone-600">
          After one year of service the Receptionist has 5 days of Service Incentive Leave and 5 days of Sick Leave each year. Approved paid leave goes on the payroll for its week, or the next one if that is already approved.
        </p>
      </div>
      {act.error && <Alert>{act.error.message}</Alert>}
      {act.data?.warning && <Alert>Saved, but the draft payroll could not be updated: {act.data.warning.message}</Alert>}

      <Card title={`Waiting for your approval (${waiting.length})`}>
        {waiting.length === 0 ? (
          <p className="text-sm text-stone-500">Nothing is waiting.</p>
        ) : (
          <ul className="divide-y divide-stone-100">
            {waiting.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 text-sm">
                <div className="min-w-48 flex-1">
                  <p>
                    <span className="mr-2 font-medium">{longDate(r.day)}</span>
                    <Badge tone={r.kind === 'unpaid' ? 'stone' : 'teal'}>{leaveName(r)}</Badge>
                  </p>
                  <p className="text-stone-600">
                    {r.displayName}: {r.reason}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button className="h-8 px-3" disabled={act.isPending} onClick={() => act.mutate({ path: `/leave/${r.id}/approve` })}>
                    Approve
                  </Button>
                  <Button
                    variant="secondary"
                    className="h-8 px-3"
                    disabled={act.isPending}
                    onClick={() => {
                      const reason = askReason(`Why decline the leave for ${longDate(r.day)}?`);
                      if (reason) act.mutate({ path: `/leave/${r.id}/decline`, body: { reason } });
                    }}
                  >
                    Decline
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {(due.length > 0 || data.payouts.length > 0) && (
        <Card title="Unused Service Incentive Leave in cash">
          <div className="space-y-3">
            {due.map((d) => (
              <DueRow key={`${d.staffId}-${d.y.year}`} {...d} />
            ))}
            {data.payouts.length > 0 && (
              <ul className="divide-y divide-stone-100 text-sm">
                {data.payouts.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-3 py-2">
                    <span className="flex-1">
                      {p.displayName}: {leaveDaysText(p.unused)} of {p.year}, {peso(p.amount)}
                      <Link className="ml-2 text-teal-800 hover:underline" to={`/payroll?week=${p.weekStart}`}>
                        On the payroll for {weekText(p.weekStart)}
                      </Link>
                    </span>
                    {!p.paid && (
                      <button
                        type="button"
                        className="text-xs text-stone-500 underline"
                        disabled={act.isPending}
                        onClick={() => confirm('Take this off the payroll?') && act.mutate({ path: `/leave/payouts/${p.id}`, method: 'DELETE' })}
                      >
                        Take off
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      )}

      {balances.length > 0 && (
        <Card title="Paid leave by year">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-stone-200">
                  <th className={th}>Year</th>
                  <th className={th}>Name</th>
                  <th className={th}>Leave</th>
                  <th className={`${th} text-right`}>Approved</th>
                  <th className={`${th} text-right`}>Waiting</th>
                  <th className={`${th} text-right`}>Left to file</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {balances.map((b) => (
                  <tr key={`${b.staffId}-${b.year}-${b.leave}`}>
                    <td className={td}>{b.year}</td>
                    <td className={td}>{b.displayName}</td>
                    <td className={td}>{b.leave}</td>
                    <td className={`${td} text-right tabular-nums`}>{b.approved}</td>
                    <td className={`${td} text-right tabular-nums`}>{b.pending}</td>
                    <td className={`${td} text-right tabular-nums`}>{b.receptionist ? `${b.left} of ${b.allowance}` : 'No longer the Receptionist'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Card title="Leave decided">
        {decided.length === 0 ? (
          <p className="text-sm text-stone-500">None yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-stone-200">
                  <th className={th}>Day off</th>
                  <th className={th}>Name</th>
                  <th className={th}>Leave</th>
                  <th className={th}>Reason</th>
                  <th className={th}>Status</th>
                  <th className={th} />
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {decided.map((r) => (
                  <tr key={r.id}>
                    <td className={`${td} whitespace-nowrap`}>{longDate(r.day)}</td>
                    <td className={td}>{r.displayName}</td>
                    <td className={td}>{leaveName(r)}</td>
                    <td className={td}>{r.reason}</td>
                    <td className={td}>
                      <Badge tone={LEAVE_STATUS_TONE[r.status]}>{LEAVE_STATUS_LABELS[r.status]}</Badge>
                      {r.decisionNote && <span className="mt-1 block text-xs text-stone-600">{r.decisionNote}</span>}
                      {r.payWeekStart && (
                        <Link className="mt-1 block text-xs text-teal-800 hover:underline" to={`/payroll?week=${r.payWeekStart}`}>
                          On the payroll for {weekText(r.payWeekStart)}
                        </Link>
                      )}
                    </td>
                    <td className={`${td} text-right`}>
                      {r.status === 'approved' && !r.paid && (
                        <Button
                          variant="secondary"
                          className="h-8 px-3"
                          disabled={act.isPending}
                          onClick={() => {
                            const reason = askReason(`Why cancel the leave for ${longDate(r.day)}?`);
                            if (reason) act.mutate({ path: `/leave/${r.id}/cancel`, body: { reason } });
                          }}
                        >
                          Cancel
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
    </div>
  );
}
