import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { Badge, Button } from '../../components/ui';
import { Sheet } from '../../components/Sheet';
import { manilaTime } from '../../lib/attendance';
import { useCan } from '../../lib/auth';
import { useCashSummary } from '../../lib/cash';
import { duration, longDate, peso } from '../../lib/format';
import { guestLabel, isNamedReservation, minutesLeft, useDeskAction, type Board, type Booking } from '../../lib/front-desk';
import { DayStatus, RotationPanel, useDayActions, type DayDialog, type RoomAction } from '../HomePage';
import { payLeft, TakePayDialog } from '../payroll/TakePay';
import { useReadyPay } from './CashDialogs';
import { HomeTripsCard } from './HomeTripsCard';
import type { ReservationChange } from './ReservationDialog';

type FoldKey = 'rooms' | 'waiting' | 'home' | 'finished' | 'rotation' | 'money';

type Need = { key: string; tone: 'red' | 'amber' | 'teal'; title: string; detail: string; action: string; run: () => void };

const NEED_TONE = { red: 'bg-red-600', amber: 'bg-amber-500', teal: 'bg-teal-600' } as const;

/** One section folded under its name and count. */
function Fold({ title, sub, open, onToggle, children }: { title: string; sub: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-stone-200 bg-white">
      <button type="button" aria-expanded={open} className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left" onClick={onToggle}>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{title}</span>
          <span className="block text-[13px] text-stone-500">{sub}</span>
        </span>
        <span aria-hidden="true" className={`text-xl text-stone-400 transition-transform ${open ? 'rotate-90' : ''}`}>
          ›
        </span>
      </button>
      {open && <div className="border-t border-stone-100 p-3">{children}</div>}
    </section>
  );
}

const timeLeft = (b: Booking, now: number) => {
  const left = b.endsAt ? minutesLeft(b.endsAt, now) : null;
  return { up: left !== null && left <= 0, text: left === null ? '' : left > 0 ? `${left} min left` : 'Time is up' };
};

/**
 * Front Desk on a phone: what needs doing now on top, each with its button, then everything else folded under
 * its count. The same windows open from here as on a laptop.
 */
