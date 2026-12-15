import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { certificateStatus, govIdWarning, leftLabel, monthlyContributions, withDefaultRates, type ContributionRates, type GovId } from '@spa/domain';
import { Alert, Badge, Button, Card, Checkbox, Field, FormPanel, Input, Select, td, th } from '../../components/ui';
import { usePayRules, useSave, useStaff, type Certificate, type Qualification, type StaffMember } from '../../lib/catalogue';
import { api, invalidFields } from '../../lib/api';
import { EmploymentHistory, MergeRecords } from './EmploymentHistory';
import { LeavingForm } from './LeavingForm';
import { PrintChoices } from './StaffPrint';
import { longDate, parsePesos, peso, pesosText, todayManila } from '../../lib/format';

type Role = 'regular' | 'lmt' | 'receptionist' | 'reliever';

const ROLE_LABEL: Record<Role, string> = {
  regular: 'Regular Therapist',
  lmt: 'Licensed Massage Therapist',
  receptionist: 'Receptionist',
  reliever: 'Outside Reliever',
};

const QUALIFICATION_LABEL: Record<Qualification, string> = {
  doh: 'DOH-licensed',
  nc2: 'NC-II holder',
  nuat_thai_trained: 'Nuat Thai trained only',
  experience: 'Experience only',
};

const CERT_LABEL = { nc2: 'TESDA NC-II', doh: 'DOH licence' } as const;

const roleOf = (s: StaffMember): Role => (s.kind === 'therapist' ? (s.therapistClass ?? 'regular') : s.kind);

type Draft = {
  lastName: string;
  firstName: string;
  middleName: string;
  displayName: string;
  role: Role;
  qualification: Qualification | '';
  gender: 'female' | 'male' | '';
  birthdate: string;
  birthplace: string;
  civilStatus: StaffMember['civilStatus'] | '';
  religion: string;
  address: string;
  email: string;
  sssNo: string;
  phicNo: string;
  tin: string;
  pagibigNo: string;
  hireDate: string;
  contactNumber: string;
  emergencyName: string;
  emergencyRelationship: string;
  emergencyNumber: string;
  isOnCall: boolean;
  dailyRate: string;
  userId: string;
  reliefPay: 'on_return' | 'weekly';
  contributionBase: string;
  notEnrolled: boolean;
  govSss: string;
  govPhic: string;
  govPagibig: string;
};

const GOV_FIELDS: [GovId, 'sssNo' | 'phicNo' | 'tin' | 'pagibigNo', string][] = [
  ['sss', 'sssNo', 'SSS no.'],
  ['phic', 'phicNo', 'PhilHealth (PHIC) no.'],
  ['pagibig', 'pagibigNo', 'Pag-IBIG no.'],
  ['tin', 'tin', 'TIN'],
];

/** What a salary basis means each month, given which ID numbers are on file. */
function basisHint(d: Draft, rates: ContributionRates): string {
  const base = parsePesos(d.contributionBase);
  if (base === null) return 'Leave blank to keep fixed weekly amounts';
  const c = monthlyContributions(base, rates, { sss: !!d.sssNo.trim(), phic: !!d.phicNo.trim(), pagibig: !!d.pagibigNo.trim() });
  const missing = [!d.sssNo.trim() && 'SSS', !d.phicNo.trim() && 'PhilHealth', !d.pagibigNo.trim() && 'Pag-IBIG'].filter(Boolean);
  return `Monthly: employee ${peso(c.ee)}, employer ${peso(c.er)}${missing.length ? ` (no ${missing.join(', ')} number yet)` : ''}`;
}

