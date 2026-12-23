import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Alert, Badge, Button, Card, Checkbox, Field, FormPanel, Input, SearchInput, td, th } from '../components/ui';
import { useCan } from '../lib/auth';
import { longDate } from '../lib/format';
import { ApiError } from '../lib/api';
import { useGuestPage, type GuestListed } from '../lib/guests';
import { useAgencies, usePhonebookAction, useStaffContacts, useVendorContacts, type Agency, type VendorContact } from '../lib/phonebook';

type Tab = 'staff' | 'guests' | 'vendors' | 'government';
const TABS: [Tab, string][] = [
  ['staff', 'Staff'],
  ['guests', 'Guests'],
  ['vendors', 'Vendors & services'],
  ['government', 'Government'],
];

/** Each number on its own line, and a tap calls it on a phone. */
function Phones({ value }: { value: string | null }) {
  if (!value) return <span className="text-stone-400">—</span>;
  return (
    <ul className="space-y-0.5">
      {value
        .split(/[,;/\n]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => (
          <li key={s} className="whitespace-nowrap tabular-nums">
            {/\d{3}/.test(s) ? (
              <a href={`tel:${s.replace(/[^\d+]/g, '')}`} className="font-medium text-teal-800 hover:underline">
                {s}
              </a>
            ) : (
              s
            )}
          </li>
        ))}
    </ul>
  );
}

const textLink = 'text-sm text-teal-800 underline disabled:opacity-50';
const matches = (q: string, ...fields: (string | null)[]) => {
  const text = fields.join(' ').toLowerCase();
  const digits = text.replace(/\D/g, '');
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => text.includes(w) || (/^[\d-]{3,}$/.test(w) && digits.includes(w.replace(/\D/g, ''))));
};

type FieldDef = { key: string; label: string; hint?: string; required?: boolean; wide?: boolean; max: number; placeholder?: string };

/** One entry's form: plain text boxes, and one tick box if the list has one. */
function EntryForm({ fields, initial, tick, submit, pending, error, onDone }: { fields: FieldDef[]; initial: Record<string, string | null>; tick?: { key: string; label: string; on: boolean }; submit: (body: Record<string, unknown>) => void; pending: boolean; error: Error | null; onDone: () => void }) {
  const [d, setD] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.key, initial[f.key] ?? ''])));
  const [ticked, setTicked] = useState(tick?.on ?? false);
  return (
    <FormPanel
      onSubmit={(e) => {
        e.preventDefault();
        submit(tick ? { ...d, [tick.key]: ticked } : d);
      }}
    >
      {error && <Alert>{error.message}</Alert>}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {fields.map((f) => (
          <div key={f.key} className={f.wide ? 'col-span-2' : ''}>
            <Field label={f.label} hint={f.hint}>
              <Input required={f.required} minLength={f.required ? 2 : undefined} maxLength={f.max} placeholder={f.placeholder} value={d[f.key]} onChange={(e) => setD({ ...d, [f.key]: e.target.value })} />
            </Field>
          </div>
        ))}
      </div>
      {tick && <Checkbox label={tick.label} checked={ticked} onChange={(e) => setTicked(e.target.checked)} />}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>Save</Button>
        <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
    </FormPanel>
  );
}

const NUMBERS_HINT = 'More than one? Put a comma between them';
const GUEST_FIELDS: FieldDef[] = [
  { key: 'name', label: 'Name', required: true, max: 80 },
  { key: 'phone', label: 'Contact number', max: 30 },
  { key: 'address', label: 'Address', wide: true, max: 300 },
];
const VENDOR_FIELDS: FieldDef[] = [
  { key: 'name', label: 'Company name', required: true, max: 120 },
  { key: 'contactPerson', label: 'Contact person', max: 120 },
  { key: 'contact', label: 'Contact numbers', hint: NUMBERS_HINT, wide: true, max: 200 },
  { key: 'address', label: 'Address', wide: true, max: 300 },
  { key: 'availability', label: 'Availability', placeholder: 'E.g. Mon–Sat, 8am–5pm', wide: true, max: 120 },
  { key: 'notes', label: 'Notes', wide: true, max: 500 },
];
const AGENCY_FIELDS: FieldDef[] = [
  { key: 'name', label: 'Agency', required: true, wide: true, max: 120 },
  { key: 'purpose', label: 'Call them for', wide: true, max: 200 },
  { key: 'phones', label: 'Contact numbers', hint: `${NUMBERS_HINT}. Changed numbers need checking again`, wide: true, max: 200 },
  { key: 'contactPerson', label: 'Contact person', max: 120 },
  { key: 'availability', label: 'Availability', placeholder: 'E.g. Mon–Fri, 8am–5pm', max: 120 },
  { key: 'address', label: 'Address', wide: true, max: 300 },
  { key: 'notes', label: 'Notes', wide: true, max: 500 },
];

