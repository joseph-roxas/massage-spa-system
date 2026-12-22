import { useState, type FormEvent } from 'react';
import { Modal } from '../../components/Modal';
import { Alert, Badge, Button, Field, Input } from '../../components/ui';
import { useCashSummary } from '../../lib/cash';
import { longDate, parsePesos, peso, pesosText } from '../../lib/format';
import { payWeekEnd, usePayrollAction, type MyPay } from '../../lib/payroll';

type Slip = Pick<MyPay['payslips'][number], 'id' | 'weekStart' | 'status' | 'net' | 'paid'>;

/** What is still to be handed over of an approved Payslip; nothing once it is released. */
export const payLeft = (p: Pick<Slip, 'status' | 'net' | 'paid'>) => (p.status === 'approved' ? Math.max(0, p.net - p.paid) : 0);

/** How far a Payslip's pay is, as its owner reads it. */
export function PayTag({ slip }: { slip: Pick<Slip, 'status' | 'net' | 'paid'> }) {
  if (slip.status === 'released') return <Badge tone="teal">Released</Badge>;
  return slip.paid > 0 ? <Badge tone="amber">Partly released · {peso(payLeft(slip))} left</Badge> : <Badge tone="amber">Not yet released</Badge>;
}

/** The Receptionist takes their own approved pay from the shop's Sales Cash, all of it or part. */
export function TakePayDialog({ slip, onClose }: { slip: Slip; onClose: () => void }) {
  const cash = useCashSummary();
  if (!cash.data) return null;
  return <TakePayForm slip={slip} inShop={Math.max(0, cash.data.salesCash)} therapistsNeed={cash.data.payProgress?.needed ?? 0} onClose={onClose} />;
}

function TakePayForm({ slip, inShop, therapistsNeed, onClose }: { slip: Slip; inShop: number; therapistsNeed: number; onClose: () => void }) {
  const take = usePayrollAction();
  const left = payLeft(slip);
  const [text, setText] = useState(pesosText(Math.min(left, inShop)));
  const [password, setPassword] = useState('');
  const amount = parsePesos(text);
  const problem = amount === null ? undefined : amount > left ? `Only ${peso(left)} of your pay is left` : amount > inShop ? `Only ${peso(inShop)} is in the shop` : undefined;
  const cashAfter = inShop - (amount ?? 0);

  function submit(e: FormEvent) {
    e.preventDefault();
    take.mutate({ path: `/me/payslips/${slip.id}/take`, body: { amount, password } }, { onSuccess: onClose });
    setPassword('');
  }

  return (
    <Modal title="Take your pay" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {take.error && <Alert>{take.error.message}</Alert>}
        <p className="text-sm text-stone-600">
          Week of {longDate(slip.weekStart)} – {longDate(payWeekEnd(slip.weekStart))}: <span className="font-semibold">{peso(left)}</span> to take. Sales cash in the shop: <span className="font-semibold">{peso(inShop)}</span>.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Amount you are taking (₱)" hint={problem ?? (amount !== null && amount < left ? `${peso(left - amount)} left for later` : undefined)} invalid={!!problem}>
            <Input required inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
          <Field label="Your login password">
            {/* "new-password" keeps the browser from filling in a saved one. */}
            <Input type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
        </div>
        {!problem && !!amount && therapistsNeed > cashAfter && (
          <Alert tone="info">
            The therapists’ payroll still needs {peso(therapistsNeed)}, and {peso(cashAfter)} would be left in the shop. You can still take your pay.
          </Alert>
        )}
        <p className="text-xs text-stone-500">It comes off sales cash and shows in the Cash history. A mistake can be removed from your payslip until the day is closed.</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!amount || !!problem || !password || take.isPending}>Take {amount ? peso(amount) : 'pay'}</Button>
        </div>
      </form>
    </Modal>
  );
}