function StaffForm({ member, onDone }: { member?: StaffMember; onDone: () => void }) {
  const [d, setD] = useState<Draft>({
    lastName: member?.lastName ?? '',
    firstName: member?.firstName ?? '',
    middleName: member?.middleName ?? '',
    displayName: member?.displayName ?? '',
    role: member ? roleOf(member) : 'regular',
    qualification: member?.qualification ?? '',
    gender: member?.gender ?? '',
    birthdate: member?.birthdate ?? '',
    birthplace: member?.birthplace ?? '',
    civilStatus: member?.civilStatus ?? '',
    religion: member?.religion ?? '',
    address: member?.address ?? '',
    email: member?.email ?? '',
    sssNo: member?.sssNo ?? '',
    phicNo: member?.phicNo ?? '',
    tin: member?.tin ?? '',
    pagibigNo: member?.pagibigNo ?? '',
    hireDate: member?.hireDate ?? '',
    contactNumber: member?.contactNumber ?? '',
    emergencyName: member?.emergencyName ?? '',
    emergencyRelationship: member?.emergencyRelationship ?? '',
    emergencyNumber: member?.emergencyNumber ?? '',
    isOnCall: member?.isOnCall ?? false,
    dailyRate: member?.dailyRate != null ? pesosText(member.dailyRate) : '',
    userId: member?.userId ?? '',
    reliefPay: member?.reliefPay ?? 'on_return',
    contributionBase: member?.contributionBase != null ? pesosText(member.contributionBase) : '',
    notEnrolled: member?.notEnrolled ?? false,
    govSss: member ? pesosText(member.govSss) : '',
    govPhic: member ? pesosText(member.govPhic) : '',
    govPagibig: member ? pesosText(member.govPagibig) : '',
  });
  const [error, setError] = useState<string | null>(null);
  const save = useSave(
    (body: Record<string, unknown>) =>
      member ? { path: `/settings/staff/${member.id}`, method: 'PATCH', body } : { path: '/settings/staff', body },
    'settings',
  );
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const isReceptionist = d.role === 'receptionist';
  const isReliever = d.role === 'reliever';
  const rules = usePayRules();
  const logins = useQuery({
    queryKey: ['users', 'receptionist-logins'],
    queryFn: () => api<{ users: { id: string; firstName: string; lastName: string; email: string; role: string | null }[] }>('/users?status=active'),
    enabled: isReceptionist,
  });
  const rates = withDefaultRates(rules.data?.payRules.contribution_rates as Partial<ContributionRates> | undefined);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (d.role === 'lmt' && d.qualification !== 'doh') return setError('Only a DOH-licensed therapist can be a Licensed Massage Therapist.');
    const contacts = { address: d.address, contactNumber: d.contactNumber, emergencyName: d.emergencyName, emergencyRelationship: d.emergencyRelationship, emergencyNumber: d.emergencyNumber };
    // An Outside Reliever needs only a name, when they are paid, and (afterwards) a PIN.
    if (isReliever) {
      const reliever: Record<string, unknown> = {
        lastName: d.lastName,
        firstName: d.firstName,
        middleName: d.middleName,
        displayName: d.displayName || d.firstName,
        reliefPay: d.reliefPay,
        ...contacts,
      };
      if (!member) Object.assign(reliever, { kind: 'reliever', therapistClass: null, isOnCall: false, dailyRate: null, govSss: 0, govPhic: 0, govPagibig: 0 });
      setError(null);
      return save.mutate(reliever, { onSuccess: onDone });
    }
    const body: Record<string, unknown> = {
      lastName: d.lastName,
      firstName: d.firstName,
      middleName: d.middleName,
      displayName: d.displayName || d.firstName,
      gender: d.gender || null,
      birthdate: d.birthdate || null,
      birthplace: d.birthplace,
      civilStatus: d.civilStatus || null,
      religion: d.religion,
      ...contacts,
      email: d.email,
      sssNo: d.sssNo,
      phicNo: d.phicNo,
      tin: d.tin,
      pagibigNo: d.pagibigNo,
      hireDate: d.hireDate || null,
      qualification: isReceptionist ? null : d.qualification || null,
      isOnCall: isReceptionist ? false : d.isOnCall,
      notEnrolled: d.notEnrolled,
      therapistClass: isReceptionist ? null : d.role,
    };
    if (!member) body.kind = isReceptionist ? 'receptionist' : 'therapist';
    if (isReceptionist) {
      const rate = parsePesos(d.dailyRate);
      if (rate === null) return setError('Enter the daily rate in pesos.');
      body.dailyRate = rate;
      body.userId = d.userId || null;
    }
    if (d.isOnCall && !isReceptionist) body.contributionBase = null;
    else if (d.contributionBase.trim() === '') body.contributionBase = null;
    else {
      const base = parsePesos(d.contributionBase);
      if (base === null) return setError('Enter the monthly salary basis in pesos.');
      body.contributionBase = base;
    }
    // Blank deduction fields on a new record use the defaults from Commission & Pay.
    for (const k of ['govSss', 'govPhic', 'govPagibig'] as const) {
      if (d.isOnCall && !isReceptionist) body[k] = 0;
      else if (d[k] !== '') {
        const v = parsePesos(d[k]);
        if (v === null) return setError('Deductions must be peso amounts.');
        body[k] = v;
      }
    }
    setError(null);
    save.mutate(body, { onSuccess: onDone });
  }

  const bad = invalidFields(save.error);

  return (
    <FormPanel onSubmit={submit}>
      {(error || save.error) && <Alert>{error ?? save.error?.message}</Alert>}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Field label="Surname" invalid={bad.has('lastName')}>
          <Input required value={d.lastName} onChange={(e) => set('lastName', e.target.value)} />
        </Field>
        <Field label="First name" invalid={bad.has('firstName')}>
          <Input required value={d.firstName} onChange={(e) => set('firstName', e.target.value)} />
        </Field>
        <Field label="Middle name" invalid={bad.has('middleName')}>
          <Input value={d.middleName} onChange={(e) => set('middleName', e.target.value)} />
        </Field>
        <Field label="Shown as" invalid={bad.has('displayName')} hint="On the Clock-in Screen and Rotation">
          <Input value={d.displayName} placeholder={d.firstName} onChange={(e) => set('displayName', e.target.value)} />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Field label="Role">
          <Select
            value={d.role}
            disabled={!!member && member.kind !== 'therapist'}
            onChange={(e) => {
              const role = e.target.value as Role;
              setD((x) => ({ ...x, role, qualification: role === 'lmt' ? 'doh' : x.qualification }));
            }}
          >
            {(member ? (member.kind === 'therapist' ? ['regular', 'lmt'] : [member.kind]) : ['regular', 'lmt', 'receptionist', 'reliever']).map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r as Role]}
              </option>
            ))}
          </Select>
        </Field>
        {isReliever && (
          <Field label="Paid" hint="Paid the Minimum Wage Rate, with no government deductions">
            <Select value={d.reliefPay} onChange={(e) => set('reliefPay', e.target.value as Draft['reliefPay'])}>
              <option value="on_return">In cash when the Receptionist returns (short cover)</option>
              <option value="weekly">By weekly payroll (long cover)</option>
            </Select>
          </Field>
        )}
        {!isReceptionist && !isReliever && (
          <Field label="Qualification" invalid={bad.has('qualification')} hint={d.role === 'lmt' ? 'An LMT must be DOH-licensed' : undefined}>
            <Select value={d.qualification} onChange={(e) => set('qualification', e.target.value as Qualification | '')}>
              <option value="">—</option>
              {Object.entries(QUALIFICATION_LABEL).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {!isReliever && (
          <Field label="Hire date" invalid={bad.has('hireDate')}>
            <Input type="date" required value={d.hireDate} onChange={(e) => set('hireDate', e.target.value)} />
          </Field>
        )}
      </div>

      {!isReliever && (
      <>
      <h4 className="pt-2 text-sm font-semibold text-stone-700">Personal record</h4>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Field label="Gender" invalid={bad.has('gender')}>
          <Select required value={d.gender} onChange={(e) => set('gender', e.target.value as Draft['gender'])}>
            <option value="">Choose…</option>
            <option value="female">Female</option>
            <option value="male">Male</option>
          </Select>
        </Field>
        <Field label="Birthdate" invalid={bad.has('birthdate')}>
          <Input type="date" required max={todayManila()} value={d.birthdate} onChange={(e) => set('birthdate', e.target.value)} />
        </Field>
        <Field label="Birthplace" invalid={bad.has('birthplace')}>
          <Input value={d.birthplace} onChange={(e) => set('birthplace', e.target.value)} />
        </Field>
        <Field label="Civil status" invalid={bad.has('civilStatus')}>
          <Select value={d.civilStatus ?? ''} onChange={(e) => set('civilStatus', e.target.value as Draft['civilStatus'])}>
            <option value="">—</option>
            <option value="single">Single</option>
            <option value="married">Married</option>
            <option value="widowed">Widowed</option>
            <option value="separated">Separated</option>
          </Select>
        </Field>
        <Field label="Religion" invalid={bad.has('religion')}>
          <Input value={d.religion} onChange={(e) => set('religion', e.target.value)} />
        </Field>
        <Field label="Email" invalid={bad.has('email')}>
          <Input type="email" value={d.email} onChange={(e) => set('email', e.target.value)} />
        </Field>
      </div>
      </>
      )}

      <h4 className="pt-2 text-sm font-semibold text-stone-700">Contact details</h4>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Field label="Contact number" invalid={bad.has('contactNumber')}>
          <Input inputMode="tel" maxLength={60} value={d.contactNumber} onChange={(e) => set('contactNumber', e.target.value)} />
        </Field>
        <div className="col-span-2 sm:col-span-3">
          <Field label="Address" invalid={bad.has('address')}>
            <Input value={d.address} onChange={(e) => set('address', e.target.value)} />
          </Field>
        </div>
        <div className="col-span-2">
          <Field label="Emergency contact" invalid={bad.has('emergencyName')} hint="Who to call if something happens to them">
            <Input maxLength={120} value={d.emergencyName} onChange={(e) => set('emergencyName', e.target.value)} />
          </Field>
        </div>
        <Field label="Relationship" invalid={bad.has('emergencyRelationship')}>
          <Input maxLength={40} placeholder="E.g. mother" value={d.emergencyRelationship} onChange={(e) => set('emergencyRelationship', e.target.value)} />
        </Field>
        <Field label="Emergency number" invalid={bad.has('emergencyNumber')}>
          <Input inputMode="tel" maxLength={60} value={d.emergencyNumber} onChange={(e) => set('emergencyNumber', e.target.value)} />
        </Field>
      </div>

      {!isReliever && (
      <>

      <h4 className="pt-2 text-sm font-semibold text-stone-700">Government IDs</h4>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {GOV_FIELDS.map(([id, key, label]) => (
          <Field key={key} label={label} invalid={bad.has(key)} hint={govIdWarning(id, d[key]) ?? undefined}>
            <Input value={d[key]} onChange={(e) => set(key, e.target.value)} />
          </Field>
        ))}
      </div>

      <h4 className="pt-2 text-sm font-semibold text-stone-700">Pay</h4>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {isReceptionist && (
          <Field label="Daily rate (₱)" invalid={bad.has('dailyRate')}>
            <Input inputMode="decimal" required value={d.dailyRate} onChange={(e) => set('dailyRate', e.target.value)} />
          </Field>
        )}
        {isReceptionist && (
          <Field label="Login account" invalid={bad.has('userId')} hint="Lets her see her own payslips under My Pay">
            <Select value={d.userId} onChange={(e) => set('userId', e.target.value)}>
              <option value="">Not linked</option>
              {logins.data?.users
                .filter((u) => u.role === 'receptionist')
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.firstName} {u.lastName} ({u.email})
                  </option>
                ))}
            </Select>
          </Field>
        )}
        {!(d.isOnCall && !isReceptionist) && (
          <div className="col-span-2">
            <Checkbox label="Not Enrolled: no SSS, PhilHealth or Pag-IBIG at all" checked={d.notEnrolled} onChange={(e) => set('notEnrolled', e.target.checked)} />
          </div>
        )}
        {!(d.isOnCall && !isReceptionist) && !d.notEnrolled && (
          <div className="col-span-2">
            <Field label="Monthly salary basis for SSS, PhilHealth, Pag-IBIG (₱)" invalid={bad.has('contributionBase')} hint={basisHint(d, rates)}>
              <Input inputMode="decimal" value={d.contributionBase} onChange={(e) => set('contributionBase', e.target.value)} placeholder="E.g. 8000" />
            </Field>
          </div>
        )}
        {!(d.isOnCall && !isReceptionist) && !d.notEnrolled && d.contributionBase.trim() === '' && (
          <>
            <Field label="SSS / week (₱)" invalid={bad.has('govSss')} hint={member ? 'Fixed amount, without a salary basis' : 'Blank = default'}>
              <Input inputMode="decimal" value={d.govSss} onChange={(e) => set('govSss', e.target.value)} />
            </Field>
            <Field label="PhilHealth / week (₱)" invalid={bad.has('govPhic')}>
              <Input inputMode="decimal" value={d.govPhic} onChange={(e) => set('govPhic', e.target.value)} />
            </Field>
            <Field label="Pag-IBIG / week (₱)" invalid={bad.has('govPagibig')}>
              <Input inputMode="decimal" value={d.govPagibig} onChange={(e) => set('govPagibig', e.target.value)} />
            </Field>
          </>
        )}
      </div>
      </>
      )}
      <div className="flex flex-wrap gap-6">
        {!isReceptionist && !isReliever && (
          <Checkbox
            label="On-call (paid end of day, no deductions or cash advances)"
            checked={d.isOnCall}
            onChange={(e) => set('isOnCall', e.target.checked)}
          />
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={save.isPending}>{member ? 'Save changes' : 'Add staff member'}</Button>
        <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
    </FormPanel>
  );
}

