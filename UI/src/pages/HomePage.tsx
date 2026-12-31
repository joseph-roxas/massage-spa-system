import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { lastFinishedFirst } from '@spa/domain';
import { Alert, Badge, Button, Card } from '../components/ui';
import { Modal } from '../components/Modal';
import { useCan, useCurrentUser } from '../lib/auth';
import { manilaTime } from '../lib/attendance';
import { duration, HOLIDAY_LABELS, longDate, peso } from '../lib/format';
import { guestLabel, isNamedReservation, minutesLeft, useBoard, useDeskAction, useOnCallOwed, useReliefOwed, type Board, type Booking } from '../lib/front-desk';
import { useIsPhone } from '../lib/phone';
import { useDayAction } from '../lib/sales';
import { AddOnCallDialog } from './front-desk/AddOnCallDialog';
import { CancelAddedDialog } from './front-desk/CancelAddedDialog';
import { AddServiceDialog } from './front-desk/AddServiceDialog';
import { CheckoutDialog } from './front-desk/CheckoutDialog';
import { HomeBookingDialog } from './front-desk/HomeServiceDialogs';
import { HomeTripsCard } from './front-desk/HomeTripsCard';
import { CashReminder, HandoverButton, HandoverDialog, TopUpDialog } from './front-desk/CashDialogs';
import { CashOutDialog, DayCloseDialog, EarlyCloseDialog } from './front-desk/DayDialogs';
import { SellVouchersDialog } from './front-desk/SellVouchersDialog';
import { PhoneDesk } from './front-desk/PhoneDesk';
import { NewBookingDialog } from './front-desk/NewBookingDialog';
import { ReservationDialog, type ReservationChange } from './front-desk/ReservationDialog';
import { ChangeServiceDialog, ChangeTherapistDialog, ServiceChoiceDialog, ServiceTopUpDialog } from './front-desk/ServiceChangeDialogs';
import { StartDialog } from './front-desk/StartDialog';
import { TurnedAwayDialog } from './front-desk/TurnedAwayDialog';

/** Re-renders every 30s so countdowns stay current between board refreshes. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

const tileButton = 'truncate rounded border border-teal-700 px-1 py-1 text-xs font-medium text-teal-800 hover:bg-white';

export type RoomAction = 'top-up' | 'service-choice' | 'change-service' | 'therapist' | 'cancel-added';

function RoomTile({
  room,
  now,
  next,
  onDone,
  onChange,
}: {
  room: Board['rooms'][number];
  now: number;
  /** The Added Service waiting to follow in this Room. */
  next: Booking | undefined;
  onDone: (b: Booking) => void;
  onChange: (b: Booking, what: RoomAction) => void;
}) {
  const b = room.booking;
  if (!room.active) {
    return (
      <div className="rounded-lg border border-dashed border-stone-300 p-3 text-sm text-stone-400">
        <p className="font-medium">{room.name}</p>
        <p>Closed</p>
      </div>
    );
  }
  if (!b) {
    return (
      <div className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
        <p className="font-medium">{room.name}</p>
        <p className="text-emerald-700">Free</p>
      </div>
    );
  }
  const left = b.endsAt ? minutesLeft(b.endsAt, now) : null;
  return (
    <div className={`rounded-lg border p-3 text-sm ${left !== null && left <= 0 ? 'border-amber-400 bg-amber-50' : 'border-teal-600 bg-teal-50'}`}>
      <p className="text-xs font-medium text-stone-600">
        {room.name} {b.flexMode === 'recliner' && <span className="text-stone-500">(recliner)</span>}
      </p>
      <p className="truncate text-xl font-bold leading-tight text-stone-900" title={b.therapistName ?? undefined}>
        {b.therapistName}
      </p>
      <p className="mt-1 truncate">
        {guestLabel(b)} {b.guestIsRegular && <Badge tone="teal">Regular</Badge>}
      </p>
      <p className="truncate text-xs text-stone-600">
        {b.serviceCode}
        {b.topUpMin > 0 && ` + ${duration(b.topUpMin)}`}
      </p>
      {next && <p className="truncate text-xs font-medium text-teal-800">then {next.serviceCode}{next.therapistId !== b.therapistId ? ` · ${next.therapistName}` : ''}</p>}
      <p className="mt-1 text-xs font-medium tabular-nums">{left === null ? '' : left > 0 ? `${left} min left` : 'Time is up'}</p>
      <div className="mt-2 grid grid-cols-2 gap-1">
        {b.serviceKind === 'single' && (
          <button type="button" className={tileButton} onClick={() => onChange(b, 'top-up')}>
            Add time
          </button>
        )}
        {/* With a service already following, the only thing left to do is change this one. */}
        <button type="button" className={tileButton} onClick={() => onChange(b, next ? 'change-service' : 'service-choice')}>
          Service
        </button>
        <button type="button" className={`${tileButton} ${b.serviceKind === 'single' ? 'col-span-2' : ''}`} onClick={() => onChange(b, 'therapist')}>
          Therapist
        </button>
        <button type="button" className="col-span-2 truncate rounded bg-teal-700 px-2 py-1 text-xs font-medium text-white hover:bg-teal-800" onClick={() => onDone(b)}>
          Done · {b.therapistName}
        </button>
        {/* An Added Service can be called off before it is paid; the last one first. */}
        {b.parentBookingId && !next && (
          <button type="button" className="col-span-2 text-xs text-stone-500 underline" onClick={() => onChange(b, 'cancel-added')}>
            Cancel added service
          </button>
        )}
      </div>
    </div>
  );
}

