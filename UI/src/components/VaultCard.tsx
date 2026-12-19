import { useEffect, useState, type FormEvent } from 'react';
import { useCan } from '../lib/auth';
import { dateTime } from '../lib/format';
import { useRevealVault, useVault } from '../lib/vault';
import { Alert, Button, Card, Field, Input } from './ui';

const SHOWN_SECONDS = 30;

/** The Vault Code on Cash: hidden until one's own login password is typed, then shown for 30 seconds. */
export function VaultCard() {
  const allowed = useCan('vault.view');
  const vault = useVault(allowed);
  const { mutate, reset, data, error, isPending } = useRevealVault();
  const [asking, setAsking] = useState(false);
  const [password, setPassword] = useState('');
  const [left, setLeft] = useState(0);
  const code = data?.code;

  useEffect(() => {
    if (!code) return;
    const until = Date.now() + SHOWN_SECONDS * 1000;
    const tick = setInterval(() => {
      const seconds = Math.ceil((until - Date.now()) / 1000);
      setLeft(seconds);
      if (seconds <= 0) reset();
    }, 250);
    return () => clearInterval(tick);
  }, [code, reset]);

  if (!allowed) return null;

  function submit(e: FormEvent) {
    e.preventDefault();
    setLeft(SHOWN_SECONDS);
    mutate(password, { onSuccess: () => setAsking(false) });
    setPassword('');
  }
  function cancel() {
    reset();
    setPassword('');
    setAsking(false);
  }

  const savedAt = vault.data?.updatedAt;
  return (
    <div className="print:hidden">
      <Card title="Vault">
        {vault.error && <Alert>{vault.error.message}</Alert>}
        {vault.data && !savedAt && <p className="text-sm text-stone-500">No Vault Code saved yet. The owner enters it under Settings → Business.</p>}
        {savedAt && (
          <div className="space-y-3">
            {code ? (
              <div className="flex flex-wrap items-center gap-4">
                <p className="font-mono text-2xl font-semibold">{code}</p>
                <p className="text-sm text-stone-500">Hides in {left} seconds</p>
                <Button variant="secondary" onClick={cancel}>Hide now</Button>
              </div>
            ) : asking ? (
              <form className="flex flex-wrap items-end gap-3" onSubmit={submit}>
                <Field label="Your login password">
                  {/* "new-password" keeps the browser from filling in a saved one. */}
                  <Input type="password" autoComplete="new-password" autoFocus required value={password} onChange={(e) => setPassword(e.target.value)} />
                </Field>
                <Button type="submit" disabled={isPending || !password}>Show</Button>
                <Button type="button" variant="secondary" onClick={cancel}>Cancel</Button>
              </form>
            ) : (
              <Button variant="secondary" onClick={() => setAsking(true)}>Show code</Button>
            )}
            {error && <Alert>{error.message}</Alert>}
            <p className="text-xs text-stone-500">Last changed {dateTime(savedAt)}. Each time it is shown is recorded.</p>
          </div>
        )}
      </Card>
    </div>
  );
}
