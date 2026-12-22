import { useState } from 'react';
import { Link } from 'react-router';
import { Alert, Badge, Button, Card, Field, Input, td, th } from '../components/ui';
import { useCan } from '../lib/auth';
import { manilaTime } from '../lib/attendance';
import { longDate, peso, todayManila } from '../lib/format';
import { useDeskAction } from '../lib/front-desk';
import { HOME_STATUS_LABELS, useHomeTrips } from '../lib/home';

function daysAgo(n: number): string {
  const d = new Date(`${todayManila()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

/**
 * Home Services over a range of days: who, where, what was done and paid. Customers tagged with an Unpaid
 * Cancellation are listed first, for the Super Admin to clear once settled.
 */
export function HomeServicePage() {
  const [from, setFrom] = useState(daysAgo(30));
  const [to, setTo] = useState(todayManila());
  const trips = useHomeTrips(from, to);
  const canClear = useCan('settings.manage');
  const clear = useDeskAction();
  const list = trips.data?.trips ?? [];
  // One line per tagged customer, however many trips they had.
  const flagged = [...new Map(list.filter((t) => t.guestFlag && t.guestId).map((t) => [t.guestId!, t])).values()];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Home Service</h1>
        <p className="text-sm text-stone-500">Book and check out home services on the Front Desk. This page looks up past ones.</p>
      </div>
      {flagged.length > 0 && (
        <Card title="Unpaid cancellations">
          {clear.error && <Alert>{clear.error.message}</Alert>}
          <ul className="divide-y divide-stone-100 text-sm">
            {flagged.map((t) => (
              <li key={t.guestId} className="flex flex-wrap items-center gap-3 py-2">
                <span className="flex-1">
                  <Link to={`/guests/${t.guestId}`} className="font-medium text-teal-800 hover:underline">
                    {t.contactName}
                  </Link>{' '}
                  · {t.contactPhone} · {t.address}
                  <span className="block text-xs text-stone-500">
                    Tagged {longDate(t.guestFlag!.at.slice(0, 10))}: {t.guestFlag!.note}
                  </span>
                </span>
                {canClear && (
                  <Button
                    variant="secondary"
                    className="h-8 px-3"
                    disabled={clear.isPending}
                    onClick={() => confirm(`Clear the Unpaid cancellation tag on ${t.contactName}? The desk stops seeing the warning.`) && clear.mutate({ path: `/home-trips/flags/${t.guestId}/clear` })}
                  >
                    Clear tag
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card>
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <Field label="From">
            <Input type="date" className="w-36 sm:w-40" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="To">
            <Input type="date" className="w-36 sm:w-40" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
        {trips.error && <Alert>{trips.error.message}</Alert>}
        {!trips.data ? (
          <p className="text-sm text-stone-500">Loading…</p>
        ) : list.length === 0 ? (
          <p className="text-sm text-stone-500">No home services in these dates.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-stone-200">
                <tr>
                  <th className={th}>When</th>
                  <th className={th}>Customer</th>
                  <th className={th}>Guests</th>
                  <th className={th}>Status</th>
                  <th className={`${th} text-right`}>Services</th>
                  <th className={`${th} text-right`}>Commute</th>
                  <th className={`${th} text-right`}>Fare given / back</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {list.map((t) => (
                  <tr key={t.id}>
                    <td className={td}>
                      {longDate(t.businessDay)}
                      <span className="block text-xs text-stone-500">{manilaTime(t.scheduledAt)}</span>
                    </td>
                    <td className={td}>
                      {t.contactName} {t.guestFlag && <Badge tone="red">Unpaid cancellation</Badge>}
                      <span className="block text-xs text-stone-500">
                        {t.contactPhone} · {t.address}
                      </span>
                    </td>
                    <td className={td}>
                      {(t.sales.length ? t.sales.map((s) => `${s.guestName} · ${s.serviceName} · ${s.therapistName}`) : t.lines.map((l) => `${l.guestName} · ${l.serviceName} · ${l.therapistName}`)).map((x) => (
                        <span key={x} className="block">
                          {x}
                        </span>
                      ))}
                    </td>
                    <td className={td}>
                      {HOME_STATUS_LABELS[t.status]}
                      {(t.unpaidReason ?? t.cancelReason) && <span className="block text-xs text-stone-500">{t.unpaidReason ?? t.cancelReason}</span>}
                    </td>
                    <td className={`${td} text-right tabular-nums`}>{t.sales.length ? peso(t.servicesPaid) : '—'}</td>
                    <td className={`${td} text-right tabular-nums`}>{t.commute ? peso(t.commute) : '—'}</td>
                    <td className={`${td} text-right tabular-nums`}>{t.fareGiven ? `${peso(t.fareGiven)} / ${peso(t.fareBack)}` : '—'}</td>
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
