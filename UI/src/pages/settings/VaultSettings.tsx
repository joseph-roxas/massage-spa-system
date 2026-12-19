import { useState, type FormEvent } from 'react';
import { Alert, Button, Card, Field, Input } from '../../components/ui';
import { dateTime } from '../../lib/format';
import { useSaveVault, useVault, useVaultLog, type VaultLogLine } from '../../lib/vault';

const WHAT: Record<VaultLogLine['what'], string> = { viewed: 'saw the code', changed: 'changed the code', wrong_password: 'typed a wrong password' };

/** Where the Super Admin enters the Vault Code, and sees who has looked at it. It is shown on Cash only. */
export function VaultSettings() {
  const vault = useVault();
  const log = useVaultLog();
  const save = useSaveVault();
  const [code, setCode] = useState('');
  const savedAt = vault.data?.updatedAt;

  function submit(e: FormEvent) {
    e.preventDefault();
    save.mutate(code.trim(), { onSuccess: () => setCode('') });
  }

  // Optional: a shop without a vault never sets the key, and needs no form here.
  if (vault.data && !vault.data.ready && !savedAt) {
    return (
      <Card title="Vault Code">
        <p className="max-w-lg text-sm text-stone-600">Optional, for a shop with a vault. To keep its code here, first set the VAULT_KEY secret on Cloudflare.</p>
      </Card>
    );
  }

  return (
    <Card title="Vault Code">
      <form className="max-w-lg space-y-4" onSubmit={submit}>
        <p className="text-sm text-stone-600">
          Optional: the code that opens the shop’s vault, if it has one. You and the Receptionist can see it on Cash after typing your own login password. Saving here doesn’t change the vault itself, so change both together.
        </p>
        {(vault.error ?? log.error ?? save.error) && <Alert>{(vault.error ?? log.error ?? save.error)!.message}</Alert>}
        {save.isSuccess && <Alert tone="success">Saved.</Alert>}
        <Field label={savedAt ? 'New code' : 'Code'} hint={savedAt ? `Last changed ${dateTime(savedAt)}. Saving replaces it` : 'Keep a copy outside the system too, in case the internet is down'}>
          <Input required maxLength={100} autoComplete="off" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} />
        </Field>
        <Button type="submit" disabled={save.isPending || !code.trim()}>Save code</Button>
      </form>
      {!!log.data?.log.length && (
        <div className="mt-6">
          <h3 className="mb-1 text-sm font-semibold">Last 10 entries</h3>
          <ul className="divide-y divide-stone-100 text-sm">
            {log.data.log.map((l) => (
              <li key={l.id} className={`py-1.5 ${l.what === 'wrong_password' ? 'text-red-700' : 'text-stone-700'}`}>
                {dateTime(l.at)} · {l.who} {WHAT[l.what]}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
