import { useState, type FormEvent } from 'react';
import { Alert, Button, Field, Input, Select } from '../../components/ui';
import { Modal } from '../../components/Modal';
import { manilaTime, useClockStaff } from '../../lib/attendance';
import { longDate, parsePesos, peso } from '../../lib/format';
import { laundryDaysPaidBefore } from '@spa/domain';
import { CASH_OUT_CATEGORIES, FORM_CASH_OUTS, useCashOuts, useClosePreview, useDayAction, useLaundryPaidDays, type ClosePreview } from '../../lib/sales';
import { CheckoutDialog } from './CheckoutDialog';

type Blocker = ClosePreview['blockers'][number];

type LaundryRow = { key: number; day: string; amount: string };

/** Laundry is entered day by day: date and amount due. The total is added up, never typed. */
function LaundryBreakdown({ rows, setRows }: { rows: LaundryRow[]; setRows: (rows: LaundryRow[]) => void }) {
  const paid = useLaundryPaidDays();
  const earliest = paid.data?.earliest;
  const today = paid.data?.today;
  const total = rows.reduce((s, r) => s + (parsePesos(r.amount) ?? 0), 0);
  const repeats = laundryDaysPaidBefore(
    rows.filter((r) => r.day).map((r) => ({ day: r.day, amount: 0 })),
    paid.data?.days ?? [],
  );
  const update = (key: number, patch: Partial<LaundryRow>) => setRows(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium text-stone-700">Laundry per day</p>
      {rows.map((r, i) => (
        <div key={r.key} className="grid grid-cols-[1fr_8rem_4.5rem] items-end gap-2">
          <Field label={i === 0 ? 'Date' : ''}>
            <Input type="date" required value={r.day} min={earliest} max={today} onChange={(e) => update(r.key, { day: e.target.value })} />
          </Field>
          <Field label={i === 0 ? 'Amount due (₱)' : ''}>
            <Input required inputMode="decimal" value={r.amount} onChange={(e) => update(r.key, { amount: e.target.value })} />
          </Field>
          <button type="button" className="h-10 text-xs text-stone-500 underline disabled:opacity-40" disabled={rows.length === 1} onClick={() => setRows(rows.filter((x) => x.key !== r.key))}>
            Remove
          </button>
        </div>
      ))}
      <div className="flex items-center justify-between">
        <Button type="button" variant="secondary" className="h-8 px-3" onClick={() => setRows([...rows, { key: Date.now(), day: '', amount: '' }])}>
          Add day
        </Button>
        <span className="text-sm">
          Total <span className="font-semibold tabular-nums">{peso(total)}</span>
        </span>
      </div>
      {repeats.length > 0 && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Already paid in an earlier laundry payment: {repeats.map(longDate).join(', ')}. Save anyway only if it was a second pickup that day.
        </p>
      )}
    </div>
  );
}

const freshLaundry = (today: string): LaundryRow[] => [{ key: 1, day: today, amount: '' }];