export function RotationPanel({ board }: { board: Board }) {
  const canAddOnCall = useCan('staff.add_on_call');
  const [addingOnCall, setAddingOnCall] = useState(false);
  return (
    <Card
      title="Rotation"
      actions={
        <span className="flex gap-3">
          {canAddOnCall && (
            <button type="button" className="text-sm font-medium text-teal-700 hover:underline" onClick={() => setAddingOnCall(true)}>
              + On-call
            </button>
          )}
          <Link to="/clock" className="text-sm font-medium text-teal-700 hover:underline">
            Clock-in Screen
          </Link>
        </span>
      }
    >
      {board.rotation.length === 0 ? (
        <p className="text-sm text-stone-500">No therapists clocked in yet.</p>
      ) : (
        <ol className="space-y-2">
          {board.rotation.map((r) => (
            <li key={r.staffId} className={`flex items-center gap-3 rounded-md px-2 py-1.5 ${r.staffId === board.next ? 'bg-teal-50' : ''}`}>
              <span className="w-5 text-center font-semibold tabular-nums text-stone-400">{r.position}</span>
              <span className="flex-1 font-medium">
                {r.displayName} {r.therapistClass === 'lmt' && <Badge tone="teal">LMT</Badge>} {r.isOnCall && <Badge tone="amber">On-call</Badge>}
              </span>
              {r.staffId === board.next && <span className="text-xs font-semibold text-teal-800">Next</span>}
              {r.outOnHome ? (
                <Badge tone="amber">Home service</Badge>
              ) : r.status === 'in_service' ? (
                <Badge tone="amber">Busy</Badge>
              ) : r.reservedFor ? (
                <Badge tone="red">Reserved {manilaTime(r.reservedFor)}</Badge>
              ) : (
                <Badge>Free</Badge>
              )}
            </li>
          ))}
        </ol>
      )}
      <p className="mt-3 text-xs text-stone-500">Done sends a therapist to the back, even if the guest asked for them. An LMT goes first from clock-in until their first service is done.</p>
      {addingOnCall && <AddOnCallDialog onClose={() => setAddingOnCall(false)} />}
    </Card>
  );
}