function PinForm({ member, onDone }: { member: StaffMember; onDone: () => void }) {
  const [pin, setPin] = useState('');
  const save = useSave((body: { pin: string }) => ({ path: `/settings/staff/${member.id}/pin`, body }), 'settings');
  return (
    <FormPanel onSubmit={(e) => { e.preventDefault(); save.mutate({ pin }, { onSuccess: onDone }); }}>
      {save.error && <Alert>{save.error.message}</Alert>}
      <div className="flex items-end gap-3">
        <div className="w-40">
          <Field label={`New PIN for ${member.displayName}`} hint="4 digits, used on the Clock-in Screen">
            <Input inputMode="numeric" pattern="\d{4}" maxLength={4} required value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
          </Field>
        </div>
        <Button type="submit" disabled={save.isPending}>Set PIN</Button>
        <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
    </FormPanel>
  );
}

function CertificateBadge({ cert }: { cert: Certificate }) {
  const { status, daysLeft } = certificateStatus(cert.expiresOn, todayManila());
  const tone = status === 'expired' ? 'red' : status === 'expiring' ? 'amber' : 'teal';
  const when =
    status === 'expired' ? 'expired' : status === 'expiring' ? `expires in ${daysLeft} day${daysLeft === 1 ? '' : 's'}` : cert.expiresOn ? `to ${longDate(cert.expiresOn)}` : '';
  return (
    <Badge tone={tone}>
      {cert.type === 'doh' ? 'DOH' : 'NC-II'} {when}
    </Badge>
  );
}

