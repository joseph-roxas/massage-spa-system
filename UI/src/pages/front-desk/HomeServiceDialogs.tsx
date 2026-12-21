import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { HOME_PRICE_FACTOR, TOP_UP_PARTS, TOP_UP_STEP_MIN, topUpRule, type TopUpPart } from '@spa/domain';
import { Alert, Button, Field, Input, Select } from '../../components/ui';
import { GuestPicker, NO_GUEST, type GuestChoice } from '../../components/GuestPicker';
import { Modal } from '../../components/Modal';
import { DateTimeInput } from '../../components/TimeInput';
import { api } from '../../lib/api';
import { fromLocalInput, toLocalInput, useClockStaff } from '../../lib/attendance';
import { useServices } from '../../lib/catalogue';
import { duration, parsePesos, peso, pesosText } from '../../lib/format';
import { useDeskAction } from '../../lib/front-desk';
import type { HomeLine, HomeQuote, HomeTrip } from '../../lib/home';
import { usePayment } from './PaymentFields';

/** Up to four more hours of a Service, in 30-minute steps. */
const MAX_EXTRA_STEPS = 8;
const PART_LABELS: Record<TopUpPart, string> = { head: 'Head', back: 'Back', foot: 'Foot' };

type Statutory = { kind: 'senior' | 'pwd'; idNumber: string } | null;
type Line = HomeLine & { statutory?: Statutory };

const emptyLine = (guestName = ''): Line => ({ guestName, serviceId: '', therapistId: '', extraSteps: 0, topUpPart: null });

