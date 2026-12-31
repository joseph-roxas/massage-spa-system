import { useState } from 'react';
import { Alert, Badge, Button, Card } from '../../components/ui';
import { manilaTime } from '../../lib/attendance';
import { duration, longDate, peso } from '../../lib/format';
import { useDeskAction } from '../../lib/front-desk';
import { HOME_STATUS_LABELS, type HomeTrip } from '../../lib/home';
import { HomeBookingDialog, HomeCheckoutDialog, LeaveDialog, UnpaidDialog } from './HomeServiceDialogs';

type Open = { trip: HomeTrip; what: 'change' | 'leave' | 'checkout' | 'unpaid' } | null;

const STATUS_TONE = { booked: 'stone', out: 'amber', back: 'red', paid: 'teal', unpaid: 'red', cancelled: 'stone' } as const;

/** Home Services on the Front Desk: booked, out, back to check out, and today's finished ones. */
export function HomeTripsCard({ trips, day }: { trips: HomeTrip[]; day: string }) {
  const act = useDeskAction();
  const [open, setOpen] = useState<Open>(null);
  const withReason = (trip: HomeTrip, path: string, question: string) => {
    const reason = prompt(question);
    if (reason && reason.trim().length >= 3) act.mutate({ path: `/home-trips/${trip.id}/${path}`, body: { reason } });
  };
  if (!trips.length) return null;
  const waiting = trips.filter((t) => t.status === 'back').length;

  return (
    <Card title={`Home service (${trips.length})${waiting ? ` · ${waiting} to check out` : ''}`}>
      {act.error && <Alert>{act.error.message}</Alert>}
      <ul className="divide-y divide-stone-100 text-sm">
        {trips.map((t) => (
          <li key={t.id} className="space-y-1.5 py-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="tabular-nums sm:w-28 text-stone-500">
                {t.businessDay !== day && t.status === 'booked' ? `${longDate(t.businessDay).split(',')[0]} ` : ''}
                {manilaTime(t.scheduledAt)}
              </span>
              <span className="flex-1 font-medium max-sm:order-last max-sm:basis-full">
                {t.contactName} <span className="font-normal text-stone-500">· {t.contactPhone}</span>
                {t.guestFlag && (t.status === 'booked' || t.status === 'out' || t.status === 'back') && (
                  <span className="ml-2" title={t.guestFlag.note ?? undefined}>
                    <Badge tone="red">Unpaid cancellation before</Badge>
                  </span>
                )}
              </span>
              <Badge tone={STATUS_TONE[t.status]}>{HOME_STATUS_LABELS[t.status]}</Badge>
            </div>
            <p className="sm:pl-[7.75rem] text-stone-600">{t.address}</p>
            <ul className="sm:pl-[7.75rem] text-stone-700">
              {(t.status === 'paid' || t.status === 'unpaid' ? t.sales.map((s) => ({ key: s.bookingId, guest: s.guestName, service: s.serviceName, therapist: s.therapistName, extra: peso(s.amountDue) })) : t.lines.map((l) => ({ key: l.id, guest: l.guestName, service: `${l.serviceName} ${duration(l.durationMin)}`, therapist: l.therapistName, extra: null }))).map((l) => (
                <li key={l.key}>
                  {l.guest} · {l.service} · <span className="text-stone-500">{l.therapist}</span>
                  {l.extra && <span className="ml-2 tabular-nums">{l.extra}</span>}
                </li>
              ))}
            </ul>
            {t.notes && <p className="sm:pl-[7.75rem] text-xs text-stone-500">{t.notes}</p>}
            <div className="flex flex-wrap items-center gap-2 sm:pl-[7.75rem]">
              {t.status === 'booked' && (
                <>
                  <Button className="h-8 px-3" onClick={() => setOpen({ trip: t, what: 'leave' })}>They left</Button>
                  <Button variant="secondary" className="h-8 px-3" onClick={() => setOpen({ trip: t, what: 'change' })}>Change</Button>
                  <Button variant="secondary" className="h-8 px-3" onClick={() => withReason(t, 'cancel', `Why is the home service for ${t.contactName} cancelled?`)}>Cancel</Button>
                </>
              )}
              {t.status === 'out' && (
                <>
                  <span className="text-stone-500">Left {manilaTime(t.leftAt!)} · fare {peso(t.fareGiven)}</span>
                  {t.staff.map((s) =>
                    s.backAt ? (
                      <span key={s.staffId} className="text-stone-500">{s.displayName} back {manilaTime(s.backAt)}</span>
                    ) : (
                      <Button key={s.staffId} variant="secondary" className="h-8 px-3" disabled={act.isPending} onClick={() => act.mutate({ path: `/home-trips/${t.id}/back`, body: { staffId: s.staffId } })}>
                        {s.displayName} is back
                      </Button>
                    ),
                  )}
                  {t.staff.filter((s) => !s.backAt).length > 1 && (
                    <Button className="h-8 px-3" disabled={act.isPending} onClick={() => act.mutate({ path: `/home-trips/${t.id}/back`, body: {} })}>All back</Button>
                  )}
                </>
              )}
              {t.status === 'back' && (
                <>
                  <Button className="h-8 px-3" onClick={() => setOpen({ trip: t, what: 'checkout' })}>Check out</Button>
                  <Button variant="danger" className="h-8 px-3" onClick={() => setOpen({ trip: t, what: 'unpaid' })}>Did not pay</Button>
                </>
              )}
              {(t.status === 'paid' || t.status === 'unpaid') && (
                <>
                  <span className="text-stone-600">
                    {t.status === 'paid' ? (
                      <>
                        Paid {peso(t.servicesPaid + t.commute)}
                        {t.commute ? ` (Commute ${peso(t.commute)})` : ''}
                      </>
                    ) : (
                      t.unpaidReason
                    )}
                  </span>
                  <button type="button" className="text-xs text-stone-500 underline" onClick={() => withReason(t, 'undo', `Why undo the checkout for ${t.contactName}? It can then be checked out again.`)}>
                    Undo checkout
                  </button>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
      {open?.what === 'change' && <HomeBookingDialog trip={open.trip} onClose={() => setOpen(null)} />}
      {open?.what === 'leave' && <LeaveDialog trip={open.trip} onClose={() => setOpen(null)} />}
      {open?.what === 'checkout' && <HomeCheckoutDialog trip={open.trip} onClose={() => setOpen(null)} />}
      {open?.what === 'unpaid' && <UnpaidDialog trip={open.trip} onClose={() => setOpen(null)} />}
    </Card>
  );
}