function QueueLine({ b, onStart, onChange }: { b: Booking; onStart: (b: Booking) => void; onChange: (b: Booking, mode: ReservationChange) => void }) {
  const act = useDeskAction();
  const call = (path: string, body?: unknown) => act.mutate({ path: `/bookings/${b.id}/${path}`, body });
  return (
    <li className="flex items-center gap-3 py-2.5">
      <div className="w-16 text-sm tabular-nums text-stone-500">{b.scheduledAt ? manilaTime(b.scheduledAt) : manilaTime(b.createdAt)}</div>
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">
          {guestLabel(b)} {b.guestIsRegular && <Badge tone="teal">Regular</Badge>} {b.status === 'scheduled' && <Badge tone="amber">Booked</Badge>}{' '}
          {b.parentBookingId && <Badge tone="teal">Added service · Room {b.roomId} next</Badge>}
        </p>
        <p className="truncate text-xs text-stone-500">
          {b.serviceName} · {duration(b.durationMin)}
          {b.requestedTherapistName && ` · asked for ${b.requestedTherapistName}`}
          {b.notes && ` · ${b.notes}`}
        </p>
      </div>
      {b.status === 'scheduled' && (
        <>
          <Button variant="secondary" className="h-8 px-3" onClick={() => call('arrived')}>Arrived</Button>
          {!isNamedReservation(b) && (
            <Button variant="secondary" className="h-8 px-3" onClick={() => confirm(`Mark ${guestLabel(b)} as a no-show?`) && call('no-show')}>
              No-show
            </Button>
          )}
          <Button variant="secondary" className="h-8 px-3" onClick={() => onChange(b, 'move')}>Move</Button>
        </>
      )}
      <Button className="h-8 px-3" onClick={() => onStart(b)}>Start</Button>
      <button type="button" className="text-xs text-stone-500 underline" onClick={() => onChange(b, 'cancel')}>
        Cancel
      </button>
      {act.error && <span className="text-xs text-red-700">{act.error.message}</span>}
    </li>
  );
}

/** What the Super Admin sent to the shop that nobody has received yet; it goes once everything is received. */
function ToReceive({ waiting }: { waiting: Board['toReceive'] }) {
  const canItems = useCan('inventory.stock_out');
  const canCards = useCan('sales.manage');
  const items = canItems ? waiting.items : [];
  const ranges = canCards ? waiting.voucherRanges : [];
  if (!items.length && !ranges.length) return null;
  const names = items.map((t) => `${t.qty} ${t.itemName}`);
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border-2 border-sky-300 bg-sky-50 px-4 py-3 text-sky-950">
      <div className="flex-1">
        <p className="font-semibold">
          {[items.length ? `${items.length} ${items.length === 1 ? 'delivery' : 'deliveries'} to receive` : null, ranges.length ? `${ranges.length} voucher ${ranges.length === 1 ? 'range' : 'ranges'} to receive` : null]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <p className="text-sm">
          {[names.length ? `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}` : null, ...ranges.map((r) => `${r.cards} ${r.serviceName} voucher cards`)]
            .filter(Boolean)
            .join(' · ')}
          . Count them, then confirm what arrived.
        </p>
      </div>
      {items.length > 0 && (
        <Link to="/inventory?tab=stock" className="rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800">
          Receive items
        </Link>
      )}
      {ranges.length > 0 && (
        <Link to="/vouchers" className="rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800">
          Receive vouchers
        </Link>
      )}
    </div>
  );
}

export type DayDialog = 'cash-outs' | 'early-close' | 'vouchers' | 'handover' | 'top-up' | { close: string } | null;

export type DayActionItem = { label: string; variant: 'secondary' | 'alarm'; run: () => void };

/** What can be done with the Business Day now, for the bar on a laptop and the More panel on a phone. */
export function useDayActions(board: Board, open: (d: DayDialog) => void) {
  const isAdmin = useCan('day.reopen');
  const act = useDayAction();
  const d = board.businessDay;
  const closed = !!d?.closedAt;
  const withReason = (question: string, path: string) => {
    const reason = prompt(question);
    if (reason && reason.trim().length >= 3) act.mutate({ path, body: { reason } });
  };
  const items: DayActionItem[] = [];
  const add = (label: string, run: () => void, variant: DayActionItem['variant'] = 'secondary') => items.push({ label, run, variant });
  if (!closed) {
    add('Sell vouchers', () => open('vouchers'));
    add('Cash-outs', () => open('cash-outs'));
    if (!d?.earlyCloseStatus) add('Early Close', () => open('early-close'));
    if (d) add('Close the day', () => open({ close: d.date }), 'alarm');
  }
  if (isAdmin && d?.earlyCloseStatus === 'recorded') add('Reject Early Close', () => withReason('Why reject this Early Close?', `/days/${d.date}/early-close/reject`));
  if (isAdmin && d && closed) add('Reopen day', () => withReason(`Why reopen ${longDate(d.date)}?`, `/days/${d.date}/reopen`));
  return { items, error: act.error };
}