/** Each Guest at the address, one row each; at checkout with any Senior or PWD Discount too. */
function LinesEditor({
  lines,
  onChange,
  therapists,
  withDiscounts,
  due,
}: {
  lines: Line[];
  onChange: (lines: Line[]) => void;
  therapists: { id: string; displayName: string }[];
  withDiscounts?: boolean;
  /** What each line costs, once priced. */
  due?: (number | null)[];
}) {
  const services = useServices();
  const offered = services.data?.services.filter((s) => s.active) ?? [];
  const set = (i: number, patch: Partial<Line>) => onChange(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <div className="space-y-3">
      {lines.map((l, i) => {
        const service = offered.find((s) => s.id === l.serviceId);
        const rule = service ? topUpRule(service) : null;
        return (
          <div key={i} className="space-y-2 rounded-md border border-stone-200 p-3">
            <div className="grid grid-cols-[1fr_1fr_1fr] gap-2">
              <Field label={`Guest ${i + 1}`}>
                <Input required value={l.guestName} onChange={(e) => set(i, { guestName: e.target.value })} />
              </Field>
              <Field label="Service">
                <Select required value={l.serviceId} onChange={(e) => set(i, { serviceId: e.target.value, extraSteps: 0, topUpPart: null })}>
                  <option value="">Choose…</option>
                  {offered.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} · {s.currentPrice !== null ? peso(s.currentPrice * HOME_PRICE_FACTOR) : 'no price'}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Therapist">
                <Select required value={l.therapistId} onChange={(e) => set(i, { therapistId: e.target.value })}>
                  <option value="">Choose…</option>
                  {therapists.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.displayName}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              {service && rule && (
                <Field label="Length">
                  <Select value={l.extraSteps} onChange={(e) => set(i, { extraSteps: Number(e.target.value) })}>
                    {Array.from({ length: MAX_EXTRA_STEPS + 1 }, (_, n) => (
                      <option key={n} value={n}>
                        {duration(service.durationMin + n * TOP_UP_STEP_MIN)}
                        {n ? ` (+${duration(n * TOP_UP_STEP_MIN)})` : ''}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              {rule?.kind === 'pick_part' && l.extraSteps > 0 && (
                <Field label="Added massage">
                  <Select required value={l.topUpPart ?? ''} onChange={(e) => set(i, { topUpPart: (e.target.value || null) as TopUpPart | null })}>
                    <option value="">Choose…</option>
                    {TOP_UP_PARTS.map((p) => (
                      <option key={p} value={p}>
                        {PART_LABELS[p]}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              {withDiscounts && (
                <>
                  <Field label="Discount">
                    <Select value={l.statutory?.kind ?? ''} onChange={(e) => set(i, { statutory: e.target.value ? { kind: e.target.value as 'senior' | 'pwd', idNumber: l.statutory?.idNumber ?? '' } : null })}>
                      <option value="">None</option>
                      <option value="senior">Senior Citizen 20%</option>
                      <option value="pwd">PWD 20%</option>
                    </Select>
                  </Field>
                  {l.statutory && (
                    <Field label="ID number">
                      <Input required minLength={3} value={l.statutory.idNumber} onChange={(e) => set(i, { statutory: { ...l.statutory!, idNumber: e.target.value } })} />
                    </Field>
                  )}
                </>
              )}
              <span className="ml-auto flex items-center gap-3 pb-2 text-sm">
                {due?.[i] != null && <span className="font-medium tabular-nums">{peso(due[i])}</span>}
                {lines.length > 1 && (
                  <button type="button" className="text-xs text-stone-500 underline" onClick={() => onChange(lines.filter((_, j) => j !== i))}>
                    Remove
                  </button>
                )}
              </span>
            </div>
          </div>
        );
      })}
      <button type="button" className="text-sm font-medium text-teal-700 hover:underline" onClick={() => onChange([...lines, emptyLine()])}>
        + Add a guest
      </button>
    </div>
  );
}

const linesBody = (lines: Line[]) => lines.map(({ guestName, serviceId, therapistId, extraSteps, topUpPart }) => ({ guestName, serviceId, therapistId, extraSteps, topUpPart }));

/** Books a Home Service, or changes one nobody has left for yet. */
export function HomeBookingDialog({ trip, onClose }: { trip?: HomeTrip; onClose: () => void }) {
  const staff = useClockStaff();
  const save = useDeskAction();
  const therapists = (staff.data?.staff ?? []).filter((s) => s.kind === 'therapist');
  const [contact, setContact] = useState<GuestChoice>(
    trip ? { guestId: trip.guestId, guestName: trip.contactName, guestPhone: trip.contactPhone, saveGuest: false } : NO_GUEST,
  );
  const [at, setAt] = useState(trip ? toLocalInput(trip.scheduledAt) : '');
  const [address, setAddress] = useState(trip?.address ?? '');
  const [notes, setNotes] = useState(trip?.notes ?? '');
  const [lines, setLines] = useState<Line[]>(trip ? trip.lines.map((l) => ({ ...l })) : [emptyLine()]);

  function submit(e: FormEvent) {
    e.preventDefault();
    const body = {
      scheduledAt: fromLocalInput(at),
      guestId: contact.guestId,
      saveGuest: !contact.guestId && contact.saveGuest,
      contactName: contact.guestName,
      contactPhone: contact.guestPhone,
      address,
      notes,
      lines: linesBody(lines),
    };
    save.mutate({ path: trip ? `/home-trips/${trip.id}` : '/home-trips', method: trip ? 'PUT' : 'POST', body }, { onSuccess: onClose });
  }

  return (
    <Modal title={trip ? `Change home service · ${trip.contactName}` : 'Book a home service'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {save.error && <Alert>{save.error.message}</Alert>}
        <p className="text-sm text-stone-600">Twice the shop price, extra time too. The customer also pays the Commute. Promos and vouchers are for the shop only.</p>
        <GuestPicker value={contact} onChange={(g) => (setContact(g), lines.length === 1 && !lines[0]!.guestName && setLines([{ ...lines[0]!, guestName: g.guestName }]))} nameLabel="Customer name" required phoneRequired onPicked={(g) => !address.trim() && g.address && setAddress(g.address)} />
        {contact.guestId && !contact.guestPhone.trim() && <p className="-mt-2 text-xs text-amber-700">This Guest Record has no number. A contact number is needed for a home service.</p>}
        <div className="grid grid-cols-[2fr_1fr] gap-3">
          <Field label="Address" hint="House or building, unit, landmark">
            <Input required minLength={3} value={address} onChange={(e) => setAddress(e.target.value)} />
          </Field>
          <Field label="Date and time at the house">
            <DateTimeInput required value={at} onChange={setAt} />
          </Field>
        </div>
        <LinesEditor lines={lines} onChange={setLines} therapists={therapists} />
        <Field label="Notes" hint="E.g. parking, gate code, pressure">
          <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={save.isPending || !contact.guestPhone.trim()}>{trip ? 'Save' : 'Book'}</Button>
        </div>
      </form>
    </Modal>
  );
}

/** The Therapists leave: the fare given from Sales Cash is recorded. */
export function LeaveDialog({ trip, onClose }: { trip: HomeTrip; onClose: () => void }) {
  const act = useDeskAction();
  const [fare, setFare] = useState('');
  const fareGiven = fare.trim() ? parsePesos(fare) : 0;
  const going = [...new Set(trip.lines.map((l) => l.therapistName))];
  return (
    <Modal title={`Leaving for ${trip.contactName}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          act.mutate({ path: `/home-trips/${trip.id}/leave`, body: { fareGiven } }, { onSuccess: onClose });
        }}
        className="space-y-4"
      >
        {act.error && <Alert>{act.error.message}</Alert>}
        <p className="text-sm text-stone-600">
          {going.join(' and ')} {going.length === 1 ? 'is' : 'are'} busy from now until marked back. {trip.address}.
        </p>
        <Field label="Fare money given from Sales Cash" hint="Leave blank if none. It is not an expense: they bring it back, or the customer pays it as the Commute.">
          <Input inputMode="decimal" value={fare} onChange={(e) => setFare(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Go back</Button>
          <Button type="submit" disabled={act.isPending || fareGiven === null}>They left</Button>
        </div>
      </form>
    </Modal>
  );
}

/** Checkout once everyone is back: what was really done, the Commute, any fare not spent, and the payment. */
export function HomeCheckoutDialog({ trip, onClose }: { trip: HomeTrip; onClose: () => void }) {
  const act = useDeskAction();
  const went = trip.staff.map((s) => ({ id: s.staffId, displayName: s.displayName }));
  const [lines, setLines] = useState<Line[]>(trip.lines.map((l) => ({ ...l, statutory: null })));
  const [commute, setCommute] = useState(trip.fareGiven ? pesosText(trip.fareGiven) : '');
  const [fareBack, setFareBack] = useState('');
  const [booklet, setBooklet] = useState('');
  const ready = lines.every((l) => l.guestName.trim() && l.serviceId && l.therapistId && (!l.statutory || l.statutory.idNumber.trim().length >= 3));
  const body = lines.map((l) => ({ ...linesBody([l])[0], statutory: l.statutory ?? null }));
  const quote = useQuery({
    queryKey: ['home-quote', trip.id, body],
    queryFn: () => api<HomeQuote>(`/home-trips/${trip.id}/quote`, { body: { lines: body } }),
    enabled: ready,
  });
  const commuteAmount = commute.trim() ? parsePesos(commute) : 0;
  const fareBackAmount = fareBack.trim() ? parsePesos(fareBack) : 0;
  const servicesDue = quote.data?.servicesDue ?? 0;
  const total = servicesDue + (commuteAmount ?? 0);
  const pay = usePayment(total);

  function submit(e: FormEvent) {
    e.preventDefault();
    act.mutate(
      { path: `/home-trips/${trip.id}/checkout`, body: { lines: body, commute: commuteAmount, fareBack: fareBackAmount, payments: pay.payments, bookletInvoiceNo: booklet || null } },
      { onSuccess: onClose },
    );
  }

  return (
    <Modal title={`Check out home service · ${trip.contactName}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {act.error && <Alert>{act.error.message}</Alert>}
        {quote.error && <Alert>{quote.error.message}</Alert>}
        <p className="text-sm text-stone-600">Change anything that was different at the house: another service, longer or shorter, a guest added or not served. If the customer backed out at the door, leave it as booked.</p>
        <LinesEditor lines={lines} onChange={setLines} therapists={went} withDiscounts due={quote.data?.lines.map((l) => l.amountDue)} />
        <div className="grid grid-cols-3 gap-3">
          <Field label="Commute the customer paid" hint="Not a sale">
            <Input inputMode="decimal" value={commute} onChange={(e) => setCommute(e.target.value)} />
          </Field>
          <Field label="Fare money brought back unspent" hint={`${peso(trip.fareGiven)} was given`}>
            <Input inputMode="decimal" value={fareBack} onChange={(e) => setFareBack(e.target.value)} />
          </Field>
          <Field label="Receipt booklet no. (optional)">
            <Input value={booklet} onChange={(e) => setBooklet(e.target.value)} />
          </Field>
        </div>
        <div className="rounded-md bg-stone-50 px-3 py-2 text-sm">
          Services {peso(servicesDue)} + Commute {peso(commuteAmount ?? 0)} = <span className="font-semibold">{peso(total)}</span> from the customer
          {fareBackAmount ? <span className="text-stone-600"> · plus {peso(fareBackAmount)} fare back to the drawer</span> : null}
        </div>
        {pay.fields}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Go back</Button>
          <Button type="submit" disabled={act.isPending || !quote.data || pay.invalid || commuteAmount === null || fareBackAmount === null}>
            Check out {peso(total)}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** An Unpaid Cancellation: the customer backed out and would not pay. */
export function UnpaidDialog({ trip, onClose }: { trip: HomeTrip; onClose: () => void }) {
  const act = useDeskAction();
  const [reason, setReason] = useState('');
  const [fareBack, setFareBack] = useState('');
  const fareBackAmount = fareBack.trim() ? parsePesos(fareBack) : 0;
  return (
    <Modal title={`Did not pay · ${trip.contactName}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          act.mutate({ path: `/home-trips/${trip.id}/unpaid`, body: { reason, fareBack: fareBackAmount } }, { onSuccess: onClose });
        }}
        className="space-y-4"
      >
        {act.error && <Alert>{act.error.message}</Alert>}
        <Alert tone="info">
          Only when the customer refused to pay. The therapists still earn their Commission on what was booked, and the customer is tagged Unpaid cancellation for the Super Admin. If they paid, check out instead.
        </Alert>
        <Field label="What happened">
          <Input required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Field label="Fare money brought back unspent" hint={`${peso(trip.fareGiven)} was given`}>
          <Input inputMode="decimal" value={fareBack} onChange={(e) => setFareBack(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Go back</Button>
          <Button type="submit" variant="danger" disabled={act.isPending || fareBackAmount === null}>Record unpaid cancellation</Button>
        </div>
      </form>
    </Modal>
  );
}
