import { useState } from 'react';
import { Alert, Button, Field, FormPanel, Input, Select } from '../../components/ui';
import { useSave, type StaffMember } from '../../lib/catalogue';
import { todayManila } from '../../lib/format';

type Reason = NonNullable<StaffMember['leaveReason']>;

/** Deactivate someone who has left, correct those details later, or bring them back. */
export function LeavingForm({ member, reactivating, onChangeRole, onDone }: { member: StaffMember; reactivating: boolean; onChangeRole: () => void; onDone: () => void }) {
  const [d, setD] = useState({ reason: (member.leaveReason ?? '') as Reason | '', lastDay: member.resignedOn ?? '', note: member.leaveNote ?? '' });
  const leave = useSave((body: typeof d) => ({ path: `/settings/staff/${member.id}/leave`, body }), 'settings');
  const back = useSave(() => ({ path: `/settings/staff/${member.id}/reactivate` }), 'settings');

  if (reactivating) {
    return (
      <FormPanel
        onSubmit={(e) => {
          e.preventDefault();
          back.mutate(undefined, { onSuccess: onDone });
        }}
      >
        {back.error && <Alert>{back.error.message}</Alert>}
        <p className="text-sm text-stone-700">
          {member.displayName} goes back to the active list, and the reason, last day and comments recorded when they left are cleared.
          {member.userId && ' Their login stays disabled until you enable it under Users.'}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={back.isPending}>Reactivate</Button>
          <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
        </div>
      </FormPanel>
    );
  }

  return (
    <FormPanel
      onSubmit={(e) => {
        e.preventDefault();
        leave.mutate(d, { onSuccess: onDone });
      }}
    >
      {leave.error && <Alert>{leave.error.message}</Alert>}
      {member.active && (
        <p className="text-sm text-stone-700">
          For someone who no longer works here.
          {member.userId && ' Their login is disabled too.'} Moved to another position?{' '}
          <button type="button" className="font-medium text-teal-800 underline" onClick={onChangeRole}>
            Change their role instead
          </button>
          .
          {member.kind === 'receptionist' && ' Leave filed for after their last day is cancelled, and any unused Service Incentive Leave they have earned shows under Leave, pro-rated.'}
        </p>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Field label="Reason">
          <Select required value={d.reason} onChange={(e) => setD({ ...d, reason: e.target.value as Reason | '' })}>
            <option value="">Choose…</option>
            <option value="resigned">Resigned</option>
            <option value="terminated">Terminated</option>
            <option value="other">Other (e.g. retired)</option>
          </Select>
        </Field>
        <Field label="Last day worked">
          <Input type="date" required max={todayManila()} value={d.lastDay} onChange={(e) => setD({ ...d, lastDay: e.target.value })} />
        </Field>
        <div className="col-span-2">
          <Field label="Comments (optional)" hint="Only you see these; they are never printed">
            <Input maxLength={500} value={d.note} onChange={(e) => setD({ ...d, note: e.target.value })} />
          </Field>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant={member.active ? 'alarm' : 'primary'} disabled={leave.isPending}>{member.active ? 'Deactivate' : 'Save'}</Button>
        <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
    </FormPanel>
  );
}
