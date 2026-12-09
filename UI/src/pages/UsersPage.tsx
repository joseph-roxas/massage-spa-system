import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Role } from '@spa/domain';
import { Alert, Button, Card, Field, Input, Select } from '../components/ui';
import { api } from '../lib/api';
import { ROLE_LABELS, useCurrentUser } from '../lib/auth';

type UserStatus = 'pending' | 'active' | 'rejected' | 'disabled';

type UserRow = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  username: string | null;
  role: Role | null;
  status: UserStatus;
  mustChangePassword: boolean;
  createdAt: string;
};

const STATUS_STYLES: Record<UserStatus, string> = {
  pending: 'bg-amber-100 text-amber-800',
  active: 'bg-emerald-100 text-emerald-800',
  rejected: 'bg-stone-200 text-stone-600',
  disabled: 'bg-red-100 text-red-700',
};

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' });

function useUserAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action, body }: { id: string; action: string; body?: unknown }) =>
      api(`/users/${id}/${action}`, { body: body ?? {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
}

function PendingRequest({ user }: { user: UserRow }) {
  const [role, setRole] = useState<Role>('receptionist');
  const action = useUserAction();
  return (
    <li className="flex items-center gap-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="font-medium">
          {user.firstName} {user.lastName}
        </p>
        <p className="truncate text-sm text-stone-500">
          {user.username ? `${user.username} · ` : ''}
          {user.email} · requested {fmtDate(user.createdAt)}
        </p>
      </div>
      <div className="w-44">
        <Select aria-label="Role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          <option value="receptionist">{ROLE_LABELS.receptionist}</option>
          <option value="reliever">{ROLE_LABELS.reliever} (shared)</option>
          <option value="super_admin">{ROLE_LABELS.super_admin}</option>
        </Select>
      </div>
      <Button disabled={action.isPending} onClick={() => action.mutate({ id: user.id, action: 'approve', body: { role } })}>
        Approve
      </Button>
      <Button
        variant="danger"
        disabled={action.isPending}
        onClick={() => {
          if (confirm(`Reject ${user.firstName} ${user.lastName}'s request?`)) action.mutate({ id: user.id, action: 'reject' });
        }}
      >
        Reject
      </Button>
    </li>
  );
}

function ResetPasswordForm({ user, onDone }: { user: UserRow; onDone: () => void }) {
  const [temporaryPassword, setTemporaryPassword] = useState('');
  const action = useUserAction();

  function submit(e: FormEvent) {
    e.preventDefault();
    action.mutate({ id: user.id, action: 'reset-password', body: { temporaryPassword } }, { onSuccess: onDone });
  }

  return (
    <form onSubmit={submit} className="mt-3 flex items-end gap-3 rounded-md bg-stone-50 p-3">
      <div className="flex-1">
        <Field
          label={`Temporary password for ${user.firstName}`}
          hint="Tell them in person. They must choose their own at next login."
        >
          <Input required minLength={8} value={temporaryPassword} onChange={(e) => setTemporaryPassword(e.target.value)} />
        </Field>
      </div>
      <Button type="submit" disabled={action.isPending}>
        Reset
      </Button>
      <Button type="button" variant="secondary" onClick={onDone}>
        Cancel
      </Button>
      {action.error && <Alert>{action.error.message}</Alert>}
    </form>
  );
}

const ROLE_OPTIONS: [Role, string][] = [
  ['receptionist', ROLE_LABELS.receptionist],
  ['reliever', `${ROLE_LABELS.reliever} (shared)`],
  ['super_admin', ROLE_LABELS.super_admin],
];

function UsernameForm({ user, onDone }: { user: UserRow; onDone: () => void }) {
  const [username, setUsername] = useState(user.username ?? '');
  const action = useUserAction();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        action.mutate({ id: user.id, action: 'username', body: { username } }, { onSuccess: onDone });
      }}
      className="mt-3 flex items-end gap-3 rounded-md bg-stone-50 p-3"
    >
      <div className="flex-1">
        <Field label={`Username for ${user.firstName}`} hint="What they log in with. Letters, numbers, dots or dashes; no spaces. Tell them the new one.">
          <Input required autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} />
        </Field>
      </div>
      <Button type="submit" disabled={action.isPending}>
        Save
      </Button>
      <Button type="button" variant="secondary" onClick={onDone}>
        Cancel
      </Button>
      {action.error && <Alert>{action.error.message}</Alert>}
    </form>
  );
}

