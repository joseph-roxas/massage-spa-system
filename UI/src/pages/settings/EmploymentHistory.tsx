import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert, Badge, Button, Field, FormPanel, Input, Select, td, th } from '../../components/ui';
import { useSave, useStaff, type EmploymentTerm, type StaffMember } from '../../lib/catalogue';
import { api } from '../../lib/api';
import { longDate, parsePesos, peso, todayManila } from '../../lib/format';

// Employment History (ADR 0011): one Staff record per person; a role change adds to the history.

type Kind = StaffMember['kind'];
const KIND_LABEL: Record<Kind, string> = { therapist: 'Therapist', receptionist: 'Receptionist', reliever: 'Outside Reliever' };

const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
/** Monday to Sunday for Therapists, Sunday to Saturday for everyone else (ADR 0007). */
const payWeekStart = (date: string, kind: Kind) => addDays(date, -(kind === 'therapist' ? (weekday(date) + 6) % 7 : weekday(date)));

function termPay(t: EmploymentTerm) {
  if (t.kind === 'therapist') return `${t.therapistClass === 'lmt' ? 'LMT' : 'Regular'} · Commission${t.isOnCall ? ' · on-call' : ''}`;
  if (t.kind === 'receptionist') return t.dailyRate != null ? `${peso(t.dailyRate)}/day` : 'No daily rate';
  return t.reliefPay === 'weekly' ? 'Minimum wage · weekly' : 'Minimum wage · on return';
}

/** Where the Pay Weeks fall around a change, in plain words. */
function changeSummary(from: Kind, to: Kind, day: string) {
  const lastStart = payWeekStart(addDays(day, -1), from);
  const firstStart = payWeekStart(day, to);
  const lastEnd = addDays(lastStart, 6);
  const firstEnd = addDays(firstStart, 6);
  return `Last ${KIND_LABEL[from]} Pay Week: ${longDate(lastStart)} – ${longDate(lastEnd)}${lastEnd >= day ? `, paying up to ${longDate(addDays(day, -1))}` : ''}. First ${KIND_LABEL[to]} Pay Week: ${longDate(firstStart)} – ${longDate(firstEnd)}${firstStart < day ? `, paying from ${longDate(day)}` : ''}.`;
}

type History = { terms: EmploymentTerm[]; hireDate: string | null; deferredDeductions: number; caBalance: number };