/** Whether the Business Day is open, any Early Close, and what was counted once closed. */
export function DayStatus({ board }: { board: Board }) {
  const d = board.businessDay;
  const closed = !!d?.closedAt;
  return (
    <>
      <span className="font-medium">
        {closed ? <Badge tone="red">Closed</Badge> : d ? <Badge tone="teal">Open since {manilaTime(d.openedAt)}</Badge> : <Badge>Not opened yet</Badge>}
      </span>
      {d?.earlyCloseStatus && (
        <span className="text-stone-600">
          Early Close at {manilaTime(d.earlyCloseAt!)}: {d.earlyCloseReason} {d.earlyCloseStatus === 'rejected' && <Badge tone="red">Rejected</Badge>}
        </span>
      )}
      {d && closed && d.variance !== null && (
        <span className="text-stone-600">
          Counted {peso(d.countedCash)} · {d.variance === 0 ? 'no variance' : d.variance > 0 ? `over ${peso(d.variance)}` : `short ${peso(-d.variance)}`}
        </span>
      )}
    </>
  );
}

/** Business Day status and its end-of-day actions. */
function DayBar({ board, open }: { board: Board; open: (d: DayDialog) => void }) {
  const { items, error } = useDayActions(board, open);
  return (
    <div className="space-y-3">
      {board.unclosed.map((date) => (
        <Alert key={date}>
          <span className="flex items-center justify-between gap-4">
            <span>The Business Day of {longDate(date)} was never closed. Close it before taking new guests.</span>
            <Button variant="alarm" className="h-8 px-3" onClick={() => open({ close: date })}>Close it now</Button>
          </span>
        </Alert>
      ))}
      {error && <Alert>{error.message}</Alert>}
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-stone-200 bg-white px-4 py-3 text-sm">
        <DayStatus board={board} />
        <span className="flex-1" />
        {items.map((i) => (
          <Button key={i.label} variant={i.variant} className="h-8 px-3" onClick={i.run}>
            {i.label}
          </Button>
        ))}
      </div>
    </div>
  );
}

/** The page's name and date; on a Holiday both sit in a bright block with the kind of Holiday, so nobody misses it. */
function DeskTitle({ board }: { board: Board }) {
  const h = board.holiday;
  if (!h) {
    return (
      <div>
        <h1 className="text-2xl font-semibold">Front Desk</h1>
        <p className="text-sm text-stone-500">{longDate(board.day)}</p>
      </div>
    );
  }
  const regular = h.type === 'regular';
  return (
    <div className={`px-4 py-3 max-sm:-mx-4 max-sm:-mt-4 sm:rounded-lg sm:px-5 ${regular ? 'bg-[#db5461]' : 'bg-fuchsia-700'}`}>
      <h1 className="text-2xl font-bold text-yellow-200">Front Desk</h1>
      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[19px] leading-snug font-bold text-white">
        {longDate(board.day)}
        <span className={`rounded bg-yellow-300 px-2 py-0.5 ${regular ? 'text-red-800' : 'text-fuchsia-900'}`}>{HOLIDAY_LABELS[h.type]}</span>
        {h.name}
      </p>
    </div>
  );
}