function UserLine({ user, isMe }: { user: UserRow; isMe: boolean }) {
  const [resetting, setResetting] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const action = useUserAction();
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-56 flex-1">
          <p className="font-medium">
            {user.firstName} {user.lastName} {isMe && <span className="text-sm text-stone-500">(you)</span>}
          </p>
          <p className="truncate text-sm text-stone-500">
            {user.username ? (
              <>
                <span className="font-medium text-stone-700">{user.username}</span> ·{' '}
              </>
            ) : null}
            {user.email}
          </p>
        </div>
        {!isMe && user.status === 'active' && user.role ? (
          <div className="w-44">
            <Select
              aria-label={`Role of ${user.firstName}`}
              value={user.role}
              disabled={action.isPending}
              onChange={(e) => {
                const role = e.target.value as Role;
                if (confirm(`Make ${user.firstName} ${user.lastName} a ${ROLE_LABELS[role]}? They will be logged out and log in again with the new role.`)) {
                  action.mutate({ id: user.id, action: 'role', body: { role } }, { onSuccess: () => setNotice(`${user.firstName} is now a ${ROLE_LABELS[role]}.`) });
                }
              }}
            >
              {ROLE_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </div>
        ) : (
          <span className="w-44 text-sm text-stone-600">{user.role ? ROLE_LABELS[user.role] : '—'}</span>
        )}
        <span className={`w-24 rounded-full px-2 py-0.5 text-center text-xs font-medium ${STATUS_STYLES[user.status]}`}>
          {user.status}
        </span>
        <div className="ml-auto flex flex-wrap justify-end gap-2">
          {user.status === 'active' && (
            <Button variant="secondary" onClick={() => setRenaming(true)}>
              Change username
            </Button>
          )}
          {!isMe && user.status === 'active' && (
            <>
              <Button variant="secondary" onClick={() => setResetting(true)}>
                Reset password
              </Button>
              <Button
                variant="danger"
                disabled={action.isPending}
                onClick={() => {
                  if (confirm(`Disable ${user.firstName}? They will be logged out immediately.`)) {
                    action.mutate({ id: user.id, action: 'disable' });
                  }
                }}
              >
                Disable
              </Button>
            </>
          )}
          {user.status === 'disabled' && (
            <Button variant="secondary" disabled={action.isPending} onClick={() => action.mutate({ id: user.id, action: 'enable' })}>
              Enable
            </Button>
          )}
        </div>
      </div>
      {notice && (
        <div className="mt-2">
          <Alert tone="success">{notice}</Alert>
        </div>
      )}
      {action.error && (
        <div className="mt-2">
          <Alert>{action.error.message}</Alert>
        </div>
      )}
      {renaming && (
        <UsernameForm
          user={user}
          onDone={() => {
            setRenaming(false);
            setNotice(`${user.firstName}'s username was changed.`);
          }}
        />
      )}
      {resetting && (
        <ResetPasswordForm
          user={user}
          onDone={() => {
            setResetting(false);
            setNotice(`${user.firstName}'s password was reset.`);
          }}
        />
      )}
    </li>
  );
}

export function UsersPage() {
  const { data: me } = useCurrentUser();
  const { data, isPending, error } = useQuery({
    queryKey: ['users'],
    queryFn: () => api<{ users: UserRow[] }>('/users'),
  });
  const pending = data?.users.filter((u) => u.status === 'pending') ?? [];
  const others = data?.users.filter((u) => u.status !== 'pending') ?? [];

  return (
    // Shown as a tab under Settings, which carries the page heading.
    <div className="max-w-5xl space-y-6">
      {error && <Alert>{error.message}</Alert>}
      <Card title={`Pending requests${pending.length ? ` (${pending.length})` : ''}`}>
        {isPending ? (
          <p className="text-sm text-stone-500">Loading…</p>
        ) : pending.length === 0 ? (
          <p className="text-sm text-stone-500">No one is waiting for approval.</p>
        ) : (
          <ul className="divide-y divide-stone-100">
            {pending.map((u) => (
              <PendingRequest key={u.id} user={u} />
            ))}
          </ul>
        )}
      </Card>
      <Card title="All users">
        <ul className="divide-y divide-stone-100">
          {others.map((u) => (
            <UserLine key={u.id} user={u} isMe={u.id === me?.id} />
          ))}
        </ul>
      </Card>
    </div>
  );
}
