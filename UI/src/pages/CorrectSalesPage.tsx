import { Fragment, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { onBusinessDay } from '@spa/domain';
import { Alert, Badge, Button, Card, Field, Input, Select, td, th } from '../components/ui';
import { api } from '../lib/api';
import { useRooms, useServices } from '../lib/catalogue';
import { manilaTime, useClockStaff } from '../lib/attendance';
import { longDate, parsePesos, peso, todayManila } from '../lib/format';
import { TimeInput } from '../components/TimeInput';

type PaymentLine = { id: string; method: string; amount: number; gcashRef: string | null };
type DayRow = { date: string; closedAt: string | null; expectedCash: number | null; expectedGcash: number | null; countedCash: number | null; variance: number | null; closeNote: string | null };
type Detail = {
  day: DayRow | null;
  services: {
    bookingId: string;
    guestName: string | null;
    serviceId: string;
    serviceName: string;
    roomId: number | null;
    roomName: string | null;
    therapistName: string | null;
    startedAt: string;
    doneAt: string;
    enteredLate: boolean;
    /** An Added Service, which Remove service can take out. */
    addedService: boolean;
    therapistId: string | null;
    /** Nothing follows it, so Add a service after this can go here. */
    last: boolean;
    /** Minutes of added time (Top-ups). */
    addedMin: number;
    sale: { id: string; regularPrice: number; discountType: string; discountAmount: number; amountDue: number; topUpsTotal: number; payments: PaymentLine[] } | null;
  }[];
  voucherSales: { id: string; serviceName: string; buyerName: string | null; qtyPaid: number; qtyFree: number; total: number; createdAt: string; serials: string[]; payments: PaymentLine[] }[];
  /** Tips Guests paid by GCash, given to the Therapists from Sales Cash; in the day's expected GCash. */
  gcashTips: { id: string; amount: number; purpose: string }[];
  /** Every correction made to this day, oldest first. */
  corrections: { id: number; at: string; byName: string | null; label: string; detail: string | null; counted: { before: number | null; after: number | null } | null; reason: string | null }[];
};
type ServiceRow = Detail['services'][number];
type What = 'start' | 'service' | 'room' | 'added' | 'payment' | 'remove' | 'add';

const DISCOUNT_LABELS: Record<string, string> = { none: 'None', promo: 'Promo', senior: 'Senior Citizen', pwd: 'PWD', voucher: 'Voucher', complimentary: 'Complimentary' };
const METHOD_LABELS: Record<string, string> = { cash: 'Cash', gcash: 'GCash' };

function yesterday() {
  const d = new Date(`${todayManila()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** "₱750.00 Cash", or "₱400.00 Cash + ₱350.00 GCash" for a split payment. */
function paidText(lines: PaymentLine[]) {
  return lines.map((p) => `${peso(p.amount)} ${METHOD_LABELS[p.method] ?? p.method}`).join(' + ');
}

/** Super Admin: fix a finished Service or a Voucher sale after the fact, or a closed day's cash count. */
export function CorrectSalesPage() {
  const qc = useQueryClient();
  const [day, setDay] = useState(yesterday());
  const detail = useQuery({ queryKey: ['day-detail', day], queryFn: () => api<Detail>(`/sales/day-detail?day=${day}`) });
  const act = useMutation({
    mutationFn: (req: { path: string; body: unknown }) => api(req.path, { body: req.body }),
    onSettled: () => {
      for (const key of ['day-detail', 'front-desk', 'cash', 'close-preview', 'reports', 'dashboard', 'voucher-sales']) qc.invalidateQueries({ queryKey: [key] });
    },
  });
  const [editing, setEditing] = useState<{ id: string; what: What } | null>(null);
  const [removeMin, setRemoveMin] = useState(30);
  const [roomId, setRoomId] = useState('');
  const rooms = useRooms();
  const [time, setTime] = useState('');
  const [serviceId, setServiceId] = useState('');
  const services = useServices();
  const [reason, setReason] = useState('');
  const [counting, setCounting] = useState(false);
  const [counted, setCounted] = useState('');
  const [section, setSection] = useState<'services' | 'vouchers'>('services');
  const d = detail.data?.day;
  const corrections = detail.data?.corrections ?? [];
  const tips = detail.data?.gcashTips ?? [];
  const rows = detail.data?.services ?? [];
  const soldVouchers = detail.data?.voucherSales ?? [];

  const open = (id: string, what: What, r?: ServiceRow) => {
    setEditing({ id, what });
    setReason('');
    act.reset();
    if (!r) return;
    if (what === 'start') setTime(manilaTime24(r.startedAt));
    if (what === 'service') setServiceId(r.serviceId);
    if (what === 'room') setRoomId(r.roomId ? String(r.roomId) : '');
    if (what === 'added') setRemoveMin(30);
  };
  const close = () => setEditing(null);
  const save = (path: string, body: unknown) => act.mutate({ path, body }, { onSuccess: close });

  /** Why each correction can't be made on this row, or null when it can. */
  const blocks = (r: ServiceRow): Record<What, string | null> => ({
    start: null,
    service: !r.sale ? 'not checked out' : r.sale.discountType === 'voucher' ? 'paid with a Voucher: void and check out again' : r.addedMin > 0 ? 'has added time: remove it first' : null,
    room: null,
    added: r.addedMin === 0 ? 'none added' : !r.sale ? 'not checked out' : r.sale.discountType === 'voucher' ? 'paid with a Voucher' : null,
    payment: !r.sale ? 'not checked out' : r.sale.payments.length === 0 ? 'nothing was paid' : null,
    remove: !r.addedService ? 'only an Added Service' : !r.sale ? 'not checked out: the desk can cancel it' : null,
    add: !r.sale ? 'not checked out' : !r.last ? 'add it after the last service' : null,
  });

  const why = (
    <Field label="Why">
      <div className="w-64">
        <Input required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
    </Field>
  );

  const serviceEditor = (r: ServiceRow, what: What) => {
    switch (what) {
      case 'start':
        return (
          <Strip title="Correct start time" onSubmit={() => save('/sales/correct-start', { bookingId: r.bookingId, startedAt: onBusinessDay(day, time).toISOString(), reason })} onCancel={close} pending={act.isPending}>
            <Field label="Really started">
              <TimeInput required value={time} onChange={setTime} className="w-60" />
            </Field>
            {why}
          </Strip>
        );
      case 'service':
        return (
          <Strip title="Correct service" onSubmit={() => save('/sales/correct-service', { bookingId: r.bookingId, serviceId, reason })} onCancel={close} pending={act.isPending} disabled={serviceId === r.serviceId}>
            <div className="w-72">
              <Field label="Really served">
                <Select required value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
                  {(services.data?.services ?? [])
                    .filter((s) => s.active || s.id === r.serviceId)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} · {s.name}
                      </option>
                    ))}
                </Select>
              </Field>
            </div>
            {why}
          </Strip>
        );
      case 'room':
        return (
          <Strip title="Correct room" onSubmit={() => save('/sales/correct-room', { bookingId: r.bookingId, roomId: Number(roomId), reason })} onCancel={close} pending={act.isPending} disabled={!roomId || Number(roomId) === r.roomId}>
            <div className="w-44">
              <Field label="Really in">
                <Select required value={roomId} onChange={(e) => setRoomId(e.target.value)}>
                  <option value="">Choose a room…</option>
                  {(rooms.data?.rooms ?? [])
                    .filter((x) => x.active)
                    .map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                </Select>
              </Field>
            </div>
            {why}
          </Strip>
        );
      case 'added':
        return (
          <Strip title="Remove added time" onSubmit={() => save('/sales/remove-added-time', { bookingId: r.bookingId, minutes: removeMin, reason })} onCancel={close} pending={act.isPending}>
            <div className="w-44">
              <Field label="Remove">
                <Select required value={removeMin} onChange={(e) => setRemoveMin(Number(e.target.value))}>
                  {Array.from({ length: r.addedMin / 30 }, (_, i) => (i + 1) * 30).map((m) => (
                    <option key={m} value={m}>
                      {hoursText(m)}
                      {m === r.addedMin ? ' (all of it)' : ''}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            {why}
          </Strip>
        );
      case 'payment':
        return <PaymentEditor kind="sale" lines={r.sale!.payments} day={d ?? null} onCancel={close} onSaved={close} />;
      case 'add':
        return <AddServiceEditor r={r} day={day} dayRow={d ?? null} onCancel={close} onSaved={close} />;
      case 'remove': {
        const sum = (method: string) => r.sale!.payments.filter((p) => p.method === method).reduce((t, p) => t + p.amount, 0);
        const closed = d?.closedAt && d.expectedCash !== null ? d : null;
        const cashAfter = closed ? closed.expectedCash! - sum('cash') : null;
        return (
          <Strip
            title={`Remove service: ${r.serviceName}${r.addedMin > 0 ? ` + ${hoursText(r.addedMin)} added` : ''}, ${peso(r.sale!.amountDue)}`}
            onSubmit={() => save('/sales/remove-service', { bookingId: r.bookingId, reason })}
            onCancel={close}
            pending={act.isPending}
            note={
              <>
                It stops counting in the day’s sales, the Therapist’s Commission and Royalty
                {r.sale!.discountType === 'voucher' ? ', and its Voucher can be used again' : ''}.
                {closed && (
                  <>
                    {' '}
                    Expected cash {peso(closed.expectedCash)} → {peso(cashAfter)} · GCash {peso(closed.expectedGcash)} → {peso((closed.expectedGcash ?? 0) - sum('gcash'))} · counted stays{' '}
                    {peso(closed.countedCash)} · variance becomes {closed.countedCash === null ? 'not counted' : varianceText(closed.countedCash - cashAfter!)}.
                  </>
                )}
              </>
            }
          >
            {why}
          </Strip>
        );
      }
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Correct sales</h1>
          <p className="text-sm text-stone-600">
            Fix when a service really started, which service or room it was, added time or an Added Service entered by mistake or forgotten, how a sale was paid, or what was really counted at a Day Close.
          </p>
        </div>
        <Field label="Business Day">
          <div className="w-44">
            <Input type="date" max={todayManila()} value={day} onChange={(e) => (setDay(e.target.value), close())} />
          </div>
        </Field>
      </div>
      {(detail.error || act.error) && <Alert>{(detail.error ?? act.error)!.message}</Alert>}

      <Card title={`Day Close · ${longDate(day)}`}>
        {!d ? (
          <p className="text-sm text-stone-500">Nothing was recorded on this day.</p>
        ) : !d.closedAt ? (
          <p className="text-sm text-stone-600">
            <Badge tone="teal">Open</Badge> Not closed yet. A sale can still be corrected; the Day Close will count it.
          </p>
        ) : (
          <div className="space-y-3 text-sm">
            <p>
              Expected {peso(d.expectedCash)} cash · {peso(d.expectedGcash)} GCash · counted {peso(d.countedCash)} ·{' '}
              {d.variance === 0 ? 'no variance' : d.variance! > 0 ? `over ${peso(d.variance)}` : `short ${peso(-d.variance!)}`}
              {!counting && (
                <Button variant="secondary" className="ml-3 h-8 px-3" onClick={() => (setCounting(true), setCounted(String((d.countedCash ?? 0) / 100)), setReason(''), act.reset())}>
                  Correct count
                </Button>
              )}
            </p>
            {d.closeNote && (
              <p className="text-stone-600">
                <span className="font-medium">Close note:</span> {d.closeNote}
              </p>
            )}
            {counting && (
              <form
                className="flex flex-wrap items-end gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  act.mutate({ path: `/days/${day}/counted`, body: { countedCash: parsePesos(counted), reason } }, { onSuccess: () => setCounting(false) });
                }}
              >
                <Field label="Cash really counted (₱)">
                  <div className="w-36">
                    <Input required inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} />
                  </div>
                </Field>
                {why}
                <Button type="submit" disabled={parsePesos(counted) === null || act.isPending}>
                  Save count
                </Button>
                <Button type="button" variant="secondary" onClick={() => setCounting(false)}>
                  Cancel
                </Button>
              </form>
            )}
          </div>
        )}
        {tips.length > 0 && (
          <div className="mt-3 text-sm text-stone-600">
            <p>Tips paid by GCash, given from sales cash{d?.closedAt && ' (in the expected GCash, not in sales)'}:</p>
            <ul>
              {tips.map((t) => (
                <li key={t.id}>
                  {t.purpose} · {peso(t.amount)}
                </li>
              ))}
            </ul>
          </div>
        )}
        {corrections.length > 0 && <CorrectionsList corrections={corrections} />}
      </Card>

      <div className="flex w-fit flex-wrap gap-0.5 rounded-md border border-stone-300 bg-white p-0.5 text-sm" role="tablist">
        {(
          [
            ['services', `Services finished (${rows.length})`],
            ['vouchers', `Vouchers sold (${soldVouchers.length})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={section === key}
            onClick={() => (setSection(key), close())}
            className={`rounded px-3 py-1.5 ${section === key ? 'bg-teal-700 text-white' : 'text-stone-700 hover:bg-stone-100'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {section === 'services' && (
      <Card title={`Services finished (${rows.length})`}>
        {rows.length === 0 ? (
          <p className="text-sm text-stone-500">No finished services on this day.</p>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-stone-200">
                <th className={th}>Served</th>
                <th className={th}>Guest and service</th>
                <th className={th}>Therapist</th>
                <th className={th}>Room</th>
                <th className={th}>Discount</th>
                <th className={`${th} text-right`}>Paid</th>
                <th className={th} />
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {rows.map((r) => {
                const b = blocks(r);
                const mine = editing?.id === r.bookingId ? editing.what : null;
                return (
                  <Fragment key={r.bookingId}>
                    <tr className={mine ? 'bg-teal-50/60' : undefined}>
                      <td className={`${td} whitespace-nowrap tabular-nums`}>
                        {manilaTime(r.startedAt)}–{manilaTime(r.doneAt)}
                        {r.enteredLate && (
                          <span className="ml-2">
                            <Badge tone="amber">Entered late</Badge>
                          </span>
                        )}
                      </td>
                      <td className={td}>
                        {r.guestName || 'Walk-in guest'} · {r.serviceName}
                        {r.addedMin > 0 && <span className="text-stone-500"> + {hoursText(r.addedMin)} added</span>}
                        {r.addedService && (
                          <span className="ml-2">
                            <Badge tone="teal">Added service</Badge>
                          </span>
                        )}
                      </td>
                      <td className={td}>{r.therapistName}</td>
                      <td className={td}>{r.roomName ?? '—'}</td>
                      <td className={td}>
                        {r.sale ? `${DISCOUNT_LABELS[r.sale.discountType] ?? r.sale.discountType}${r.sale.discountAmount ? ` −${peso(r.sale.discountAmount)}` : ''}` : 'Not checked out'}
                      </td>
                      <td className={`${td} text-right tabular-nums`}>{r.sale ? (r.sale.payments.length ? paidText(r.sale.payments) : peso(r.sale.amountDue)) : '—'}</td>
                      <td className={`${td} text-right`}>
                        <CorrectMenu
                          options={[
                            ['start', 'Start time'],
                            ['service', 'Service'],
                            ['room', 'Room'],
                            ['added', 'Added time'],
                            ['payment', 'Payment method'],
                            ['add', 'Add a service after this'],
                            ['remove', 'Remove service'],
                          ].map(([what, label]) => ({ value: what as What, label: label!, blocked: b[what as What] }))}
                          onPick={(what) => open(r.bookingId, what, r)}
                        />
                      </td>
                    </tr>
                    {mine && (
                      <tr className="bg-teal-50/60">
                        <td colSpan={7} className="px-3 pb-4">
                          {serviceEditor(r, mine)}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
        <p className="mt-3 text-xs text-stone-500">
          <span className="font-medium">Start time:</span> the service keeps its length. A sale with no discount or a Promo is priced again by the checkout rules, so Happy Hours applies if the real
          time qualifies. Commission doesn’t change. <span className="font-medium">Service:</span> same start, the new service’s length and price; Senior, PWD and Complimentary are kept, a Promo is
          checked again, and the Commission follows the new service. <span className="font-medium">Added time:</span> the latest added time comes off, the end time comes back if it ran past, and
          the sale and Commission are priced again for what is left. Each way the difference comes off the cash payment, and a closed day’s expected cash follows; what was counted stays, so
          correct the count if needed. <span className="font-medium">Payment method:</span> Cash or GCash, same amount; the price, Commission and Royalty don’t change, only the day’s expected
          Cash and GCash. A companion who paid for several guests with one GCash transfer: each sale is GCash with that same reference.{' '}
          <span className="font-medium">Remove service:</span> an Added Service entered by mistake comes out whole, added time and all. It counts in no sales, Commission or Royalty, and a closed
          day’s expected cash drops by what was paid for it; what was counted stays. Refused once that Therapist’s Payroll for the week is approved.{' '}
          <span className="font-medium">Add a service after this:</span> an Added Service the desk forgot, after the last service of a paid stay, priced by the checkout rules at its start and paid by
          the method you pick; a closed day’s expected cash rises by it and what was counted stays. Not if the Therapist or Room was busy then, or the Therapist’s Payroll is approved.
        </p>
      </Card>

      )}

      {section === 'vouchers' && (
      <Card title={`Vouchers sold (${soldVouchers.length})`}>
        {soldVouchers.length === 0 ? (
          <p className="text-sm text-stone-500">No Vouchers sold on this day.</p>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-stone-200">
                <th className={th}>Sold</th>
                <th className={th}>Buyer and service</th>
                <th className={th}>Cards</th>
                <th className={`${th} text-right`}>Paid</th>
                <th className={th} />
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {soldVouchers.map((v) => {
                const mine = editing?.id === v.id ? editing.what : null;
                return (
                  <Fragment key={v.id}>
                    <tr className={mine ? 'bg-teal-50/60' : undefined}>
                      <td className={`${td} whitespace-nowrap tabular-nums`}>{manilaTime(v.createdAt)}</td>
                      <td className={td}>
                        {v.buyerName || 'Walk-in buyer'} · {v.serviceName}
                        <span className="text-stone-500">
                          {' '}
                          × {v.qtyPaid}
                          {v.qtyFree ? ` + ${v.qtyFree} free` : ''}
                        </span>
                      </td>
                      <td className={`${td} tabular-nums`}>{serialList(v.serials)}</td>
                      <td className={`${td} text-right tabular-nums`}>{v.payments.length ? paidText(v.payments) : peso(v.total)}</td>
                      <td className={`${td} text-right`}>
                        <CorrectMenu options={[{ value: 'payment', label: 'Payment method', blocked: v.payments.length ? null : 'nothing was paid' }]} onPick={(what) => open(v.id, what)} />
                      </td>
                    </tr>
                    {mine === 'payment' && (
                      <tr className="bg-teal-50/60">
                        <td colSpan={5} className="px-3 pb-4">
                          <PaymentEditor kind="voucher_sale" lines={v.payments} day={d ?? null} onCancel={close} onSaved={close} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
      )}
    </div>
  );
}

/** One "Correct…" dropdown per row: picking a correction opens it under the row. One that can't be made is greyed, with the reason. */
function CorrectMenu<T extends string>({ options, onPick }: { options: { value: T; label: string; blocked: string | null }[]; onPick: (value: T) => void }) {
  return (
    <Select aria-label="Correct" className="h-8 w-48 px-2" value="" onChange={(e) => e.target.value && onPick(e.target.value as T)}>
      <option value="">Correct…</option>
      {options.map((o) => (
        <option key={o.value} value={o.value} disabled={!!o.blocked}>
          {o.label}
          {o.blocked ? ` (${o.blocked})` : ''}
        </option>
      ))}
    </Select>
  );
}

/** The full-width box under a row where one correction is made. */
function Strip({ title, children, onSubmit, onCancel, pending, disabled, note }: { title: string; children: ReactNode; onSubmit: () => void; onCancel: () => void; pending: boolean; disabled?: boolean; note?: ReactNode }) {
  return (
    <form
      className="rounded-md border border-teal-200 bg-white p-3"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <p className="mb-2 text-sm font-semibold text-stone-800">{title}</p>
      <div className="flex flex-wrap items-end gap-3">
        {children}
        <Button type="submit" disabled={pending || disabled}>
          Save
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {note && <p className="mt-2 text-sm text-stone-600">{note}</p>}
    </form>
  );
}

const DISCOUNTS = [
  ['none', 'None (a running Promo applies by itself)'],
  ['senior', 'Senior Citizen'],
  ['pwd', 'PWD'],
  ['complimentary', 'Complimentary'],
] as const;
type AddDiscount = (typeof DISCOUNTS)[number][0];
type AddPreview = {
  startedAt: string;
  doneAt: string;
  therapistName: string;
  regularPrice: number;
  discount: { type: string; amount: number };
  amountDue: number;
  commissionAmount: number;
  day: { expectedCash: number; expectedGcash: number; variance: number | null } | null;
};

/** An Added Service the desk forgot: after the last Service of a paid stay, priced by the checkout rules, paid by the method picked. */
function AddServiceEditor({ r, day, dayRow, onCancel, onSaved }: { r: ServiceRow; day: string; dayRow: DayRow | null; onCancel: () => void; onSaved: () => void }) {
  const qc = useQueryClient();
  const services = useServices();
  const staff = useClockStaff();
  const [serviceId, setServiceId] = useState('');
  const [therapistId, setTherapistId] = useState(r.therapistId ?? '');
  const [time, setTime] = useState(manilaTime24(r.doneAt));
  const [discount, setDiscount] = useState<AddDiscount>('none');
  const [idNumber, setIdNumber] = useState('');
  const [method, setMethod] = useState('cash');
  const [gcashRef, setGcashRef] = useState('');
  const [reason, setReason] = useState('');
  const statutory = discount === 'senior' || discount === 'pwd' ? discount : null;
  // The preview is priced before the ID number or reason is typed; saving sends the real ones.
  const priceBody = {
    afterBookingId: r.bookingId,
    serviceId,
    therapistId: therapistId || undefined,
    startedAt: time ? onBusinessDay(day, time).toISOString() : undefined,
    statutory: statutory ? { kind: statutory, idNumber: 'preview' } : null,
    complimentaryReason: discount === 'complimentary' ? 'preview' : null,
    method,
  };
  const preview = useQuery({
    queryKey: ['add-service-preview', priceBody],
    queryFn: () => api<AddPreview>('/sales/add-service', { body: { ...priceBody, preview: true } }),
    enabled: !!serviceId,
    retry: false,
  });
  const save = useMutation({
    mutationFn: () =>
      api('/sales/add-service', {
        body: {
          ...priceBody,
          statutory: statutory ? { kind: statutory, idNumber: idNumber.trim() } : null,
          complimentaryReason: discount === 'complimentary' ? reason : null,
          gcashRef: method === 'gcash' ? gcashRef.trim() : null,
          reason,
        },
      }),
    onSettled: () => {
      for (const key of ['day-detail', 'front-desk', 'cash', 'close-preview', 'reports', 'dashboard']) qc.invalidateQueries({ queryKey: [key] });
    },
    onSuccess: onSaved,
  });
  const p = preview.data;
  const therapists = (staff.data?.staff ?? []).filter((x) => x.kind === 'therapist');
  const closed = dayRow?.closedAt && dayRow.expectedCash !== null ? dayRow : null;
  const note = p ? (
    <>
      {manilaTime(p.startedAt)}–{manilaTime(p.doneAt)} with {p.therapistName} · {peso(p.amountDue)}
      {p.discount.amount ? ` after ${DISCOUNT_LABELS[p.discount.type] ?? p.discount.type} −${peso(p.discount.amount)}` : ''} · Commission {peso(p.commissionAmount)}
      {p.day && closed && (
        <>
          {' '}
          · Expected cash {peso(closed.expectedCash)} → {peso(p.day.expectedCash)}
          {method === 'gcash' && (
            <>
              {' '}
              · GCash {peso(closed.expectedGcash ?? 0)} → {peso(p.day.expectedGcash)}
            </>
          )}{' '}
          · counted stays {peso(closed.countedCash)}
          {p.day.variance !== null && <> · variance becomes {varianceText(p.day.variance)}</>}
        </>
      )}
    </>
  ) : null;

  return (
    <div className="space-y-2">
      {(save.error || preview.error) && <Alert>{(save.error ?? preview.error)!.message}</Alert>}
      <Strip
        title={`Add a service after ${r.serviceName}`}
        onSubmit={() => save.mutate()}
        onCancel={onCancel}
        pending={save.isPending}
        disabled={!p || (statutory !== null && idNumber.trim().length < 3) || (method === 'gcash' && !gcashRef.trim())}
        note={note}
      >
        <div className="w-72">
          <Field label="Service">
            <Select required value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
              <option value="">Choose a service…</option>
              {(services.data?.services ?? [])
                .filter((x) => x.active)
                .map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.code} · {x.name}
                  </option>
                ))}
            </Select>
          </Field>
        </div>
        <div className="w-44">
          <Field label="Therapist">
            <Select value={therapistId} onChange={(e) => setTherapistId(e.target.value)}>
              {!therapists.some((t) => t.id === therapistId) && <option value={therapistId}>{r.therapistName}</option>}
              {therapists.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.displayName}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Started">
          <TimeInput required value={time} onChange={setTime} className="w-60" />
        </Field>
        <div className="w-56">
          <Field label="Discount">
            <Select value={discount} onChange={(e) => setDiscount(e.target.value as AddDiscount)}>
              {DISCOUNTS.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {statutory && (
          <Field label="ID number">
            <div className="w-40">
              <Input required minLength={3} value={idNumber} onChange={(e) => setIdNumber(e.target.value)} />
            </div>
          </Field>
        )}
        <div className="w-32">
          <Field label="Paid by">
            <Select value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="cash">Cash</option>
              <option value="gcash">GCash</option>
            </Select>
          </Field>
        </div>
        {method === 'gcash' && (
          <Field label="GCash reference">
            <div className="w-44">
              <Input required maxLength={40} value={gcashRef} onChange={(e) => setGcashRef(e.target.value)} />
            </div>
          </Field>
        )}
        <Field label="Why">
          <div className="w-64">
            <Input required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        </Field>
      </Strip>
    </div>
  );
}

/** Cash or GCash for each payment line of one sale; GCash needs its reference. Shows what a closed day's figures become. */
function PaymentEditor({ kind, lines, day, onCancel, onSaved }: { kind: 'sale' | 'voucher_sale'; lines: PaymentLine[]; day: DayRow | null; onCancel: () => void; onSaved: () => void }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState(() => lines.map((p) => ({ method: p.method, gcashRef: p.gcashRef ?? '' })));
  const [reason, setReason] = useState('');
  const changed = lines.map((p, i) => ({ line: p, next: draft[i]! })).filter(({ line, next }) => next.method !== line.method || (next.method === 'gcash' && next.gcashRef.trim() !== (line.gcashRef ?? '')));
  const missingRef = changed.some(({ next }) => next.method === 'gcash' && !next.gcashRef.trim());
  const save = useMutation({
    // One line at a time, so a refusal names the line it was about.
    mutationFn: async () => {
      for (const { line, next } of changed) {
        await api('/sales/correct-payment', { body: { kind, paymentId: line.id, method: next.method, gcashRef: next.method === 'gcash' ? next.gcashRef.trim() : null, reason } });
      }
    },
    onSettled: () => {
      for (const key of ['day-detail', 'front-desk', 'cash', 'close-preview', 'reports', 'dashboard', 'voucher-sales']) qc.invalidateQueries({ queryKey: [key] });
    },
    onSuccess: onSaved,
  });
  // Cash that moves into (+) or out of (−) the day's expected cash.
  const toCash = changed.reduce((s, { line, next }) => (next.method === line.method ? s : s + (next.method === 'cash' ? line.amount : -line.amount)), 0);
  const note =
    toCash === 0 ? null : day?.closedAt && day.expectedCash !== null ? (
      <>
        Expected cash {peso(day.expectedCash)} → {peso(day.expectedCash + toCash)} · GCash {peso(day.expectedGcash ?? 0)} → {peso((day.expectedGcash ?? 0) - toCash)} · counted stays {peso(day.countedCash)}
        {day.countedCash !== null && <> · variance becomes {varianceText(day.countedCash - (day.expectedCash + toCash))}</>}
      </>
    ) : (
      <>The Day Close will count {peso(Math.abs(toCash))} {toCash > 0 ? 'more' : 'less'} cash and the same amount {toCash > 0 ? 'less' : 'more'} in GCash.</>
    );

  return (
    <div className="space-y-2">
      {save.error && <Alert>{save.error.message}</Alert>}
      <Strip title="Correct payment method" onSubmit={() => save.mutate()} onCancel={onCancel} pending={save.isPending} disabled={changed.length === 0 || missingRef} note={note}>
        {lines.map((p, i) => (
          <div key={p.id} className="flex items-end gap-2">
            <div className="w-40">
              <Field label={`${peso(p.amount)} paid by`}>
                <Select value={draft[i]!.method} onChange={(e) => setDraft((x) => x.map((v, j) => (j === i ? { ...v, method: e.target.value } : v)))}>
                  <option value="cash">Cash</option>
                  <option value="gcash">GCash</option>
                </Select>
              </Field>
            </div>
            {draft[i]!.method === 'gcash' && (
              <Field label="GCash reference">
                <div className="w-44">
                  <Input required maxLength={40} value={draft[i]!.gcashRef} onChange={(e) => setDraft((x) => x.map((v, j) => (j === i ? { ...v, gcashRef: e.target.value } : v)))} />
                </div>
              </Field>
            )}
          </div>
        ))}
        <Field label="Why">
          <div className="w-64">
            <Input required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        </Field>
      </Strip>
    </div>
  );
}

function varianceText(v: number) {
  return v === 0 ? 'none' : v > 0 ? `over ${peso(v)}` : `short ${peso(-v)}`;
}

/** NTL-SM-0271 … NTL-SM-0276 as "NTL-SM-0271 to 0276"; a single card as itself. */
/** Each card sold, as entered: the cards handed over are not always one after another. */
function serialList(serials: string[]) {
  return serials.length ? serials.join(', ') : '—';
}

/** 30 → "30 min", 60 → "1 hr", 90 → "1 hr 30 min". */
function hoursText(min: number) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return [h ? `${h} hr` : '', m ? `${m} min` : ''].filter(Boolean).join(' ');
}

/** An ISO instant as HH:MM in Manila, for a time box. */
function manilaTime24(iso: string) {
  return new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit' });
}

/** Each correction made to the day, under the close note: when, by whom, what changed and why. */
function CorrectionsList({ corrections }: { corrections: Detail['corrections'] }) {
  return (
    <div className="border-t border-stone-100 pt-3 text-sm">
      <p className="mb-1 font-medium">Corrections ({corrections.length})</p>
      <ul className="space-y-1.5">
        {corrections.map((x) => (
          <li key={x.id}>
            <span className="text-stone-500">
              {new Date(x.at).toLocaleString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}
              {x.byName && ` · ${x.byName}`}
            </span>
            <span className="block">
              <span className="font-medium">{x.label}</span>
              {x.detail && <> · {x.detail}</>}
            </span>
            {x.reason && <span className="block text-stone-600">Why: {x.reason}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