/** Outside Relievers on short cover are paid in cash once the Receptionist is back. */
function ReliefPayPrompt() {
  const { data } = useReliefOwed(true);
  const pay = useDayAction();
  const owed = data?.owed ?? [];
  if (!owed.length) return null;
  return (
    <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      {pay.error && <Alert>{pay.error.message}</Alert>}
      {owed.map((o) => (
        <div key={o.staffId} className="flex flex-wrap items-center gap-3">
          <span className="flex-1 max-sm:basis-full">
            Pay <span className="font-semibold">{o.displayName}</span> {peso(o.amount)} for relieving on {o.days.map(longDate).join(', ')}, from Sales Cash.
          </span>
          <Button
            className="h-8 px-3"
            disabled={pay.isPending}
            onClick={() => confirm(`Pay ${o.displayName} ${peso(o.amount)} now?`) && pay.mutate({ path: `/relief-pay/${o.staffId}` })}
          >
            Paid {peso(o.amount)}
          </Button>
        </div>
      ))}
    </div>
  );
}

/** An On-call Therapist a correction left owed: paid once they are here, as pay for that earlier day. */
function OnCallPayPrompt() {
  const { data } = useOnCallOwed();
  const pay = useDayAction();
  const owed = data?.owed ?? [];
  if (!owed.length) return null;
  return (
    <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      {pay.error && <Alert>{pay.error.message}</Alert>}
      {owed.map((o) => (
        <div key={`${o.staffId}:${o.day}`} className="flex flex-wrap items-center gap-3">
          <span className="flex-1 max-sm:basis-full">
            Pay <span className="font-semibold">{o.displayName}</span> {peso(o.amount)} more for {longDate(o.day)}, from Sales Cash. The owner corrected a sale that day. Press Paid once you give the cash.
          </span>
          <Button
            className="h-8 px-3"
            disabled={pay.isPending}
            onClick={() => confirm(`Did you give ${o.displayName} ${peso(o.amount)} in cash?`) && pay.mutate({ path: '/on-call-pay', body: { staffId: o.staffId, day: o.day, amount: o.amount } })}
          >
            Paid {peso(o.amount)}
          </Button>
        </div>
      ))}
    </div>
  );
}

/** Today's numbers, big enough to read from across the desk. */
function TodayStrip({ today, onTurnedAway }: { today: Board['today']; onTurnedAway: () => void }) {
  return (
    <section aria-label="Today so far" className="grid grid-cols-2 gap-3 lg:grid-cols-[1fr_1fr_1fr_auto]">
      <div className="rounded-lg bg-teal-700 px-5 py-3 text-white">
        <p className="text-sm font-medium opacity-90">Today&rsquo;s Sales</p>
        <p className="text-3xl font-bold tabular-nums">{peso(today.sales)}</p>
        <p className="text-xs opacity-80">Cash and GCash, vouchers included</p>
      </div>
      <div className="rounded-lg border-2 border-teal-700 bg-white px-5 py-3 text-teal-900">
        <p className="text-sm font-medium">Today&rsquo;s Cash In</p>
        <p className="text-3xl font-bold tabular-nums">{peso(today.cash)}</p>
        <p className="text-xs text-stone-600">GCash {peso(today.sales - today.cash)} is not in the drawer</p>
      </div>
      <div className="rounded-lg bg-teal-700 px-5 py-3 text-white">
        <p className="text-sm font-medium opacity-90">Today&rsquo;s Guests</p>
        <p className="text-3xl font-bold tabular-nums">{today.guests}</p>
      </div>
      <button
        type="button"
        title="Record someone the shop could not serve"
        className="flex cursor-pointer flex-col items-center justify-center rounded-lg border-b-4 border-amber-700 bg-amber-500 px-6 py-3 text-stone-950 shadow-md transition hover:bg-amber-400 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-amber-700 active:translate-y-0.5 active:border-b-2"
        onClick={onTurnedAway}
      >
        <span className="text-lg font-bold whitespace-nowrap">+ Turned away</span>
        <span className="text-sm font-medium tabular-nums">{today.turnedAway} today</span>
      </button>
    </section>
  );
}