/** A Therapist's NC-II and DOH Certificates, with their expiry dates. */
function Certificates({ member, onDone }: { member: StaffMember; onDone: () => void }) {
  const add = useSave((body: Record<string, unknown>) => ({ path: `/settings/staff/${member.id}/certificates`, body }), 'settings');
  const remove = useSave((id: string) => ({ path: `/settings/certificates/${id}`, method: 'DELETE' }), 'settings');
  const link = useSave(({ id, scanUrl }: { id: string; scanUrl: string }) => ({ path: `/settings/certificates/${id}`, method: 'PATCH', body: { scanUrl } }), 'settings');
  const [d, setD] = useState({ type: 'doh' as 'doh' | 'nc2', number: '', issuedOn: '', expiresOn: '', scanUrl: '' });
  const isTherapist = member.kind === 'therapist';
  const [adding, setAdding] = useState(false);

  return (
    <FormPanel
      onSubmit={(e) => {
        e.preventDefault();
        if (!adding) return;
        add.mutate({ type: d.type, number: d.number, issuedOn: d.issuedOn || null, expiresOn: d.expiresOn || null, scanUrl: d.scanUrl }, { onSuccess: () => (setD({ ...d, number: '', issuedOn: '', expiresOn: '', scanUrl: '' }), setAdding(false)) });
      }}
    >
      {(add.error || remove.error || link.error) && <Alert>{(add.error ?? remove.error ?? link.error)!.message}</Alert>}
      {member.certificates.length === 0 ? (
        <p className="text-sm text-stone-500">No certificates on file.</p>
      ) : (
        <ul className="divide-y divide-stone-100 text-sm">
          {member.certificates.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-3 py-2">
              <span className="w-28 font-medium">{CERT_LABEL[c.type]}</span>
              <span className="flex-1 text-stone-600">
                {c.number ?? 'No number'}
                {c.issuedOn && ` · issued ${longDate(c.issuedOn)}`}
                {c.expiresOn ? ` · expires ${longDate(c.expiresOn)}` : ' · no expiry date'}
              </span>
              <CertificateBadge cert={c} />
              {c.scanUrl && (
                <a href={c.scanUrl} target="_blank" rel="noreferrer" className="text-xs text-teal-800 underline">
                  Scan
                </a>
              )}
              <button
                type="button"
                className="text-xs text-stone-500 underline"
                onClick={() => {
                  const url = prompt('Link to the scanned certificate (https://…). Leave empty to remove it.', c.scanUrl ?? '');
                  if (url !== null) link.mutate({ id: c.id, scanUrl: url.trim() });
                }}
              >
                {c.scanUrl ? 'Change scan link' : 'Add scan link'}
              </button>
              <button type="button" className="text-xs text-stone-500 underline" onClick={() => confirm(`Remove this ${CERT_LABEL[c.type]}?`) && remove.mutate(c.id)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {adding && (
      <div className="grid grid-cols-2 gap-3 border-t border-stone-200 pt-3 sm:grid-cols-4">
        <Field label="Certificate">
          <Select value={d.type} onChange={(e) => setD({ ...d, type: e.target.value as 'doh' | 'nc2' })}>
            <option value="doh">DOH licence</option>
            <option value="nc2">TESDA NC-II</option>
          </Select>
        </Field>
        <Field label="Number">
          <Input value={d.number} onChange={(e) => setD({ ...d, number: e.target.value })} />
        </Field>
        <Field label="Issued on">
          <Input type="date" value={d.issuedOn} onChange={(e) => setD({ ...d, issuedOn: e.target.value })} />
        </Field>
        <Field label="Expires on">
          <Input type="date" value={d.expiresOn} onChange={(e) => setD({ ...d, expiresOn: e.target.value })} />
        </Field>
        <div className="col-span-2 sm:col-span-4">
          <Field label="Link to the scan" hint="Optional: an image or PDF link, e.g. from Google Drive, starting with https://">
            <Input type="url" value={d.scanUrl} onChange={(e) => setD({ ...d, scanUrl: e.target.value })} placeholder="https://" />
          </Field>
        </div>
      </div>
      )}
      <div className="flex flex-wrap gap-2">
        {adding ? (
          <>
            <Button key="save" type="submit" disabled={add.isPending}>Save certificate</Button>
            <Button type="button" variant="secondary" onClick={() => setAdding(false)}>Cancel</Button>
          </>
        ) : (
          <>
            {isTherapist && <Button key="add" type="button" onClick={() => setAdding(true)}>Add certificate</Button>}
            <Button type="button" variant="secondary" onClick={onDone}>Done</Button>
          </>
        )}
      </div>
    </FormPanel>
  );
}

type Action = 'edit' | 'print' | 'certs' | 'history' | 'pin' | 'merge' | 'leave' | 'reactivate';

/** Everything that can be done to one staff member, in one dropdown: picking an action opens it under the row. */
function ActionsMenu({ member, onPick }: { member: StaffMember; onPick: (a: Action) => void }) {
  const options: [Action, string, boolean][] = [
    ['edit', 'Edit', true],
    ['print', 'Print…', member.kind !== 'reliever'],
    ['certs', 'Certificates', member.kind === 'therapist' || member.certificates.length > 0],
    ['history', 'Role & history', true],
    ['pin', member.hasPin ? 'Change PIN' : 'Set PIN', member.active],
    ['merge', 'Merge…', !member.active],
    ['leave', member.active ? 'Deactivate…' : 'Leaving details', true],
    ['reactivate', 'Reactivate', !member.active],
  ];
  return (
    <Select aria-label={`Actions for ${member.displayName}`} className="h-8 w-36 px-2" value="" onChange={(e) => e.target.value && onPick(e.target.value as Action)}>
      <option value="">Actions…</option>
      {options
        .filter(([, , shown]) => shown)
        .map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
    </Select>
  );
}

function StaffRow({ member }: { member: StaffMember }) {
  const [mode, setMode] = useState<'view' | Action>('view');
  const role = roleOf(member);
  const noContact = member.active && (!member.contactNumber || !member.emergencyName || !member.emergencyNumber);
  const incomplete = !member.gender || !member.birthdate || !member.hireDate;
  const doh = member.certificates.filter((c) => c.type === 'doh');
  const lmtLapsed = role === 'lmt' && doh.length > 0 && doh.every((c) => certificateStatus(c.expiresOn, todayManila()).status === 'expired');
  return (
    <>
      <tr className={member.active ? '' : 'opacity-50'}>
        <td className={td}>
          <p className="font-medium">{member.displayName}</p>
          <p className="text-xs text-stone-500">
            {member.lastName}, {member.firstName} {member.middleName ?? ''}
          </p>
          {incomplete && <Badge tone="amber">Personal record incomplete</Badge>}
          {noContact && <Badge tone="amber">Contact details missing</Badge>}
        </td>
        <td className={td}>
          {ROLE_LABEL[role]}
          {member.qualification && <span className="block text-xs text-stone-500">{QUALIFICATION_LABEL[member.qualification]}</span>}
          <div className="mt-1 flex flex-wrap gap-1">
            {member.isOnCall && <Badge tone="amber">On-call</Badge>}
            {member.notEnrolled && <Badge tone="amber">Not Enrolled</Badge>}
            {!member.active && (
              <Badge tone="red">
                {member.leaveReason ? leftLabel(member) : 'Inactive'}
                {member.resignedOn && ` ${longDate(member.resignedOn)}`}
              </Badge>
            )}
            {member.terms.length > 1 && member.terms[1] && (
              <Badge tone="stone">
                Was {member.terms[1].kind === 'therapist' ? 'Therapist' : member.terms[1].kind === 'receptionist' ? 'Receptionist' : 'Outside Reliever'} to {longDate(member.terms[1].endsOn ?? member.terms[0]!.startsOn)}
              </Badge>
            )}
            {lmtLapsed && <Badge tone="red">LMT – licence expired</Badge>}
            {member.certificates.map((c) => (
              <CertificateBadge key={c.id} cert={c} />
            ))}
          </div>
        </td>
        <td className={`${td} tabular-nums`}>{member.dailyRate != null ? `${peso(member.dailyRate)}/day` : member.kind === 'reliever' ? (member.reliefPay === 'weekly' ? 'Minimum wage · weekly' : 'Minimum wage · on return') : 'Commission'}</td>
        <td className={`${td} text-xs tabular-nums text-stone-600`}>
          {member.isOnCall
            ? '—'
            : member.contributionBase != null
              ? `Basis ${peso(member.contributionBase)}/month`
              : `SSS ${peso(member.govSss)} · PHIC ${peso(member.govPhic)} · Pag-IBIG ${peso(member.govPagibig)} / week`}
        </td>
        <td className={td}>{member.hasPin ? <Badge tone="teal">Set</Badge> : <Badge tone="amber">Not set</Badge>}</td>
        <td className={`${td} whitespace-nowrap text-right`}>
          <ActionsMenu member={member} onPick={setMode} />
        </td>
      </tr>
      {mode !== 'view' && (
        <tr>
          <td colSpan={6} className="px-3 pb-3">
            {mode === 'edit' ? (
              <StaffForm member={member} onDone={() => setMode('view')} />
            ) : mode === 'certs' ? (
              <Certificates member={member} onDone={() => setMode('view')} />
            ) : mode === 'history' ? (
              <EmploymentHistory member={member} onDone={() => setMode('view')} />
            ) : mode === 'merge' ? (
              <MergeRecords member={member} onDone={() => setMode('view')} />
            ) : mode === 'leave' || mode === 'reactivate' ? (
              <LeavingForm member={member} reactivating={mode === 'reactivate'} onChangeRole={() => setMode('history')} onDone={() => setMode('view')} />
            ) : mode === 'print' ? (
              <PrintChoices member={member} onDone={() => setMode('view')} />
            ) : (
              <PinForm member={member} onDone={() => setMode('view')} />
            )}
          </td>
        </tr>
      )}
    </>
  );
}

export function StaffSettings() {
  const { data, error } = useStaff();
  const [adding, setAdding] = useState(false);
  const [show, setShow] = useState<'active' | 'inactive' | 'all'>('active');
  const everyone = data?.staff ?? [];
  const counts = { active: everyone.filter((s) => s.active).length, inactive: everyone.filter((s) => !s.active).length, all: everyone.length };
  const shown = everyone.filter((s) => show === 'all' || s.active === (show === 'active'));
  return (
    <Card title="Staff" actions={!adding && <Button onClick={() => setAdding(true)}>Add staff member</Button>}>
      <p className="mb-4 text-sm text-stone-500">
        Everyone who works at the shop, one record per person: a role change goes in their Role & history, not a new record. Staff are separate from login
        accounts: therapists only need a PIN for the Clock-in Screen. Only you see these records; the desk sees active staff’s address, contact number and emergency contact in the Phonebook.
      </p>
      {error && <Alert>{error.message}</Alert>}
      {adding && (
        <div className="mb-4">
          <StaffForm onDone={() => setAdding(false)} />
        </div>
      )}
      {data?.staff.length === 0 && !adding && <p className="text-sm text-stone-500">No staff yet. Add your therapists and receptionist.</p>}
      {!!data?.staff.length && (
        <div className="space-y-3">
          <div className="flex w-fit flex-wrap gap-0.5 rounded-md border border-stone-300 bg-white p-0.5 text-sm" role="group" aria-label="Show">
            {(
              [
                ['active', 'Active'],
                ['inactive', 'Inactive'],
                ['all', 'All'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={show === key}
                onClick={() => setShow(key)}
                className={`rounded px-3 py-1.5 ${show === key ? 'bg-teal-700 text-white' : 'text-stone-700 hover:bg-stone-100'}`}
              >
                {label} ({counts[key]})
              </button>
            ))}
          </div>
          {shown.length === 0 ? (
            <p className="text-sm text-stone-500">{show === 'inactive' ? 'No inactive staff.' : 'No active staff.'}</p>
          ) : (
            <table className="w-full">
            <thead>
              <tr className="border-b border-stone-200">
                <th className={th}>Name</th>
                <th className={th}>Role</th>
                <th className={th}>Pay</th>
                <th className={th}>Contributions</th>
                <th className={th}>PIN</th>
                <th className={th} />
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {shown.map((s) => <StaffRow key={s.id} member={s} />)}
            </tbody>
          </table>
          )}
        </div>
      )}
    </Card>
  );
}