export function PhoneDesk({
  board,
  now,
  queue,
  finished,
  notices,
  cash,
  canCash,
  nextAfter,
  onNew,
  onHome,
  onTurnedAway,
  onDay,
  onDone,
  onRoom,
  onStart,
  onChange,
  onPay,
}: {
  board: Board;
  now: number;
  queue: Booking[];
  finished: Booking[];
  notices: ReactNode;
  cash: ReactNode;
  canCash: boolean;
  nextAfter: (b: Booking) => Booking | undefined;
  onNew: (kind: 'walk_in' | 'scheduled') => void;
  onHome: () => void;
  onTurnedAway: () => void;
  onDay: (d: DayDialog) => void;
  onDone: (b: Booking) => void;
  onRoom: (b: Booking, what: RoomAction) => void;
  onStart: (b: Booking) => void;
  onChange: (b: Booking, mode: ReservationChange) => void;
  onPay: (b: Booking) => void;
}) {
  const navigate = useNavigate();
  const act = useDeskAction();
  const day = useDayActions(board, onDay);
  const summary = useCashSummary().data;
  const readyPay = useReadyPay();
  const canItems = useCan('inventory.stock_out');
  const canCards = useCan('sales.manage');
  const [open, setOpen] = useState<ReadonlySet<FoldKey>>(new Set());
  const [taking, setTaking] = useState(false);
  /** The Booking or the page's own extra actions shown in the panel at the bottom. */
  const [sheet, setSheet] = useState<{ kind: 'room' | 'guest'; id: string } | { kind: 'more' } | null>(null);

  const toggle = (k: FoldKey) => setOpen((o) => new Set(o.has(k) ? [...o].filter((x) => x !== k) : [...o, k]));
  const fold = (k: FoldKey) => ({ open: open.has(k), onToggle: () => toggle(k) });
  const show = (k: FoldKey) => {
    setOpen((o) => new Set([...o, k]));
    requestAnimationFrame(() => document.getElementById(`desk-${k}`)?.scrollIntoView({ block: 'start' }));
  };

  const busy = board.rooms.filter((r) => r.active && r.booking).map((r) => ({ room: r, b: r.booking! }));
  // Whoever ends first is on top.
  busy.sort((x, y) => (x.b.endsAt ?? '').localeCompare(y.b.endsAt ?? ''));
  const free = board.rooms.filter((r) => r.active && !r.booking);
  const roomName = (id: number | null) => board.rooms.find((r) => r.id === id)?.name ?? '';
  const tripsBack = board.homeTrips.filter((t) => t.status === 'back');

  const needs: Need[] = [
    ...board.unclosed.map((d): Need => ({ key: `day-${d}`, tone: 'red', title: `${longDate(d)} was never closed`, detail: 'Close it before taking new guests', action: 'Close it', run: () => onDay({ close: d }) })),
    ...(canCash && summary?.reminder === 'hand_over' ? [{ key: 'handover', tone: 'red', title: `Hand over ${peso(summary.salesCash)}`, detail: 'To the owner', action: 'Hand over', run: () => onDay('handover') } as const] : []),
    ...(canCash && summary && summary.topUpDue > 0 ? [{ key: 'top-up', tone: 'amber', title: 'Top up petty cash', detail: `${peso(summary.topUpDue)} short of ₱800`, action: 'Top up', run: () => onDay('top-up') } as const] : []),
    ...(canCash && readyPay ? [{ key: 'pay', tone: 'teal', title: 'Your pay is ready', detail: peso(payLeft(readyPay)), action: 'Take it', run: () => setTaking(true) } as const] : []),
    ...busy
      .filter(({ b }) => timeLeft(b, now).up)
      .map(({ room, b }): Need => ({ key: b.id, tone: 'amber', title: `${room.name} · time is up`, detail: `${b.therapistName} with ${guestLabel(b)}`, action: 'Done', run: () => onDone(b) })),
    ...finished
      .filter((b) => !b.sale)
      .map((b): Need => ({ key: b.id, tone: 'amber', title: `${guestLabel(b)} is not checked out`, detail: `${b.serviceName} · ${b.therapistName}`, action: 'Check out', run: () => onPay(b) })),
    ...(tripsBack.length ? [{ key: 'home', tone: 'amber', title: `${tripsBack.length} home service${tripsBack.length === 1 ? '' : 's'} to check out`, detail: tripsBack.map((t) => t.contactName).join(', '), action: 'See', run: () => show('home') } as const] : []),
    // An Added Service follows the one in the Room; it is not someone waiting at the desk.
    ...queue
      .filter((b) => b.status === 'waiting' && !b.parentBookingId)
      .map((b): Need => ({ key: b.id, tone: 'teal', title: `${guestLabel(b)} is waiting`, detail: `Since ${manilaTime(b.createdAt)}${b.requestedTherapistName ? ` · asked for ${b.requestedTherapistName}` : ''}`, action: 'Start', run: () => onStart(b) })),
    ...queue
      .filter((b) => b.status === 'scheduled' && b.scheduledAt && new Date(b.scheduledAt).getTime() <= now)
      .map((b): Need => ({ key: b.id, tone: 'amber', title: `${guestLabel(b)} is late`, detail: `Booked for ${manilaTime(b.scheduledAt!)}`, action: 'See', run: () => show('waiting') })),
    ...(canItems && board.toReceive.items.length ? [{ key: 'items', tone: 'teal', title: `${board.toReceive.items.length} ${board.toReceive.items.length === 1 ? 'delivery' : 'deliveries'} to receive`, detail: board.toReceive.items.map((t) => `${t.qty} ${t.itemName}`).join(', '), action: 'Receive', run: () => navigate('/inventory?tab=stock') } as const] : []),
    ...(canCards && board.toReceive.voucherRanges.length ? [{ key: 'cards', tone: 'teal', title: 'Voucher cards to receive', detail: board.toReceive.voucherRanges.map((r) => `${r.cards} ${r.serviceName}`).join(', '), action: 'Receive', run: () => navigate('/vouchers') } as const] : []),
  ];

  const next = board.rotation.find((r) => r.staffId === board.next);
  const nextBooked = queue.find((b) => b.status === 'scheduled');
  const acted = sheet && sheet.kind !== 'more' ? board.bookings.find((b) => b.id === sheet.id) : undefined;
  /** Closes the panel, then does what was picked. */
  const pick = (run: () => void) => () => {
    setSheet(null);
    run();
  };
  const call = (b: Booking, path: string) => act.mutate({ path: `/bookings/${b.id}/${path}` });

  const following = acted && nextAfter(acted);

  return (
    <>
      {/* Room under the buttons that stay at the bottom. */}
      <div className="space-y-3 pb-20">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <DayStatus board={board} />
        </div>
        {(day.error || act.error) && <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{(day.error ?? act.error)!.message}</p>}

        <section className="rounded-xl border border-stone-300 bg-white">
          <h2 className="px-4 pt-3 font-semibold">Needs you now ({needs.length})</h2>
          {needs.length === 0 ? (
            <p className="px-4 pt-1 pb-3 text-sm text-stone-500">Nothing right now.</p>
          ) : (
            <ul className="divide-y divide-stone-100">
              {needs.map((n) => (
                <li key={n.key} className="flex items-center gap-3 px-4 py-2.5">
                  <span aria-hidden="true" className={`h-9 w-1.5 shrink-0 rounded ${NEED_TONE[n.tone]}`} />
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 text-[15px] leading-snug font-semibold">{n.title}</span>
                    <span className="block truncate text-[13px] text-stone-600">{n.detail}</span>
                  </span>
                  <Button className="shrink-0 px-3" onClick={n.run}>
                    {n.action}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {notices}

        <Fold title="Rooms" sub={`${busy.length} busy · ${free.length} free`} {...fold('rooms')}>
          <div className="space-y-2">
            {busy.map(({ room, b }) => {
              const left = timeLeft(b, now);
              const then = nextAfter(b);
              return (
                <button key={room.id} type="button" className={`flex w-full items-center gap-3 rounded-xl border-2 p-3 text-left ${left.up ? 'border-amber-400 bg-amber-50' : 'border-teal-600 bg-teal-50'}`} onClick={() => setSheet({ kind: 'room', id: b.id })}>
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs text-stone-600">
                      {room.name}
                      {b.flexMode === 'recliner' && ' (recliner)'}
                    </span>
                    <span className="block truncate text-lg leading-tight font-bold">{b.therapistName}</span>
                    <span className="block truncate text-sm text-stone-700">
                      {guestLabel(b)} · {b.serviceName}
                      {b.topUpMin > 0 && ` + ${duration(b.topUpMin)}`}
                    </span>
                    {then && (
                      <span className="block truncate text-xs font-medium text-teal-800">
                        then {then.serviceName}
                        {then.therapistId !== b.therapistId && ` · ${then.therapistName}`}
                      </span>
                    )}
                  </span>
                  <span className={`shrink-0 text-sm font-semibold tabular-nums ${left.up ? 'text-amber-900' : 'text-teal-800'}`}>{left.text}</span>
                </button>
              );
            })}
            <p className="px-1 text-sm text-stone-700">{free.length ? `Free: ${free.map((r) => r.name).join(', ')}` : 'No free rooms.'}</p>
          </div>
        </Fold>

        <div id="desk-waiting" className="scroll-mt-16">
          <Fold title="Waiting and booked today" sub={queue.length ? `${queue.length} today${nextBooked ? ` · next booked ${manilaTime(nextBooked.scheduledAt!)}` : ''}` : 'No one is waiting'} {...fold('waiting')}>
            {queue.length === 0 ? (
              <p className="px-1 text-sm text-stone-500">No one is waiting.</p>
            ) : (
              <ul className="divide-y divide-stone-100 px-1">
                {queue.map((b) => (
                  <li key={b.id} className="py-3 first:pt-0 last:pb-0">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 font-semibold break-words">{guestLabel(b)}</span>
                      <span className="shrink-0 text-sm text-stone-600 tabular-nums">{manilaTime(b.scheduledAt ?? b.createdAt)}</span>
                    </div>
                    <p className="text-sm text-stone-600">
                      {b.serviceName} · {duration(b.durationMin)}
                      {b.requestedTherapistName && ` · asked for ${b.requestedTherapistName}`}
                      {b.notes && ` · ${b.notes}`}
                    </p>
                    <p className="space-x-1">
                      {b.status === 'scheduled' && <Badge tone="amber">Booked</Badge>}
                      {b.guestIsRegular && <Badge tone="teal">Regular</Badge>}
                      {b.parentBookingId && <Badge tone="teal">Added service · Room {b.roomId} next</Badge>}
                    </p>
                    <div className="mt-2 flex gap-2">
                      {b.status === 'scheduled' ? (
                        <Button className="flex-1" disabled={act.isPending} onClick={() => call(b, 'arrived')}>Arrived</Button>
                      ) : (
                        <Button className="flex-1" onClick={() => onStart(b)}>Start</Button>
                      )}
                      <Button variant="secondary" onClick={() => setSheet({ kind: 'guest', id: b.id })}>More…</Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Fold>
        </div>

        {board.homeTrips.length > 0 && (
          <div id="desk-home" className="scroll-mt-16">
            <Fold title="Home service" sub={`${board.homeTrips.length} today${tripsBack.length ? ` · ${tripsBack.length} to check out` : ''}`} {...fold('home')}>
              <HomeTripsCard trips={board.homeTrips} day={board.day} />
            </Fold>
          </div>
        )}

        <Fold title="Finished today" sub={finished.length ? `${finished.length} · last at ${manilaTime(finished[0]!.doneAt!)}` : 'None yet'} {...fold('finished')}>
          {finished.length === 0 ? (
            <p className="px-1 text-sm text-stone-500">No services finished yet.</p>
          ) : (
            <ul className="divide-y divide-stone-100">
              {finished.map((b) => (
                <li key={b.id} className={`flex items-center gap-3 px-2 py-2.5 ${b.sale ? '' : 'rounded-lg bg-amber-50'}`}>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-medium break-words">
                      {guestLabel(b)} · {b.serviceName}
                    </span>
                    <span className="block text-[13px] text-stone-600">
                      {manilaTime(b.startedAt!)}–{manilaTime(b.doneAt!)} · {b.therapistName}
                      {b.requestedTherapistId === b.therapistId && b.therapistId ? ' (requested)' : ''}
                      {b.roomId && ` · ${roomName(b.roomId)}`}
                    </span>
                    {b.homeTripId && <Badge tone="teal">Home service</Badge>} {b.enteredLate && <Badge tone="amber">Entered late {manilaTime(b.createdAt)}</Badge>}
                  </span>
                  {b.sale ? (
                    <span className="shrink-0 text-sm tabular-nums">{b.sale.discountType === 'complimentary' ? 'Free' : peso(b.sale.amountDue)}</span>
                  ) : (
                    <Button className="shrink-0 px-3" onClick={() => onPay(b)}>Check out</Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Fold>

        <Fold title="Rotation" sub={next ? `Next: ${next.displayName}` : 'No one is free'} {...fold('rotation')}>
          <RotationPanel board={board} />
        </Fold>

        <Fold title="Money and guests today" sub={`Sales ${peso(board.today.sales)} · ${board.today.guests} ${board.today.guests === 1 ? 'guest' : 'guests'}`} {...fold('money')}>
          <dl className="mb-3 space-y-1 px-1 text-sm">
            {(
              [
                ['Sales, vouchers included', peso(board.today.sales)],
                ['Cash in', peso(board.today.cash)],
                ['GCash, not in the drawer', peso(board.today.sales - board.today.cash)],
                ['Guests', String(board.today.guests)],
                ['Turned away', String(board.today.turnedAway)],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="flex justify-between gap-3">
                <dt className="text-stone-600">{label}</dt>
                <dd className="font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          {cash}
        </Fold>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-20 flex gap-2 border-t border-stone-200 bg-white p-3 print:hidden">
        <Button className="h-12 flex-1" onClick={() => onNew('walk_in')}>+ New walk-in</Button>
        <Button variant="secondary" className="h-12" onClick={() => onNew('scheduled')}>Book</Button>
        <Button variant="secondary" className="h-12" onClick={() => setSheet({ kind: 'more' })}>More…</Button>
      </div>

      {sheet?.kind === 'more' && (
        <Sheet title="More" onClose={() => setSheet(null)}>
          <Button variant="secondary" onClick={pick(onHome)}>Home service</Button>
          <button type="button" className="rounded-md bg-amber-500 font-medium text-stone-950" onClick={pick(onTurnedAway)}>
            + Turned away
          </button>
          {day.items.map((i) => (
            <Button key={i.label} variant={i.variant} onClick={pick(i.run)}>
              {i.label}
            </Button>
          ))}
        </Sheet>
      )}

      {sheet?.kind === 'room' && acted?.status === 'in_service' && (
        <Sheet title={`${roomName(acted.roomId)} · ${acted.therapistName}`} sub={`${guestLabel(acted)} · ${acted.serviceName} · ${timeLeft(acted, now).text}`} onClose={() => setSheet(null)}>
          <Button onClick={pick(() => onDone(acted))}>Done · {acted.therapistName}</Button>
          {acted.serviceKind === 'single' && <Button variant="secondary" onClick={pick(() => onRoom(acted, 'top-up'))}>Add time</Button>}
          <Button variant="secondary" onClick={pick(() => onRoom(acted, following ? 'change-service' : 'service-choice'))}>{following ? 'Change the service' : 'Change or add a service'}</Button>
          <Button variant="secondary" onClick={pick(() => onRoom(acted, 'therapist'))}>Change therapist</Button>
          {acted.parentBookingId && !following && <Button variant="danger" onClick={pick(() => onRoom(acted, 'cancel-added'))}>Cancel added service</Button>}
        </Sheet>
      )}

      {sheet?.kind === 'guest' && acted && (acted.status === 'waiting' || acted.status === 'scheduled') && (
        <Sheet title={guestLabel(acted)} sub={`${acted.serviceName} · ${manilaTime(acted.scheduledAt ?? acted.createdAt)}`} onClose={() => setSheet(null)}>
          {acted.status === 'scheduled' && (
            <>
              <Button onClick={pick(() => onStart(acted))}>Start</Button>
              <Button variant="secondary" onClick={pick(() => onChange(acted, 'move'))}>Move</Button>
              {!isNamedReservation(acted) && (
                <Button variant="secondary" onClick={pick(() => confirm(`Mark ${guestLabel(acted)} as a no-show?`) && call(acted, 'no-show'))}>
                  No-show
                </Button>
              )}
            </>
          )}
          <Button variant="danger" onClick={pick(() => onChange(acted, 'cancel'))}>Cancel booking</Button>
        </Sheet>
      )}
      {taking && readyPay && <TakePayDialog slip={readyPay} onClose={() => setTaking(false)} />}
    </>
  );
}