export function EmploymentHistory({ member, onDone }: { member: StaffMember; onDone: () => void }) {
  const history = useQuery({ queryKey: ['settings', 'staff', member.id, 'history'], queryFn: () => api<History>(`/settings/staff/${member.id}/history`) });
  const [changing, setChanging] = useState(false);
  const undo = useSave(() => ({ path: `/settings/staff/${member.id}/role`, method: 'DELETE' }), 'settings');
  const terms = history.data?.terms ?? [];
  return (
    <div className="space-y-3 rounded-lg border border-stone-200 bg-stone-50 p-4">
      <h3 className="text-sm font-semibold">Employment history</h3>
      {history.error && <Alert>{history.error.message}</Alert>}
      {undo.error && <Alert>{undo.error.message}</Alert>}
      {member.hireDate && <p className="text-sm text-stone-600">In service since {longDate(member.hireDate)}, whatever the role.</p>}
      {terms.length === 0 ? (
        <p className="text-sm text-stone-500">{KIND_LABEL[member.kind]} from the start. A role change will be listed here.</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-stone-200">
              <th className={th}>Role</th>
              <th className={th}>From</th>
              <th className={th}>To</th>
              <th className={th}>Pay</th>
              <th className={th}>Contributions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {terms.map((t) => (
              <tr key={t.id}>
                <td className={td}>
                  {KIND_LABEL[t.kind]}
                  {t.note && <span className="block text-xs text-stone-500">{t.note}</span>}
                </td>
                <td className={td}>{longDate(t.startsOn)}</td>
                <td className={td}>{t.endsOn ? longDate(t.endsOn) : <Badge tone="teal">Current</Badge>}</td>
                <td className={`${td} tabular-nums`}>{termPay(t)}</td>
                <td className={`${td} text-xs tabular-nums text-stone-600`}>{t.notEnrolled ? 'Not Enrolled' : t.contributionBase != null ? `Basis ${peso(t.contributionBase)}/month` : 'Fixed weekly amounts'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {!!history.data?.deferredDeductions && member.kind !== 'therapist' && (
        <Alert tone="info">
          Still owes {peso(history.data.deferredDeductions)} in Deferred Deductions from Therapist time. It is not taken from this role’s pay, and shows on their Payslips until it is settled.
        </Alert>
      )}
      {changing ? (
        <ChangeRole member={member} onDone={() => setChanging(false)} />
      ) : (
        <div className="flex flex-wrap gap-2">
          {member.active && <Button onClick={() => setChanging(true)}>Change role…</Button>}
          {terms.length > 1 && (
            <Button variant="secondary" disabled={undo.isPending} onClick={() => confirm(`Undo the change to ${KIND_LABEL[terms[0]!.kind]}? The role before it carries on.`) && undo.mutate(undefined)}>
              Undo last change
            </Button>
          )}
          <Button variant="secondary" onClick={onDone}>Done</Button>
        </div>
      )}
    </div>
  );
}

function ChangeRole({ member, onDone }: { member: StaffMember; onDone: () => void }) {
  const kinds = (['therapist', 'receptionist', 'reliever'] as const).filter((k) => k !== member.kind);
  const [d, setD] = useState({ kind: kinds[0]!, from: todayManila(), therapistClass: 'regular' as 'regular' | 'lmt', dailyRate: '', reliefPay: 'on_return' as 'on_return' | 'weekly', note: '' });
  const save = useSave((body: Record<string, unknown>) => ({ path: `/settings/staff/${member.id}/role`, body }), 'settings');
  return (
    <FormPanel
      onSubmit={(e) => {
        e.preventDefault();
        const body: Record<string, unknown> = { kind: d.kind, from: d.from, note: d.note || undefined };
        if (d.kind === 'therapist') body.therapistClass = d.therapistClass;
        if (d.kind === 'receptionist') body.dailyRate = parsePesos(d.dailyRate);
        if (d.kind === 'reliever') body.reliefPay = d.reliefPay;
        save.mutate(body, { onSuccess: onDone });
      }}
    >
      {save.error && <Alert>{save.error.message}</Alert>}
      <p className="text-sm text-stone-600">
        {member.displayName} stays one Staff record. The {KIND_LABEL[member.kind]} role ends the day before, and Payrolls already approved never change.
      </p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Field label="New role">
          <Select value={d.kind} onChange={(e) => setD({ ...d, kind: e.target.value as Kind })}>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="From" hint="Today or earlier">
          <Input type="date" required max={todayManila()} value={d.from} onChange={(e) => setD({ ...d, from: e.target.value })} />
        </Field>
        {d.kind === 'therapist' && (
          <Field label="Class">
            <Select value={d.therapistClass} onChange={(e) => setD({ ...d, therapistClass: e.target.value as 'regular' | 'lmt' })}>
              <option value="regular">Regular Therapist</option>
              <option value="lmt">Licensed Massage Therapist</option>
            </Select>
          </Field>
        )}
        {d.kind === 'receptionist' && (
          <Field label="Daily rate (₱)">
            <Input inputMode="decimal" required value={d.dailyRate} onChange={(e) => setD({ ...d, dailyRate: e.target.value })} />
          </Field>
        )}
        {d.kind === 'reliever' && (
          <Field label="Paid">
            <Select value={d.reliefPay} onChange={(e) => setD({ ...d, reliefPay: e.target.value as 'on_return' | 'weekly' })}>
              <option value="on_return">In cash on return</option>
              <option value="weekly">By weekly payroll</option>
            </Select>
          </Field>
        )}
        <Field label="Note" hint="Optional, shown in the history">
          <Input value={d.note} maxLength={200} onChange={(e) => setD({ ...d, note: e.target.value })} />
        </Field>
      </div>
      {d.from && <p className="text-sm text-stone-600">{changeSummary(member.kind, d.kind, d.from)}</p>}
      <p className="text-xs text-stone-500">Contributions carry over; edit the record afterwards to change them.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={save.isPending}>Change role</Button>
        <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
    </FormPanel>
  );
}

type MergePreview = { problems: string[]; moves: { table: string; column: string; rows: number }[]; terms: { kind: Kind; startsOn: string; endsOn: string | null }[] };

/**
 * Join a second record of the same person, made for a new role before Employment History, into this one
 * (the older role). Everything of the other record moves here and it is deleted; no amount changes.
 */
export function MergeRecords({ member, onDone }: { member: StaffMember; onDone: () => void }) {
  const staff = useStaff();
  // The same surname first: most likely the same person.
  const others = (staff.data?.staff ?? [])
    .filter((s) => s.id !== member.id)
    .sort((a, b) => Number(b.lastName === member.lastName) - Number(a.lastName === member.lastName) || a.displayName.localeCompare(b.displayName));
  const [otherId, setOtherId] = useState('');
  const [from, setFrom] = useState('');
  const preview = useQuery({
    // Not under 'settings': saving refreshes those, and after a merge the other record is gone.
    queryKey: ['staff-merge-preview', member.id, otherId, from],
    queryFn: () => api<MergePreview>(`/settings/staff/${member.id}/merge?otherId=${encodeURIComponent(otherId)}&from=${from}`),
    enabled: !!otherId && /^\d{4}-\d{2}-\d{2}$/.test(from),
  });
  const merge = useSave(() => ({ path: `/settings/staff/${member.id}/merge`, body: { otherId, from } }), 'settings');
  const other = others.find((o) => o.id === otherId);
  return (
    <FormPanel
      onSubmit={(e) => {
        e.preventDefault();
        if (other && confirm(`Merge ${other.displayName}’s record into this one? ${other.displayName}’s record is removed; this cannot be undone.`)) merge.mutate(undefined, { onSuccess: onDone });
      }}
    >
      {merge.error && <Alert>{merge.error.message}</Alert>}
      <p className="text-sm text-stone-600">
        For one person with two records, one per role. This record ({KIND_LABEL[member.kind]}) is kept; the other record’s time records, payrolls, cash advances, bonuses, login
        and PIN move here, and its role starts on the date below. No amount changes.
      </p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Field label="The other record">
          <Select value={otherId} onChange={(e) => setOtherId(e.target.value)}>
            <option value="">Pick…</option>
            {others.map((o) => (
              <option key={o.id} value={o.id}>
                {o.displayName} · {KIND_LABEL[o.kind]}
                {o.active ? '' : ' (inactive)'}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Its role started on">
          <Input type="date" required value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
      </div>
      {preview.error && <Alert>{preview.error.message}</Alert>}
      {preview.data && (
        <div className="space-y-2 text-sm">
          {preview.data.problems.length > 0 ? (
            <Alert>{preview.data.problems.join(' ')}</Alert>
          ) : (
            <>
              <p>
                History after merging:{' '}
                {preview.data.terms.map((t) => `${KIND_LABEL[t.kind]} ${t.endsOn ? `to ${longDate(t.endsOn)}` : `from ${longDate(t.startsOn)}`}`).join(', then ')}.
              </p>
              <p className="text-stone-600">Moves {preview.data.moves.map((m) => `${m.rows} ${m.table.replaceAll('_', ' ')}`).join(', ') || 'nothing but the record itself'}.</p>
            </>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={merge.isPending || !preview.data || preview.data.problems.length > 0}>
          Merge records
        </Button>
        <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
    </FormPanel>
  );
}