function Table({ heads, children }: { heads: string[]; children: ReactNode }) {
  return (
    <table className="w-full">
      <thead>
        <tr className="border-b border-stone-200">
          {heads.map((h, i) => (
            <th key={h || i} className={th}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-stone-100">{children}</tbody>
    </table>
  );
}

const Empty = ({ q, what }: { q: string; what: string }) => <p className="text-sm text-stone-500">{q ? `No match for “${q}”.` : `No ${what} yet.`}</p>;

function GuestsTab({ q }: { q: string }) {
  const [at, setAt] = useState({ q, page: 1 });
  const page = at.q === q ? at.page : 1;
  const { data, error } = useGuestPage({ q, page, sort: 'name_asc', type: '', regulars: false });
  const act = usePhonebookAction();
  const isOwner = useCan('settings.manage');
  const [editing, setEditing] = useState<string | null>(null);
  const rows = data?.guests ?? [];
  const close = () => (act.reset(), setEditing(null));
  const add = (body: Record<string, unknown>) =>
    act.mutate(
      { path: '/guests', body },
      {
        onSuccess: close,
        onError: (err) => err instanceof ApiError && err.code === 'same_guest' && confirm(`${err.message}\n\nSave a new record for a different guest?`) && add({ ...body, differentGuest: true }),
      },
    );
  const form = (g?: GuestListed) => (
    <EntryForm
      fields={GUEST_FIELDS}
      initial={{ name: g?.name ?? null, phone: g?.phone ?? null, address: g?.address ?? null }}
      pending={act.isPending}
      error={act.error}
      onDone={close}
      submit={(body) => (g ? act.mutate({ path: `/guests/${g.id}`, method: 'PATCH', body }, { onSuccess: close }) : add(body))}
    />
  );
  return (
    <Card title="Guests" actions={editing !== 'new' && <Button onClick={() => (act.reset(), setEditing('new'))}>Add guest</Button>}>
      {error && <Alert>{error.message}</Alert>}
      {act.error && !editing && <Alert>{act.error.message}</Alert>}
      {editing === 'new' && <div className="mb-4">{form()}</div>}
      <p className="mb-3 text-sm text-stone-500">The same Guest Records as the Guests page: a change here shows there too.</p>
      {data && rows.length === 0 ? (
        <Empty q={q} what="guests" />
      ) : (
        <Table heads={['Name', 'Contact number', 'Address', '']}>
          {rows.map((g) =>
            editing === g.id ? (
              <tr key={g.id}>
                <td colSpan={4} className="py-2">
                  {form(g)}
                </td>
              </tr>
            ) : (
              <tr key={g.id}>
                <td className={td}>
                  <Link to={`/guests/${g.id}`} className="font-medium hover:underline">
                    {g.name}
                  </Link>
                </td>
                <td className={td}>
                  <Phones value={g.phone} />
                </td>
                <td className={td}>{g.address ?? <span className="text-stone-400">—</span>}</td>
                <td className={`${td} whitespace-nowrap text-right`}>
                  <button type="button" className={textLink} onClick={() => (act.reset(), setEditing(g.id))}>
                    Edit
                  </button>
                  {isOwner && (
                    <button type="button" className={`${textLink} ml-3 text-red-700`} disabled={act.isPending} onClick={() => confirm(`Delete ${g.name} from the Guest Records?`) && act.mutate({ path: `/guests/${g.id}`, method: 'DELETE' })}>
                      Delete
                    </button>
                  )}
                </td>
              </tr>
            ),
          )}
        </Table>
      )}
      {data && data.pages > 1 && (
        <div className="mt-3 flex items-center justify-end gap-2 text-sm text-stone-600">
          <Button variant="secondary" className="h-8" disabled={data.page <= 1} onClick={() => setAt({ q, page: data.page - 1 })}>
            ‹ Previous
          </Button>
          <span>
            Page {data.page} of {data.pages}
          </span>
          <Button variant="secondary" className="h-8" disabled={data.page >= data.pages} onClick={() => setAt({ q, page: data.page + 1 })}>
            Next ›
          </Button>
        </div>
      )}
    </Card>
  );
}

function VendorsTab({ q }: { q: string }) {
  const { data, error } = useVendorContacts();
  const act = usePhonebookAction();
  const isOwner = useCan('settings.manage');
  const [editing, setEditing] = useState<string | null>(null);
  const rows = (data?.vendors ?? []).filter((v) => matches(q, v.name, v.contactPerson, v.contact, v.address, v.notes));
  const close = () => (act.reset(), setEditing(null));
  const form = (v?: VendorContact) => (
    <EntryForm
      fields={VENDOR_FIELDS}
      initial={v ? { name: v.name, contactPerson: v.contactPerson, contact: v.contact, address: v.address, availability: v.availability, notes: v.notes } : {}}
      tick={{ key: 'sellsItems', label: 'Items are bought from them (offered when recording purchases)', on: v?.sellsItems ?? false }}
      pending={act.isPending}
      error={act.error}
      onDone={close}
      submit={(body) => act.mutate(v ? { path: `/phonebook/vendors/${v.id}`, method: 'PATCH', body } : { path: '/phonebook/vendors', body }, { onSuccess: close })}
    />
  );
  return (
    <Card title="Vendors & services" actions={editing !== 'new' && <Button onClick={() => (act.reset(), setEditing('new'))}>Add vendor or service</Button>}>
      {error && <Alert>{error.message}</Alert>}
      {act.error && !editing && <Alert>{act.error.message}</Alert>}
      {editing === 'new' && <div className="mb-4">{form()}</div>}
      <p className="mb-3 text-sm text-stone-500">Suppliers, repairs, laundry, the franchisor: anyone outside the shop we buy from or call.</p>
      {data && rows.length === 0 ? (
        <Empty q={q} what="vendors" />
      ) : (
        <Table heads={['Company', 'Contact numbers', 'Address', 'Availability', 'Notes', '']}>
          {rows.map((v) =>
            editing === v.id ? (
              <tr key={v.id}>
                <td colSpan={6} className="py-2">
                  {form(v)}
                </td>
              </tr>
            ) : (
              <tr key={v.id} className={v.active ? '' : 'opacity-50'}>
                <td className={td}>
                  <p className="font-medium">{v.name}</p>
                  {v.contactPerson && <p className="text-xs text-stone-500">{v.contactPerson}</p>}
                  {v.sellsItems && <Badge tone="teal">Items bought here</Badge>} {!v.active && <Badge>Hidden</Badge>}
                </td>
                <td className={td}>
                  <Phones value={v.contact} />
                </td>
                <td className={td}>{v.address ?? '—'}</td>
                <td className={td}>{v.availability ?? '—'}</td>
                <td className={td}>{v.notes ?? '—'}</td>
                <td className={`${td} whitespace-nowrap text-right`}>
                  <button type="button" className={textLink} onClick={() => (act.reset(), setEditing(v.id))}>
                    Edit
                  </button>
                  {isOwner && (
                    <>
                      <button type="button" className={`${textLink} ml-3`} disabled={act.isPending} onClick={() => act.mutate({ path: `/phonebook/vendors/${v.id}/hidden`, body: { hidden: v.active } })}>
                        {v.active ? 'Hide' : 'Show again'}
                      </button>
                      <button type="button" className={`${textLink} ml-3 text-red-700`} disabled={act.isPending} onClick={() => confirm(`Delete ${v.name}?`) && act.mutate({ path: `/phonebook/vendors/${v.id}`, method: 'DELETE' })}>
                        Delete
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ),
          )}
        </Table>
      )}
    </Card>
  );
}

/** 911 is never called just to check it. */
const isNational = (a: Agency) => a.phones?.trim() === '911';

function GovernmentTab({ q }: { q: string }) {
  const { data, error } = useAgencies();
  const act = usePhonebookAction();
  const isOwner = useCan('settings.manage');
  const [editing, setEditing] = useState<string | null>(null);
  const all = data?.agencies ?? [];
  const rows = all.filter((a) => matches(q, a.name, a.purpose, a.contactPerson, a.phones, a.address, a.notes));
  const unchecked = all.filter((a) => !a.checkedOn && !isNational(a)).length;
  const close = () => (act.reset(), setEditing(null));
  const form = (a?: Agency) => (
    <EntryForm
      fields={AGENCY_FIELDS}
      initial={a ? { name: a.name, purpose: a.purpose, phones: a.phones, contactPerson: a.contactPerson, availability: a.availability, address: a.address, notes: a.notes } : {}}
      tick={{ key: 'emergency', label: 'Emergency line (listed first)', on: a?.emergency ?? false }}
      pending={act.isPending}
      error={act.error}
      onDone={close}
      submit={(body) => act.mutate(a ? { path: `/phonebook/agencies/${a.id}`, method: 'PATCH', body } : { path: '/phonebook/agencies', body }, { onSuccess: close })}
    />
  );
  return (
    <Card title="Government agencies and utilities" actions={editing !== 'new' && <Button onClick={() => (act.reset(), setEditing('new'))}>Add agency</Button>}>
      {error && <Alert>{error.message}</Alert>}
      {act.error && !editing && <Alert>{act.error.message}</Alert>}
      {editing === 'new' && <div className="mb-4">{form()}</div>}
      <p className="mb-3 text-sm text-stone-500">
        {unchecked > 0
          ? `${unchecked} not checked yet: these numbers were found online or just changed. Call each one, correct it if it is wrong, then press It works.`
          : 'Every number here has been called and checked.'}
      </p>
      {data && rows.length === 0 ? (
        <Empty q={q} what="agencies" />
      ) : (
        <Table heads={['Agency', 'Contact numbers', 'Address', 'Notes', 'Checked', '']}>
          {rows.map((a) =>
            editing === a.id ? (
              <tr key={a.id}>
                <td colSpan={6} className="py-2">
                  {form(a)}
                </td>
              </tr>
            ) : (
              <tr key={a.id}>
                <td className={td}>
                  <p className="font-medium">{a.name}</p>
                  {a.emergency && <Badge tone="red">Emergency</Badge>}
                  {a.purpose && <p className="text-xs text-stone-500">{a.purpose}</p>}
                </td>
                <td className={td}>
                  <Phones value={a.phones} />
                  {a.availability && <p className="text-xs text-stone-500">{a.availability}</p>}
                </td>
                <td className={td}>{a.address ?? '—'}</td>
                <td className={td}>
                  {a.contactPerson && <p>{a.contactPerson}</p>}
                  {a.notes ?? (a.contactPerson ? null : '—')}
                </td>
                <td className={td}>
                  {isNational(a) ? (
                    '—'
                  ) : a.checkedOn ? (
                    <Badge tone="teal">{longDate(a.checkedOn)}</Badge>
                  ) : (
                    <div className="space-y-1">
                      <Badge tone="amber">Not checked yet</Badge>
                      {a.phones && (
                        <button type="button" className={`${textLink} block`} disabled={act.isPending} onClick={() => confirm(`Did you call ${a.name} and reach them on these numbers?`) && act.mutate({ path: `/phonebook/agencies/${a.id}/checked`, body: { checked: true } })}>
                          It works
                        </button>
                      )}
                    </div>
                  )}
                </td>
                <td className={`${td} whitespace-nowrap text-right`}>
                  <button type="button" className={textLink} onClick={() => (act.reset(), setEditing(a.id))}>
                    Edit
                  </button>
                  {isOwner && (
                    <button type="button" className={`${textLink} ml-3 text-red-700`} disabled={act.isPending} onClick={() => confirm(`Delete ${a.name}?`) && act.mutate({ path: `/phonebook/agencies/${a.id}`, method: 'DELETE' })}>
                      Delete
                    </button>
                  )}
                </td>
              </tr>
            ),
          )}
        </Table>
      )}
    </Card>
  );
}

const STAFF_FIELDS: FieldDef[] = [
  { key: 'contactNumber', label: 'Contact number', hint: NUMBERS_HINT, max: 60 },
  { key: 'address', label: 'Address', wide: true, max: 300 },
  { key: 'emergencyName', label: 'Emergency contact', max: 120 },
  { key: 'emergencyRelationship', label: 'Relationship', placeholder: 'E.g. Mother', max: 40 },
  { key: 'emergencyNumber', label: 'Emergency number', hint: NUMBERS_HINT, wide: true, max: 60 },
];

function StaffTab({ q }: { q: string }) {
  const { data, error } = useStaffContacts();
  const act = usePhonebookAction();
  const isOwner = useCan('settings.manage');
  // The Receptionist and the Super Admin correct how to reach someone; the shared Reliever Login only reads.
  const canEdit = useCan('phonebook.staff_contacts');
  const [editing, setEditing] = useState<string | null>(null);
  const rows = (data?.staff ?? []).filter((s) => matches(q, s.lastName, s.firstName, s.address, s.contactNumber, s.emergencyName, s.emergencyNumber));
  const close = () => (act.reset(), setEditing(null));
  const heads = ['Surname', 'First name', 'Address', 'Contact number', 'Emergency contact', 'Emergency number', ...(canEdit ? [''] : [])];
  const names = isOwner ? 'Names are changed in Settings → Staff → Actions… → Edit.' : 'Names stay as they are: if one is wrong, tell the owner.';
  return (
    <Card title="Active staff">
      {error && <Alert>{error.message}</Alert>}
      <p className="mb-3 text-sm text-stone-500">{canEdit ? `Edit corrects the address, contact number and emergency contact. ${names}` : 'To read only. If something is wrong or missing, tell the owner.'}</p>
      {data && rows.length === 0 ? (
        <Empty q={q} what="active staff" />
      ) : (
        <Table heads={heads}>
          {rows.map((s) =>
            editing === s.id ? (
              <tr key={s.id}>
                <td colSpan={heads.length} className="py-2">
                  <p className="mb-2 font-medium">
                    {s.lastName}, {s.firstName}
                  </p>
                  <EntryForm
                    fields={STAFF_FIELDS}
                    initial={{ contactNumber: s.contactNumber, address: s.address, emergencyName: s.emergencyName, emergencyRelationship: s.emergencyRelationship, emergencyNumber: s.emergencyNumber }}
                    pending={act.isPending}
                    error={act.error}
                    onDone={close}
                    submit={(body) => act.mutate({ path: `/phonebook/staff/${s.id}`, method: 'PATCH', body }, { onSuccess: close })}
                  />
                </td>
              </tr>
            ) : (
              <tr key={s.id}>
                <td className={`${td} font-medium`}>{s.lastName}</td>
                <td className={td}>{s.firstName}</td>
                <td className={td}>{s.address ?? '—'}</td>
                <td className={td}>
                  <Phones value={s.contactNumber} />
                </td>
                <td className={td}>
                  {s.emergencyName ?? '—'}
                  {s.emergencyName && s.emergencyRelationship && <span className="text-stone-500"> ({s.emergencyRelationship})</span>}
                </td>
                <td className={td}>
                  <Phones value={s.emergencyNumber} />
                </td>
                {canEdit && (
                  <td className={`${td} whitespace-nowrap text-right`}>
                    <button type="button" className={textLink} onClick={() => (act.reset(), setEditing(s.id))}>
                      Edit
                    </button>
                  </td>
                )}
              </tr>
            ),
          )}
        </Table>
      )}
    </Card>
  );
}

/** Everyone the shop may need to call, in one place. */
export function PhonebookPage() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.find(([key]) => key === params.get('tab'))?.[0] ?? 'staff';
  const [search, setSearch] = useState('');
  const q = search.trim();
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Phonebook</h1>
        <div className="flex flex-wrap items-center gap-3">
          <SearchInput aria-label="Search this list" placeholder="Search name or number" value={search} onChange={(e) => setSearch(e.target.value)} className="w-64" />
          <div className="flex flex-wrap gap-0.5 rounded-md border border-stone-300 bg-white p-0.5 text-sm">
            {TABS.map(([key, label]) => (
              <button key={key} type="button" aria-pressed={tab === key} onClick={() => setParams({ tab: key })} className={`rounded px-3 py-1.5 ${tab === key ? 'bg-teal-700 text-white' : 'text-stone-700 hover:bg-stone-100'}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
      {tab === 'staff' && <StaffTab q={q} />}
      {tab === 'guests' && <GuestsTab q={q} />}
      {tab === 'vendors' && <VendorsTab q={q} />}
      {tab === 'government' && <GovernmentTab q={q} />}
    </div>
  );
}