export function CashOutDialog({ day, onClose }: { day: string; onClose: () => void }) {
  const list = useCashOuts(day);
  const save = useDayAction();
  const remove = useDayAction();
  const [category, setCategory] = useState<keyof typeof FORM_CASH_OUTS>('petty_cash');
  const [amount, setAmount] = useState('');
  const [purpose, setPurpose] = useState('');
  const staff = useClockStaff();
  const [staffId, setStaffId] = useState('');
  const [gcashRef, setGcashRef] = useState('');
  const [laundry, setLaundry] = useState<LaundryRow[]>(() => freshLaundry(day));
  const centavos = parsePesos(amount);
  const laundryDays = laundry.map((r) => ({ day: r.day, amount: parsePesos(r.amount) ?? 0 }));
  const isLaundry = category === 'laundry';
  const isTip = category === 'gcash_tip';
  const ready = isLaundry ? laundryDays.every((d) => d.day && d.amount > 0) : !!centavos;

  function submit(e: FormEvent) {
    e.preventDefault();
    const body = isLaundry ? { category, days: laundryDays } : isTip ? { category, amount: centavos, staffId, gcashRef } : { category, amount: centavos, purpose };
    save.mutate(
      { path: '/cash-outs', body },
      {
        onSuccess: () => {
          setAmount('');
          setPurpose('');
          setStaffId('');
          setGcashRef('');
          // Empty, not today: today was most likely just paid, and the next payment is another week's.
          setLaundry(freshLaundry(''));
        },
      },
    );
  }

  const rows = list.data?.cashOuts ?? [];
  return (
    <Modal title="Cash-outs" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {(save.error || remove.error) && <Alert>{(save.error ?? remove.error)?.message}</Alert>}
        <Field label="Category" hint={FORM_CASH_OUTS[category].hint}>
          <Select value={category} onChange={(e) => setCategory(e.target.value as keyof typeof FORM_CASH_OUTS)}>
            {Object.keys(FORM_CASH_OUTS).map((k) => (
              <option key={k} value={k}>
                {CASH_OUT_CATEGORIES[k as keyof typeof FORM_CASH_OUTS]}
              </option>
            ))}
          </Select>
        </Field>
        {isLaundry ? (
          <LaundryBreakdown rows={laundry} setRows={setLaundry} />
        ) : isTip ? (
          <>
            <div className="grid grid-cols-[1fr_8rem] gap-3">
              <Field label="Therapist">
                <Select required value={staffId} onChange={(e) => setStaffId(e.target.value)}>
                  <option value="">Pick the therapist</option>
                  {(staff.data?.staff ?? [])
                    .filter((p) => p.kind === 'therapist')
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.displayName}
                      </option>
                    ))}
                </Select>
              </Field>
              <Field label="Tip (₱)">
                <Input required inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </Field>
            </div>
            <Field label="GCash reference number" hint="The same one as the service if the guest sent both together. Two therapists tipped: one entry each.">
              <Input required maxLength={40} value={gcashRef} onChange={(e) => setGcashRef(e.target.value)} />
            </Field>
          </>
        ) : (
          <div className="grid grid-cols-[1fr_8rem] gap-3">
            <Field label="What for">
              <Input required minLength={3} autoFocus value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="E.g. rice for staff" />
            </Field>
            <Field label="Amount (₱)">
              <Input required inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </Field>
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Done</Button>
          <Button type="submit" disabled={!ready || save.isPending}>Record Cash-out</Button>
        </div>
      </form>

      <h3 className="mt-6 mb-2 text-sm font-semibold text-stone-700">Today</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-stone-500">No Cash-outs yet.</p>
      ) : (
        <ul className="divide-y divide-stone-100 text-sm">
          {rows.map((r) => (
            <li key={r.id} className="flex items-start gap-3 py-2">
              <span className="w-16 tabular-nums text-stone-500">{manilaTime(r.createdAt)}</span>
              <span className="flex-1">
                {r.purpose} <span className="text-xs text-stone-500">· {CASH_OUT_CATEGORIES[r.category]}</span>
                {r.breakdown && <span className="mt-0.5 block text-xs text-stone-500">{r.breakdown.map((d) => `${longDate(d.day)} ${peso(d.amount)}`).join(' · ')}</span>}
              </span>
              <span className="tabular-nums">{peso(r.amount)}</span>
              {(r.category !== 'on_call_commission' || r.forDay) && r.category !== 'cash_advance' && (
                <button
                  type="button"
                  className="text-xs text-stone-500 underline"
                  onClick={() => confirm(`Remove “${r.purpose}”?`) && remove.mutate({ path: `/cash-outs/${r.id}`, method: 'DELETE' })}
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

export function EarlyCloseDialog({ onClose }: { onClose: () => void }) {
  const save = useDayAction();
  const [reason, setReason] = useState('');
  return (
    <Modal title="Early Close" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ path: '/days/current/early-close', body: { reason } }, { onSuccess: onClose });
        }}
      >
        <p className="text-sm text-stone-600">
          Closing before 11:00 PM. Time after now won’t count as your undertime, unless the owner rejects this.
        </p>
        {save.error && <Alert>{save.error.message}</Alert>}
        <Field label="Why are we closing early?">
          <Input required minLength={3} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={save.isPending}>Record Early Close</Button>
        </div>
      </form>
    </Modal>
  );
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between ${strong ? 'font-semibold' : ''}`}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

export function DayCloseDialog({ date, onClose }: { date: string; onClose: () => void }) {
  const preview = useClosePreview(date);
  const save = useDayAction();
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  // Closing locks the day, so the form asks once more before it goes through.
  const [confirming, setConfirming] = useState(false);
  const p = preview.data;
  const countedCash = parsePesos(counted);
  const tips = (p?.cashOuts ?? []).filter((x) => x.category === 'gcash_tip').reduce((s, x) => s + x.amount, 0);
  const variance = p && countedCash !== null ? countedCash - p.totals.expectedCash : null;
  // Guests left on a day not closed are finished here, since the board only shows today's.
  const guestAction = useDayAction();
  const [paying, setPaying] = useState<Blocker | null>(null);
  const guest = (b: Blocker, action: string, body?: unknown, onSuccess?: () => void) =>
    guestAction.mutate({ path: `/bookings/${b.bookingId}/${action}`, body }, { onSuccess });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!confirming) {
      setConfirming(true);
      return;
    }
    save.mutate({ path: `/days/${date}/close`, body: { countedCash, note: note || undefined } }, { onSuccess: onClose });
  }

  if (paying) {
    return (
      <CheckoutDialog
        booking={{ id: paying.bookingId, guestName: paying.guestName, guestId: paying.guestId, serviceId: paying.serviceId, serviceName: paying.service, therapistName: paying.therapistName }}
        onClose={() => setPaying(null)}
      />
    );
  }

  return (
    <Modal title={`Day Close · ${longDate(date)}`} onClose={onClose}>
      {preview.error && <Alert>{preview.error.message}</Alert>}
      {!p ? (
        <p className="text-sm text-stone-500">Loading…</p>
      ) : p.blockers.length > 0 ? (
        <div className="space-y-4">
          <Alert tone="info">Finish these guests first, then close the day.</Alert>
          {guestAction.error && <Alert>{guestAction.error.message}</Alert>}
          <ul className="divide-y divide-stone-100 text-sm">
            {p.blockers.map((b) => (
              <li key={b.bookingId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <span className="flex-1">
                  {b.guest} · {b.service}
                  <span className="block text-xs text-amber-700">{b.problem}</span>
                </span>
                {b.status === 'done' && (
                  <Button className="h-8 px-3" onClick={() => setPaying(b)}>Check out</Button>
                )}
                {b.status === 'in_service' && (
                  <Button className="h-8 px-3" disabled={guestAction.isPending} onClick={() => guest(b, 'done', undefined, () => setPaying(b))}>
                    Done → check out
                  </Button>
                )}
                {b.status === 'scheduled' && (
                  <Button variant="secondary" className="h-8 px-3" disabled={guestAction.isPending} onClick={() => guest(b, 'no-show')}>
                    No-show
                  </Button>
                )}
                {(b.status === 'scheduled' || b.status === 'waiting') && (
                  <Button
                    variant="secondary"
                    className="h-8 px-3"
                    disabled={guestAction.isPending}
                    onClick={() => {
                      const reason = prompt(`Why is ${b.guest}'s booking cancelled?`);
                      if (reason && reason.trim().length >= 3) guest(b, 'cancel', { reason });
                    }}
                  >
                    Cancel
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <div className="flex justify-end">
            <Button variant="secondary" onClick={onClose}>Back to the Front Desk</Button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-5">
          {save.error && <Alert>{save.error.message}</Alert>}
          <div className="space-y-1 rounded-lg bg-stone-50 p-4 text-sm">
            <Line label={`Guests checked out`} value={String(p.guests)} />
            <Line label="Sales cash already in the shop" value={peso(p.totals.carriedIn)} />
            <Line label="Cash received" value={peso(p.totals.cashIn)} />
            <Line label="Cash-outs from sales cash" value={`−${peso(p.totals.cashOut - p.owed.reduce((s, o) => s + o.amount, 0))}`} />
            {p.totals.transfersOut > 0 && <Line label="Payroll, petty cash top-up, handed to owner" value={`−${peso(p.totals.transfersOut)}`} />}
            {p.owed.map((o) => (
              <Line key={o.staffId} label={`On-call pay: ${o.displayName} (pay now)`} value={`−${peso(o.amount)}`} />
            ))}
            <div className="border-t border-stone-200 pt-1">
              <Line label="Sales cash expected in the shop" value={peso(p.totals.expectedCash)} strong />
            </div>
            <Line label="GCash received" value={peso(p.totals.expectedGcash)} />
            {tips > 0 && <p className="text-xs text-stone-500">Includes {peso(tips)} of tips paid by GCash, given to the therapists from sales cash.</p>}
            {p.vouchersSold > 0 && (
              <p className="pt-1 text-xs text-stone-500">Includes {peso(p.vouchersSold)} from vouchers sold today.</p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field
              label="Cash counted (₱)"
              hint={variance === null ? 'Count all sales cash in the shop, not the ₱800 petty cash' : variance === 0 ? 'Matches' : variance > 0 ? `Over by ${peso(variance)}` : `Short by ${peso(-variance)}`}
            >
              <Input required autoFocus inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} />
            </Field>
            <Field label={variance ? 'Why is it different?' : 'Note (optional)'}>
              <Input required={!!variance} value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
          </div>
          <p className="text-xs text-stone-500">After closing, this day’s sales are locked. Only the owner can reopen it.</p>
          {confirming ? (
            <div className="space-y-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-900">
              <p className="font-semibold">Close the Business Day of {longDate(date)} now?</p>
              <p>Its sales will be locked.</p>
              {p.stillIn.length > 0 ? (
                <p>
                  Still clocked in, and clocked out now: <span className="font-medium">{p.stillIn.map((s) => s.displayName).join(', ')}</span>.
                </p>
              ) : (
                <p>Nobody is still clocked in.</p>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setConfirming(false)}>Go back</Button>
                <Button type="submit" variant="alarm" autoFocus disabled={save.isPending}>Yes, close the day</Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="secondary" onClick={onClose}>Not yet</Button>
              <Button type="submit" variant="alarm" disabled={countedCash === null}>Close the day</Button>
            </div>
          )}
        </form>
      )}
    </Modal>
  );
}
