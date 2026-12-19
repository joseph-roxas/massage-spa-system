import { Fragment, useState, type FormEvent } from 'react';
import { Alert, Badge, Button, Card, Field, FormPanel, Input, Select, td, th } from '../components/ui';
import { CorrectionForm, CountFollowUp, type CountCheck } from '../components/CorrectionForm';
import { VaultCard } from '../components/VaultCard';
import { useCan } from '../lib/auth';
import { TRANSFER_LABELS, useCashAction, useCashSummary, useCashTransfers, type CashSummary, type CashTransfer } from '../lib/cash';
import { longDate, parsePesos, peso, pesosText, todayManila } from '../lib/format';

function daysAgo(n: number): string {
  const d = new Date(`${todayManila()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

/** The owner confirms a handover: the amount counted, when, and who received it. */
function ReceiveForm({ handover, onDone }: { handover: CashTransfer; onDone: () => void }) {
  const save = useCashAction();
  const [amount, setAmount] = useState(pesosText(handover.amount));
  const [receivedOn, setReceivedOn] = useState(todayManila());
  const [who, setWho] = useState<'me' | 'other'>('me');
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const centavos = parsePesos(amount);
  const diff = centavos === null ? 0 : centavos - handover.amount;

  function submit(e: FormEvent) {
    e.preventDefault();
    save.mutate(
      {
        path: `/cash/handovers/${handover.id}/receive`,
        body: { receivedAmount: centavos, receivedOn, receivedByName: who === 'other' ? name : undefined, note: note || undefined },
      },
      { onSuccess: onDone },
    );
  }

  return (
    <FormPanel onSubmit={submit}>
      {save.error && <Alert>{save.error.message}</Alert>}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Field label="Amount counted (₱)" hint={diff === 0 ? 'Matches the handover' : diff > 0 ? `Over by ${peso(diff)}` : `Short by ${peso(-diff)}`}>
          <Input required inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="Received on">
          <Input type="date" required max={todayManila()} value={receivedOn} onChange={(e) => setReceivedOn(e.target.value)} />
        </Field>
        <Field label="Received by">
          <Select value={who} onChange={(e) => setWho(e.target.value as 'me' | 'other')}>
            <option value="me">Me</option>
            <option value="other">Someone for me</option>
          </Select>
        </Field>
        {who === 'other' && (
          <Field label="Their name">
            <Input required minLength={2} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
        )}
      </div>
      <Field label={diff ? 'Why is it different?' : 'Note (optional)'}>
        <Input required={diff !== 0} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={centavos === null || save.isPending}>Confirm received</Button>
      </div>
    </FormPanel>
  );
}

/** The cash sales stacked in the shop since the last handover, day by day, adding up to the figure above. Worded for someone new to the shop. */
function SinceHandover({ since, afterHandover }: { since: NonNullable<CashSummary['sinceHandover']>; afterHandover: boolean }) {
  const lines: [string, number, string?][] = [
    ...since.days.map((d): [string, number] => [`Cash sales on ${longDate(d.day)}`, d.cash]),
    ...(since.carried
      ? [
          (afterHandover
            ? ['Cash kept after the last handover', since.carried, 'Cash that stayed in the shop when the last handover was made.']
            : ['Cash counted at the start', since.carried, 'The cash the owner counted in the shop when the count was started.']) as [string, number, string],
        ]
      : []),
    ...(since.paidOut
      ? [['Paid out from sales cash', -since.paidOut, 'Laundry, payroll, cash advances, GCash tips and petty cash refills paid from this cash.'] as [string, number, string]]
      : []),
    ...(since.countDifference
      ? [
          [
            since.countDifference > 0 ? 'Extra cash found at Day Close' : 'Cash missing at Day Close',
            since.countDifference,
            since.countDifference > 0
              ? 'The drawer had more cash than the system expected when the day was closed.'
              : 'The drawer had less cash than the system expected when the day was closed.',
          ] as [string, number, string],
        ]
      : []),
  ];
  if (!lines.length) return null;
  return (
    <div className="mt-3 border-t border-stone-100 pt-2 text-sm">
      <p className="mb-1 text-xs text-stone-500">How this amount adds up:</p>
      <dl className="space-y-1">
        {lines.map(([label, amount, hint]) => (
          <div key={label}>
            <div className="flex justify-between gap-3">
              <dt className="text-stone-600">{label}</dt>
              <dd className={`tabular-nums ${amount < 0 ? 'text-stone-500' : ''}`}>{amount < 0 ? `−${peso(-amount)}` : peso(amount)}</dd>
            </div>
            {hint && <p className="text-xs text-stone-500">{hint}</p>}
          </div>
        ))}
      </dl>
    </div>
  );
}

/** What petty cash was used for since it was last topped up, newest first. */
function PettyUsed({ used }: { used: CashSummary['pettyUsed'] }) {
  const { lastTopUp, items, total, notRefilled } = used;
  return (
    <div className="mt-3 border-t border-stone-100 pt-2 text-sm">
      <p className="mb-1 text-xs text-stone-500">{lastTopUp ? `Used since the top-up of ${peso(lastTopUp.amount)} on ${longDate(lastTopUp.day)}:` : 'Used so far:'}</p>
      {items.length === 0 && <p className="text-stone-600">Nothing yet.</p>}
      {items.length > 0 && (
        <ul className="space-y-1">
          {items.map((i) => (
            <li key={i.id} className="flex justify-between gap-3">
              <span className="min-w-0 break-words text-stone-700">
                {i.purpose}
                <span className="block text-xs text-stone-500">{longDate(i.day)}</span>
              </span>
              <span className="tabular-nums">{peso(i.amount)}</span>
            </li>
          ))}
        </ul>
      )}
      {items.length > 0 && (
        <p className="mt-2 flex justify-between gap-3 border-t border-stone-100 pt-1 font-semibold">
          <span>Total used</span>
          <span className="tabular-nums">{peso(total)}</span>
        </p>
      )}
      {notRefilled > 0 && (
        <p className="mt-1 flex justify-between gap-3 text-stone-600">
          <span>Still missing after the last top-up</span>
          <span className="tabular-nums">{peso(notRefilled)}</span>
        </p>
      )}
    </div>
  );
}

/** Under Therapists: the week's net pay, who got it, and what is still needed to finish. */
function PayProgress({ progress }: { progress: CashSummary['payProgress'] }) {
  if (!progress) return <p className="mt-1 pl-4 text-xs text-stone-500">Payroll not generated yet.</p>;
  const { net, full, part, unpaid, drafts, needed, short } = progress;
  const lines: [string, number, number, string?][] = [
    ['Net pay due', net.count, net.amount],
    ['Fully paid', full.count, full.amount],
    ['Partly paid', part.count, part.amount, part.count ? `of ${peso(part.of)}` : undefined],
    ['Unpaid', unpaid.count, unpaid.amount, unpaid.count ? 'nothing received yet' : undefined],
  ];
  return (
    <div className="mb-3 mt-1 border-l-2 border-stone-100 pl-4 text-sm">
      <table className="w-full">
        <tbody>
          {lines.map(([label, count, amount, hint]) => (
            <tr key={label} className="align-top">
              <th scope="row" className="py-0.5 pr-2 text-left font-normal text-stone-600">{label}</th>
              <td className="py-0.5 pr-2 text-right tabular-nums text-stone-600">{count}</td>
              <td className="py-0.5 text-right tabular-nums">
                {peso(amount)}
                {hint && <span className="block text-xs text-stone-500">{hint}</span>}
              </td>
            </tr>
          ))}
          <tr className="border-t border-stone-100 align-top font-semibold">
            <th scope="row" colSpan={2} className="pt-1 pr-2 text-left">Needed to complete payroll</th>
            <td className="pt-1 text-right tabular-nums">{peso(needed)}</td>
          </tr>
        </tbody>
      </table>
      {needed > 0 && <p className={`text-xs ${short ? 'text-amber-800' : 'text-teal-800'}`}>{short ? `Sales cash in the shop is ${peso(short)} short.` : 'Enough sales cash in the shop.'}</p>}
      {drafts > 0 && <p className="text-xs text-stone-500">{drafts === net.count ? 'Not approved yet' : `${drafts} not approved yet`}, so amounts can still change.</p>}
    </div>
  );
}

/** Restarts the running count of Sales Cash from what is actually in the shop, e.g. at go-live. */
function OpeningForm({ onDone }: { onDone: () => void }) {
  const save = useCashAction();
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const centavos = parsePesos(amount);
  return (
    <FormPanel
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({ path: '/cash/opening', body: { amount: centavos, note: note || undefined } }, { onSuccess: onDone });
      }}
    >
      {save.error && <Alert>{save.error.message}</Alert>}
      <p className="text-sm text-stone-600">
        Count the sales cash in the shop now, without the ₱800 petty cash. Day Close and the reminders run on from this count.
      </p>
      <div className="grid grid-cols-[10rem_1fr] gap-3">
        <Field label="Sales cash counted (₱)">
          <Input required inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="Note (optional)">
          <Input value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={centavos === null || save.isPending}>Save count</Button>
      </div>
    </FormPanel>
  );
}

export function CashPage() {
  const isOwner = useCan('cash.receive');
  const canCorrect = useCan('day.reopen');
  const summary = useCashSummary();
  const remove = useCashAction();
  const [removing, setRemoving] = useState<string | null>(null);
  const [check, setCheck] = useState<CountCheck | null>(null);
  // A week is enough to see at a glance; older days are a date change away.
  const [from, setFrom] = useState(daysAgo(6));
  const [to, setTo] = useState(todayManila());
  const history = useCashTransfers(from, to);
  const [receiving, setReceiving] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const s = summary.data;
  const rows = history.data?.transfers ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Cash</h1>
        {isOwner && !opening && (
          <Button variant="secondary" onClick={() => setOpening(true)}>Count sales cash in the shop</Button>
        )}
      </div>
      {opening && <OpeningForm onDone={() => setOpening(false)} />}

      {s && s.waiting.length > 0 && (
        <section className="rounded-lg border-2 border-amber-400 bg-amber-50">
          <header className="border-b border-amber-200 px-4 py-3 2xl:px-5">
            <h2 className="font-semibold text-amber-900">Handovers to confirm ({s.waiting.length})</h2>
          </header>
          <div className="px-4 2xl:px-5">
            <ul className="divide-y divide-amber-200 text-sm">
              {s.waiting.map((h) => (
                <li key={h.id} className="space-y-3 py-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="flex-1">
                      <span className="font-semibold tabular-nums">{peso(h.amount)}</span> handed over {longDate(h.businessDay)}
                      {h.note && <span className="text-stone-500"> · {h.note}</span>}
                    </span>
                    {isOwner && receiving !== h.id && <Button onClick={() => setReceiving(h.id)}>Received</Button>}
                    {!isOwner && <Badge tone="amber">Waiting for confirmation</Badge>}
                  </div>
                  {receiving === h.id && <ReceiveForm handover={h} onDone={() => setReceiving(null)} />}
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {s && (
        <div className="grid gap-4 sm:grid-cols-3">
          <Card title="Sales cash in the shop">
            <p className="text-2xl font-semibold tabular-nums">{peso(s.salesCash)}</p>
            <p className="text-xs text-stone-500">{s.lastHandover ? `Last handover ${longDate(s.lastHandover.businessDay)}` : 'No handover yet'}</p>
            {s.sinceHandover && <SinceHandover since={s.sinceHandover} afterHandover={!!s.lastHandover} />}
          </Card>
          <Card title="Petty cash">
            <p className="text-2xl font-semibold tabular-nums">{peso(s.pettyCash)}</p>
            <p className="text-xs text-stone-500">Kept at ₱800: top it up from the Front Desk whenever it runs low</p>
            <PettyUsed used={s.pettyUsed} />
          </Card>
          <Card title="Pay week">
            <p className="text-sm">
              Therapists, week of {longDate(s.payWeek.start)} {s.payrollReleased ? <Badge tone="teal">paid</Badge> : <Badge tone="amber">not all paid</Badge>}
            </p>
            {s.seesPay && <PayProgress progress={s.payProgress} />}
            <p className="mt-1 text-sm">
              Receptionist, week of {longDate(s.receptionistPayWeek.start)} {s.receptionistPaid ? <Badge tone="teal">paid</Badge> : <Badge tone="amber">not paid</Badge>}
            </p>
            <p className="mt-1 text-sm">
              Laundry this week {s.laundryPaid ? <Badge tone="teal">paid</Badge> : <Badge tone="amber">not yet</Badge>}
            </p>
          </Card>
        </div>
      )}

      {check && <CountFollowUp key={`${check.day}:${check.variance}`} check={check} onDone={() => setCheck(null)} />}

      <VaultCard />

      <Card title="History">
        <div className="mb-4 grid grid-cols-2 gap-3 sm:w-96">
          <Field label="From">
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="To">
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
        {(history.error || remove.error) && <Alert>{(history.error ?? remove.error)!.message}</Alert>}
        {rows.length === 0 ? (
          <p className="text-sm text-stone-500">Nothing in these dates.</p>
        ) : (
          <div>
            <table className="w-full">
              <thead>
                <tr className="border-b border-stone-200">
                  <th className={th}>Day</th>
                  <th className={th}>What</th>
                  <th className={`${th} text-right`}>Amount</th>
                  <th className={th}>Received</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {rows.map((t) => (
                  <Fragment key={t.id}>
                  <tr>
                    <td className={td}>{longDate(t.businessDay)}</td>
                    <td className={td}>
                      {TRANSFER_LABELS[t.kind]}
                      {t.kind === 'payroll' && t.paidToName && (
                        <>
                          {' '}to <span className="font-medium">{t.paidToName}</span>
                          {t.payWeekStart && <span className="text-stone-500"> · week of {longDate(t.payWeekStart)}</span>}
                        </>
                      )}
                      <span className="block text-xs text-stone-500">
                        {t.createdByName}
                        {t.note && ` · ${t.note}`}
                      </span>
                    </td>
                    <td className={`${td} text-right tabular-nums`}>{peso(t.amount)}</td>
                    <td className={td}>
                      {t.kind !== 'handover' ? (
                        ''
                      ) : t.confirmedAt ? (
                        <>
                          {peso(t.receivedAmount)} on {longDate(t.receivedOn!)} by {t.receivedByName ?? t.confirmedByName}
                          {t.receivedAmount !== t.amount && <Badge tone="red">{t.receivedAmount! > t.amount ? 'Over' : 'Short'}</Badge>}
                          {t.receiveNote && <span className="block text-xs text-stone-500">{t.receiveNote}</span>}
                        </>
                      ) : (
                        <Badge tone="amber">Waiting for confirmation</Badge>
                      )}
                      {(t.kind === 'handover' || t.kind === 'petty_topup') && !t.confirmedAt && !t.dayClosed && (
                        <button
                          type="button"
                          className="ml-2 text-xs text-stone-500 underline"
                          onClick={() => confirm(`Remove this ${TRANSFER_LABELS[t.kind].toLowerCase()} of ${peso(t.amount)}?`) && remove.mutate({ path: `/cash/transfers/${t.id}`, method: 'DELETE' })}
                        >
                          Remove
                        </button>
                      )}
                      {t.kind === 'handover' && !t.confirmedAt && t.dayClosed && canCorrect && (
                        <button
                          type="button"
                          className="ml-2 text-xs text-stone-500 underline"
                          onClick={() => (setRemoving(t.id), setCheck(null))}
                        >
                          Remove
                        </button>
                      )}
                    </td>
                  </tr>
                  {removing === t.id && (
                    <tr className="bg-teal-50/60">
                      <td colSpan={4} className="px-3 pb-4">
                        <CorrectionForm
                          title={`Remove this handover of ${peso(t.amount)}, ${longDate(t.businessDay)}`}
                          note="Only if no cash left the drawer."
                          day={t.businessDay}
                          path={`/cash/handovers/${t.id}/remove`}
                          body={{}}
                          onCancel={() => setRemoving(null)}
                          onSaved={(left) => (setRemoving(null), setCheck(left))}
                        />
                      </td>
                    </tr>
                  )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