function FrontDeskBoard() {
  const { data: board, error } = useBoard();
  const now = useNow();
  const done = useDeskAction();
  const [creating, setCreating] = useState<'walk_in' | 'scheduled' | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  /** The Room picked on the walk-in form, carried into the Start dialog. */
  const [startRoom, setStartRoom] = useState<number | null>(null);
  const [paying, setPaying] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [finishing, setFinishing] = useState<string | null>(null);
  const [roomAction, setRoomAction] = useState<{ id: string; what: RoomAction } | null>(null);
  const [changing, setChanging] = useState<{ id: string; mode: ReservationChange } | null>(null);
  const [dayDialog, setDayDialog] = useState<DayDialog>(null);
  const [turningAway, setTurningAway] = useState(false);
  const [bookingHome, setBookingHome] = useState(false);
  const phone = useIsPhone();
  const canCash = useCan('cashouts.record');
  const { data: me } = useCurrentUser();
  // The Receptionist (or the owner) pays an Outside Reliever on her return; the Reliever does not pay themself.
  const canPayRelief = canCash && me?.role !== 'reliever';
  // Arriving from a blocked logout opens Day Close straight away.
  const [params, setParams] = useSearchParams();
  const wantsClose = params.has('close');
  const dayToClose = board ? (board.unclosed[0] ?? board.day) : null;
  useEffect(() => {
    if (!wantsClose || !dayToClose) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time hand-off from the logout guard
    setDayDialog({ close: dayToClose });
    setParams({}, { replace: true });
  }, [wantsClose, dayToClose, setParams]);

  if (error) return <Alert>{error.message}</Alert>;
  if (!board) return <p className="text-stone-500">Loading…</p>;

  const queue = board.bookings.filter((b) => b.status === 'waiting' || b.status === 'scheduled');
  const finished = lastFinishedFirst(board.bookings.filter((b) => b.status === 'done'));
  const startingBooking = board.bookings.find((b) => b.id === starting);
  const payingBooking = board.bookings.find((b) => b.id === paying);
  const unpaid = finished.filter((b) => !b.sale).length;
  const addingBooking = board.bookings.find((b) => b.id === adding);
  const finishingBooking = board.bookings.find((b) => b.id === finishing && b.status === 'in_service');
  const changingBooking = board.bookings.find((b) => b.id === changing?.id);
  const actedOn = board.bookings.find((b) => b.id === roomAction?.id && b.status === 'in_service');
  const nextAfter = (b: Booking) => board.bookings.find((x) => x.parentBookingId === b.id && x.status === 'waiting');
  // Done hands straight over to checkout, since the guest pays on the way out; an Added Service starts instead.
  const markDone = (b: Booking) =>
    done.mutate(
      { path: `/bookings/${b.id}/done` },
      {
        onSuccess: (res) => {
          setFinishing(null);
          if (!res.startedNext) setPaying(b.id);
        },
      },
    );

  const notices = (
    <>
      {board.relieving.length > 0 && (
        <div className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-2 text-sm text-teal-900">
          Front desk today: <span className="font-semibold">{board.relieving.join(' and ')}</span> on a Relief Shift.
        </div>
      )}
      {canPayRelief && <ReliefPayPrompt />}
      {canPayRelief && <OnCallPayPrompt />}
      {board.birthdays.length > 0 && (
        <div className="rounded-lg border-2 border-pink-300 bg-gradient-to-r from-pink-50 to-amber-50 px-4 py-3 text-lg font-semibold text-pink-900">
          🎂 Today is {board.birthdays.join(' and ')}’s birthday. Greet {board.birthdays.length === 1 ? 'them' : 'them all'} and celebrate! 🎉
        </div>
      )}
      {done.error && <Alert>{done.error.message}</Alert>}
    </>
  );
  const start = (b: Booking) => (setStartRoom(null), setStarting(b.id));
  const cash = canCash && <CashReminder onHandover={() => setDayDialog('handover')} onTopUp={() => setDayDialog('top-up')} />;

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 max-sm:block">
        <DeskTitle board={board} />
        <div className="flex flex-wrap gap-2 max-sm:hidden">
          {canCash && <HandoverButton onHandover={() => setDayDialog('handover')} />}
          <Button variant="secondary" onClick={() => setBookingHome(true)}>Home service</Button>
          <Button variant="secondary" onClick={() => setCreating('scheduled')}>Schedule booking</Button>
          <Button onClick={() => setCreating('walk_in')}>New walk-in</Button>
        </div>
      </div>
      {phone ? (
        <PhoneDesk
          board={board}
          now={now}
          queue={queue}
          finished={finished}
          notices={notices}
          cash={cash}
          canCash={canCash}
          onNew={setCreating}
          onHome={() => setBookingHome(true)}
          onTurnedAway={() => setTurningAway(true)}
          onDay={setDayDialog}
          onDone={(b) => setFinishing(b.id)}
          onRoom={(b, what) => setRoomAction({ id: b.id, what })}
          onStart={start}
          onChange={(b, mode) => setChanging({ id: b.id, mode })}
          onPay={(b) => setPaying(b.id)}
          nextAfter={nextAfter}
        />
      ) : (
        <>
          <ToReceive waiting={board.toReceive} />
          <TodayStrip today={board.today} onTurnedAway={() => setTurningAway(true)} />
          {notices}
          <DayBar board={board} open={setDayDialog} />

          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
            <section aria-label="Rooms" className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {board.rooms.map((r) => (
                <RoomTile key={r.id} room={r} now={now} next={r.booking ? nextAfter(r.booking) : undefined} onDone={(b) => setFinishing(b.id)} onChange={(b, what) => setRoomAction({ id: b.id, what })} />
              ))}
            </section>
            <RotationPanel board={board} />
          </div>

          <div className={`grid items-start gap-6 ${cash ? 'lg:grid-cols-[19rem_minmax(0,1fr)]' : ''}`}>
            {cash}
            <div className="min-w-0 space-y-6">
              <Card title={`Waiting and booked today (${queue.length})`}>
                {queue.length === 0 ? (
                  <p className="text-sm text-stone-500">No one is waiting.</p>
                ) : (
                  <ul className="divide-y divide-stone-100">
                    {queue.map((b) => (
                      <QueueLine key={b.id} b={b} onStart={start} onChange={(x, mode) => setChanging({ id: x.id, mode })} />
                    ))}
                  </ul>
                )}
              </Card>

              <HomeTripsCard trips={board.homeTrips} day={board.day} />

              <Card title={`Finished today (${finished.length})${unpaid ? ` · ${unpaid} to check out` : ''}`}>
                {finished.length === 0 ? (
                  <p className="text-sm text-stone-500">No services finished yet.</p>
                ) : (
                  <ul className="divide-y divide-stone-100 text-sm">
                    {finished.map((b) => (
                      <li key={b.id} className={`flex items-center gap-3 py-2 ${b.sale ? '' : '-mx-3 rounded-md bg-amber-50 px-3'}`}>
                        <span className="shrink-0 whitespace-nowrap text-stone-500 tabular-nums sm:w-36">
                          {manilaTime(b.startedAt!)}–{manilaTime(b.doneAt!)}
                        </span>
                        <span className="flex-1">
                          {guestLabel(b)} · {b.serviceName}
                          {b.homeTripId && (
                            <span className="ml-2">
                              <Badge tone="teal">Home service</Badge>
                            </span>
                          )}
                          {b.enteredLate && (
                            <span className="ml-2">
                              <Badge tone="amber">Entered late {manilaTime(b.createdAt)}</Badge>
                            </span>
                          )}
                        </span>
                        <span className="text-stone-600">
                          {b.therapistName}
                          {b.requestedTherapistId === b.therapistId && b.therapistId ? ' (requested)' : ''}
                          {b.roomId && <span className="text-stone-500"> · {board.rooms.find((r) => r.id === b.roomId)?.name ?? `Room ${b.roomId}`}</span>}
                        </span>
                        <span className="w-28 text-right">
                          {b.sale ? (
                            <span className="tabular-nums text-stone-700">
                              {b.sale.discountType === 'complimentary' ? 'Complimentary' : peso(b.sale.amountDue)}
                            </span>
                          ) : (
                            <Button className="h-7 px-3" onClick={() => setPaying(b.id)}>Checkout</Button>
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </div>
        </>
      )}

      {creating && (
        <NewBookingDialog
          kind={creating}
          onClose={() => setCreating(null)}
          onNeedsAssignment={(id, roomId) => {
            setCreating(null);
            setStartRoom(roomId);
            setStarting(id);
          }}
        />
      )}
      {startingBooking && (
        <StartDialog
          booking={startingBooking}
          board={board}
          roomId={startRoom}
          onClose={() => {
            setStarting(null);
            setStartRoom(null);
          }}
        />
      )}
      {payingBooking && <CheckoutDialog booking={payingBooking} onClose={() => setPaying(null)} />}
      {addingBooking && <AddServiceDialog booking={addingBooking} onClose={() => setAdding(null)} />}
      {actedOn && roomAction?.what === 'top-up' && <ServiceTopUpDialog booking={actedOn} onClose={() => setRoomAction(null)} />}
      {actedOn && roomAction?.what === 'service-choice' && (
        <ServiceChoiceDialog
          booking={actedOn}
          onChange={() => setRoomAction({ id: actedOn.id, what: 'change-service' })}
          onAdd={() => {
            setRoomAction(null);
            setAdding(actedOn.id);
          }}
          onClose={() => setRoomAction(null)}
        />
      )}
      {actedOn && roomAction?.what === 'change-service' && <ChangeServiceDialog booking={actedOn} onClose={() => setRoomAction(null)} />}
      {actedOn && roomAction?.what === 'cancel-added' && <CancelAddedDialog booking={actedOn} onClose={() => setRoomAction(null)} />}
      {actedOn && roomAction?.what === 'therapist' && <ChangeTherapistDialog booking={actedOn} currentName={actedOn.therapistName} board={board} onClose={() => setRoomAction(null)} />}
      {changingBooking && changing && <ReservationDialog booking={changingBooking} mode={changing.mode} onClose={() => setChanging(null)} />}
      {finishingBooking && (
        <Modal title="Finish this service?" onClose={() => setFinishing(null)}>
          <p className="text-2xl font-bold text-stone-900">{finishingBooking.therapistName}</p>
          <p className="mt-1 text-sm text-stone-700">
            {guestLabel(finishingBooking)} · {finishingBooking.serviceName} · {board.rooms.find((r) => r.id === finishingBooking.roomId)?.name}
          </p>
          {done.error && (
            <div className="mt-3">
              <Alert>{done.error.message}</Alert>
            </div>
          )}
          <div className="mt-5 dialog-actions">
            <Button variant="secondary" onClick={() => setFinishing(null)}>Go back</Button>
            <Button disabled={done.isPending} onClick={() => markDone(finishingBooking)}>Yes, it’s done</Button>
          </div>
        </Modal>
      )}
      {turningAway && <TurnedAwayDialog onClose={() => setTurningAway(false)} />}
      {dayDialog === 'cash-outs' && <CashOutDialog day={board.day} onClose={() => setDayDialog(null)} />}
      {dayDialog === 'early-close' && <EarlyCloseDialog onClose={() => setDayDialog(null)} />}
      {dayDialog === 'handover' && <HandoverDialog onClose={() => setDayDialog(null)} />}
      {bookingHome && <HomeBookingDialog onClose={() => setBookingHome(false)} />}
      {dayDialog === 'top-up' && <TopUpDialog onClose={() => setDayDialog(null)} />}
      {dayDialog === 'vouchers' && <SellVouchersDialog onClose={() => setDayDialog(null)} />}
      {dayDialog && typeof dayDialog === 'object' && <DayCloseDialog date={dayDialog.close} onClose={() => setDayDialog(null)} />}
    </div>
  );
}

export function HomePage() {
  const { data: user } = useCurrentUser();
  const canDesk = useCan('bookings.manage');
  if (canDesk) return <FrontDeskBoard />;
  return (
    <div className="max-w-3xl space-y-6">
      <h1 className="text-2xl font-semibold">Good day, {user?.firstName}</h1>
      <Card title="Front Desk">
        <p className="text-sm text-stone-600">The front desk tools are for receptionists and the owner.</p>
      </Card>
    </div>
  );
}
