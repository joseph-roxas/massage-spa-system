import { Fragment, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Alert, Badge, Button, Card, Checkbox, Field, Input, td, th } from '../../components/ui';
import { CorrectionForm, CountFollowUp, type CountCheck } from '../../components/CorrectionForm';
import { Modal } from '../../components/Modal';
import { api } from '../../lib/api';
import { useCan } from '../../lib/auth';
import { longDate, parsePesos, peso, pesosText, todayManila } from '../../lib/format';
import { usePayrollAction, useBalances, type Balance, type CashAdvance } from '../../lib/payroll';

function GiveDialog({ person, onClose }: { person: Balance; onClose: () => void }) {
  const canOverride = useCan('cash_advance.override');
  const act = usePayrollAction();
  const [amount, setAmount] = useState('');
  const [fromDrawer, setFromDrawer] = useState(true);
  const [note, setNote] = useState('');
  const [override, setOverride] = useState(false);
  const value = parsePesos(amount);
  const cap = person.cap?.cap;
  const above = cap !== undefined && value !== null && value > cap;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (value === null) return;
    act.mutate({ path: '/cash-advances', body: { staffId: person.staffId, amount: value, fromDrawer, note, override } }, { onSuccess: onClose });
  }

  return (
    <Modal title={`Cash Advance · ${person.displayName}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {act.error && <Alert>{act.error.message}</Alert>}
        {person.cap ? (
          <p className="text-sm text-stone-600">
            Deducted from the payroll for the week of {longDate(person.cap.week.start)}. Can take up to <strong>{peso(person.cap.cap)}</strong>
            {person.cap.taken > 0 && ` (already took ${peso(person.cap.taken)})`}.
          </p>
        ) : (
          <p className="text-sm text-stone-600">
            Added to the balance of {peso(person.balance)}. Each payroll repays {peso(person.caRepayment ?? 0)} until it is paid off.
          </p>
        )}
        <Field label="Amount" hint={above ? 'More than the limit' : undefined}>
          <Input inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="Note (optional)">
          <Input value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <Checkbox label="Paid out of the shop’s cash now (counted at Day Close)" checked={fromDrawer} onChange={(e) => setFromDrawer(e.target.checked)} />
        {!fromDrawer && <p className="text-xs text-stone-500">Only charged to {person.displayName}: the shop’s cash is not touched. Use this when the money already left, e.g. cash missing at a Day Close.</p>}
        {above && canOverride && <Checkbox label="Allow more than the limit" checked={override} onChange={(e) => setOverride(e.target.checked)} />}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={value === null || value <= 0 || act.isPending || (above && !override)}>
            Give {value ? peso(value) : ''}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function OpeningDialog({ person, onClose }: { person: Balance; onClose: () => void }) {
  const act = usePayrollAction();
  const [amount, setAmount] = useState(person.suggestedOpening ? pesosText(person.suggestedOpening) : '');
  const value = parsePesos(amount);
  return (
    <Modal title={`Opening CA balance · ${person.displayName}`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (value !== null) act.mutate({ path: '/cash-advances/opening', method: 'PUT', body: { staffId: person.staffId, amount: value } }, { onSuccess: onClose });
        }}
      >
        {act.error && <Alert>{act.error.message}</Alert>}
        <p className="text-sm text-stone-600">What {person.displayName} already owed before using the system. Replaces any earlier opening balance.</p>
        {person.suggestedOpening ? <p className="text-sm text-stone-600">Filled in from the last Past Payslip. Take off anything repaid since.</p> : null}
        <Field label="Amount owed">
          <Input inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={value === null || act.isPending}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

/** The Super Admin forgives part or all of what someone owes, with the reason. */
function WriteOffDialog({ person, onClose }: { person: Balance; onClose: () => void }) {
  const act = usePayrollAction();
  const [amount, setAmount] = useState(pesosText(person.balance));
  const [reason, setReason] = useState('');
  const value = parsePesos(amount);
  const tooMuch = value !== null && value > person.balance;
  return (
    <Modal title={`Write off CA balance · ${person.displayName}`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (value !== null) act.mutate({ path: '/cash-advances/write-off', body: { staffId: person.staffId, amount: value, reason } }, { onSuccess: onClose });
        }}
      >
        {act.error && <Alert>{act.error.message}</Alert>}
        <p className="text-sm text-stone-600">
          Takes the amount off what {person.displayName} owes ({peso(person.balance)}) without any money coming in. It stays in the history as Written off, with the reason.
        </p>
        <Field label="Amount to write off" hint={tooMuch ? 'More than is owed' : undefined}>
          <Input inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} className="w-36" />
        </Field>
        <Field label="Reason">
          <Input required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={value === null || value <= 0 || tooMuch || reason.trim().length < 3 || act.isPending}>
            Write off {value ? peso(value) : ''}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

const QUICK_REPAYMENTS = [50_000, 75_000, 100_000];

/** The standing amount taken from each of the Receptionist's Payrolls toward her balance. */
function RepaymentDialog({ person, onClose }: { person: Balance; onClose: () => void }) {
  const act = usePayrollAction();
  const [amount, setAmount] = useState(pesosText(person.caRepayment ?? 50_000));
  const value = parsePesos(amount);
  return (
    <Modal title={`CA Repayment · ${person.displayName}`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (value !== null) act.mutate({ path: `/settings/staff/${person.staffId}`, method: 'PATCH', body: { caRepayment: value } }, { onSuccess: onClose });
        }}
      >
        {act.error && <Alert>{act.error.message}</Alert>}
        <p className="text-sm text-stone-600">
          Taken from every payroll until the balance of {peso(person.balance)} is paid off; the last one only takes what is left. You can still change it on a single week’s payroll.
        </p>
        <div className="flex flex-wrap gap-2">
          {QUICK_REPAYMENTS.map((q) => (
            <Button key={q} type="button" variant={value === q ? 'primary' : 'secondary'} onClick={() => setAmount(pesosText(q))}>
              {peso(q)}
            </Button>
          ))}
        </div>
        <Field label="Or another amount">
          <Input inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} className="w-36" />
        </Field>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={value === null || act.isPending}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

const ENTRY_LABEL = { opening: 'Opening balance', advance: 'Cash Advance', repayment: 'Repaid from payroll', write_off: 'Written off' } as const;
type LedgerRow = { id: string; entry: keyof typeof ENTRY_LABEL; amount: number; createdAt: string; cashAdvanceId: string | null; note: string | null };

function History({ person }: { person: Balance }) {
  const act = usePayrollAction();
  const canMove = useCan('day.reopen');
  const [moving, setMoving] = useState<string | null>(null);
  const [check, setCheck] = useState<CountCheck | null>(null);
  const { data } = useQuery({
    queryKey: ['cash-advances', 'history', person.staffId],
    queryFn: () => api<{ ledger: LedgerRow[]; advances: CashAdvance[] }>(`/cash-advances?staffId=${person.staffId}`),
  });
  const today = todayManila();
  if (!data) return null;
  if (!data.ledger.length) return <p className="px-3 py-2 text-sm text-stone-500">No Cash Advances yet.</p>;
  return (
    <div className="px-3 pb-3">
      {act.error && <Alert>{act.error.message}</Alert>}
      {check && <CountFollowUp key={`${check.day}:${check.variance}`} check={check} onDone={() => setCheck(null)} />}
      <ul className="divide-y divide-stone-100 rounded-md border border-stone-200 bg-white text-sm">
        {data.ledger.map((l) => {
          const advance = data.advances.find((a) => a.id === l.cashAdvanceId);
          return (
            <li key={l.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
              <span className="w-32 text-stone-500">{longDate(advance?.businessDay ?? l.createdAt.slice(0, 10))}</span>
              <span className="flex-1">
                {ENTRY_LABEL[l.entry]}
                {advance?.note && <span className="text-stone-500"> · {advance.note}</span>}
                {l.note && <span className="text-stone-500"> · {l.note}</span>}
                {advance?.overrideBy && <Badge tone="amber">Over the limit</Badge>}
                {advance && <span className="text-xs text-stone-500"> · {advance.cashOutId ? 'paid out of the shop’s cash' : 'not from the shop’s cash'}</span>}
              </span>
              <span className="tabular-nums">{l.entry === 'repayment' || l.entry === 'write_off' ? `−${peso(l.amount)}` : peso(l.amount)}</span>
              {advance?.cashOutId && canMove && (
                <button
                  type="button"
                  className="text-xs text-stone-500 underline"
                  onClick={() => (setMoving(advance.id), setCheck(null))}
                >
                  Not from the shop’s cash
                </button>
              )}
              {advance && advance.businessDay >= today && (
                <button
                  type="button"
                  className="text-xs text-stone-500 underline"
                  onClick={() => confirm('Remove this Cash Advance? Use this only for a mistake.') && act.mutate({ path: `/cash-advances/${advance.id}`, method: 'DELETE' })}
                >
                  Remove
                </button>
              )}
              {advance && moving === advance.id && (
                <div className="w-full">
                  <CorrectionForm
                    title={`${peso(advance.amount)} Cash Advance, not paid out of the shop’s cash`}
                    note={`What ${person.displayName} owes stays.`}
                    day={advance.businessDay}
                    path={`/cash-advances/${advance.id}/not-from-shop`}
                    body={{}}
                    onCancel={() => setMoving(null)}
                    onSaved={(left) => (setMoving(null), setCheck(left))}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function CashAdvances() {
  const { data, error } = useBalances();
  const canOpening = useCan('cash_advance.override');
  const [giving, setGiving] = useState<Balance | null>(null);
  const [opening, setOpening] = useState<Balance | null>(null);
  const [repaying, setRepaying] = useState<Balance | null>(null);
  const [writingOff, setWritingOff] = useState<Balance | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const rows = data?.balances ?? [];

  return (
    <Card title="Cash Advances">
      {error && <Alert>{error.message}</Alert>}
      <p className="mb-3 text-sm text-stone-500">
        Therapists and the Receptionist can only advance what they have earned: up to last week&rsquo;s net pay, once that payroll is generated and while it is still a
        draft, and that payroll takes it back in full. Before it is generated, and from its approval until the next week&rsquo;s payroll is generated, there is no Cash
        Advance. While an approved payroll is not fully released, give them money with Hand over part on that payroll instead.
      </p>
      <table className="w-full">
        <thead>
          <tr className="border-b border-stone-200">
            <th className={th}>Name</th>
            <th className={`${th} text-right`}>Owes now</th>
            <th className={`${th} text-right`}>Can take now</th>
            <th className={th} />
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {rows.map((b) => (
            <Fragment key={b.staffId}>
              <tr>
                <td className={td}>
                  <button type="button" className="font-medium hover:underline" onClick={() => setOpen(open === b.staffId ? null : b.staffId)}>
                    {open === b.staffId ? '▾' : '▸'} {b.displayName}
                  </button>
                  {b.kind === 'receptionist' && <span className="ml-2 text-xs text-stone-500">Receptionist</span>}
                  {!b.active && <span className="ml-2 text-xs text-stone-500">Left</span>}
                </td>
                <td className={`${td} text-right tabular-nums`}>{b.balance ? peso(b.balance) : '—'}</td>
                <td className={`${td} text-right tabular-nums`}>
                  {b.unreleased ? (
                    <span className="text-xs text-amber-800">
                      Payroll for the week of {longDate(b.unreleased.weekStart)} not fully released
                      {b.unreleased.left > 0 && <> · {peso(b.unreleased.left)} to go</>}
                    </span>
                  ) : b.cap && !b.cap.open ? (
                    <span className="text-xs text-stone-500">
                      {b.cap.reason === 'not_generated'
                        ? `None until the payroll for the week of ${longDate(b.cap.week.start)} is generated`
                        : `None until the payroll for the week of ${longDate(b.cap.nextWeek!)} is generated, from ${longDate(b.cap.nextFrom!)}`}
                    </span>
                  ) : b.cap ? (
                    peso(b.cap.cap)
                  ) : (
                    'No limit'
                  )}
                </td>
                <td className={`${td} text-right`}>
                  <div className="flex flex-wrap justify-end gap-2">
                    {/* Only a balance from before the Therapist rule is still repaid a fixed amount each week. */}
                    {b.kind === 'receptionist' && canOpening && b.balance > (b.cap?.taken ?? 0) && (
                      <button type="button" className="text-xs text-stone-500 underline" onClick={() => setRepaying(b)}>
                        Repays {peso(b.caRepayment ?? 0)} a week
                      </button>
                    )}
                    {canOpening && (
                      <button type="button" className="text-xs text-stone-500 underline" onClick={() => setOpening(b)}>
                        Opening balance
                      </button>
                    )}
                    {canOpening && b.balance > 0 && (
                      <button type="button" className="text-xs text-stone-500 underline" onClick={() => setWritingOff(b)}>
                        Write off
                      </button>
                    )}
                    {!b.active ? null : b.unreleased ? (
                      <Link to={`/payroll/${b.unreleased.payrollId}`} className="inline-flex h-8 items-center rounded-md border border-amber-300 bg-amber-50 px-3 text-sm font-medium text-amber-900 hover:bg-amber-100">
                        {b.unreleased.left > 0 ? 'Hand over part' : 'Mark paid in full'}
                      </Link>
                    ) : (
                      <Button variant="secondary" className="h-8" disabled={!!b.cap && !b.cap.open} onClick={() => setGiving(b)}>
                        Give CA
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
              {open === b.staffId && (
                <tr className="bg-stone-50">
                  <td colSpan={4}>
                    <History person={b} />
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
      {giving && <GiveDialog person={giving} onClose={() => setGiving(null)} />}
      {opening && <OpeningDialog person={opening} onClose={() => setOpening(null)} />}
      {repaying && <RepaymentDialog person={repaying} onClose={() => setRepaying(null)} />}
      {writingOff && <WriteOffDialog person={writingOff} onClose={() => setWritingOff(null)} />}
    </Card>
  );
}
