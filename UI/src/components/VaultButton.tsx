import { useEffect, useState, type FormEvent } from 'react';
import { useCan } from '../lib/auth';
import { dateTime } from '../lib/format';
import { useRevealVault, useVault } from '../lib/vault';
import { Modal } from './Modal';
import { Alert, Button, Field, Input } from './ui';

const SHOWN_SECONDS = 30;

/** Opens the Vault Code from Cash. Not every shop has a vault, so there is no button until a code is saved. */
export function VaultButton() {
  const allowed = useCan('vault.view');
  const vault = useVault(allowed);
  const [open, setOpen] = useState(false);
  const savedAt = vault.data?.updatedAt;
  if (!allowed || !savedAt) return null;
  return (
    <>
      <Button variant="secondary" className="gap-2" onClick={() => setOpen(true)}>
        Vault Code
        <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <path d="M1.5 10S4.5 4 10 4s8.5 6 8.5 6-3 6-8.5 6-8.5-6-8.5-6Z" />
          <circle cx="10" cy="10" r="2.5" />
        </svg>
      </Button>
      {open && <VaultDialog savedAt={savedAt} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Asks for one's own login password, then shows the code for 30 seconds. Closing it forgets the code. */
function VaultDialog({ savedAt, onClose }: { savedAt: string; onClose: () => void }) {
  const { mutate, data, error, isPending } = useRevealVault();
  const [password, setPassword] = useState('');
  const [left, setLeft] = useState(SHOWN_SECONDS);
  const [until, setUntil] = useState<number | null>(null);
  const code = data?.code;

  useEffect(() => {
    if (until === null) return;
    const tick = setInterval(() => setLeft(Math.max(0, Math.ceil((until - Date.now()) / 1000))), 250);
    return () => clearInterval(tick);
  }, [until]);
  useEffect(() => {
    if (left === 0) onClose();
  }, [left, onClose]);

  function submit(e: FormEvent) {
    e.preventDefault();
    mutate(password, { onSuccess: () => setUntil(Date.now() + SHOWN_SECONDS * 1000) });
    setPassword('');
  }

  return (
    <Modal title="Vault Code" onClose={onClose}>
      <div className="space-y-4">
        {code ? (
          <>
            <p className="font-mono text-3xl font-semibold">{code}</p>
            <p className="text-sm text-stone-500">Hides in {left} seconds</p>
            <Button variant="secondary" onClick={onClose}>Hide now</Button>
          </>
        ) : (
          <form className="space-y-4" onSubmit={submit}>
            {error && <Alert>{error.message}</Alert>}
            <Field label="Your login password">
              {/* "new-password" keeps the browser from filling in a saved one. */}
              <Input type="password" autoComplete="new-password" autoFocus required value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
            <Button type="submit" disabled={isPending || !password}>Show code</Button>
          </form>
        )}
        <p className="text-xs text-stone-500">Last changed {dateTime(savedAt)}. Each time it is shown is recorded.</p>
      </div>
    </Modal>
  );
}
