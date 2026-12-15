import { useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { certificateNote, coeParagraphs, coeProblem, isImageLink, leftLabel, rolesHeld, serviceLength, writtenDate } from '@spa/domain';
import { Alert, Button, Checkbox, Field, FormPanel, Input } from '../../components/ui';
import { useBranding, useBrandingDetails } from '../../lib/branding';
import { useStaff, type Certificate, type Qualification, type StaffMember } from '../../lib/catalogue';
import { longDate, todayManila } from '../../lib/format';

const CERT_LABEL = { nc2: 'TESDA NC-II', doh: 'DOH licence' } as const;
const QUALIFICATION: Record<Qualification, string> = { doh: 'DOH-licensed', nc2: 'NC-II holder', nuat_thai_trained: 'Nuat Thai trained only', experience: 'Experience only' };
const CIVIL = { single: 'Single', married: 'Married', widowed: 'Widowed', separated: 'Separated' } as const;

const printUrl = (id: string, params: Record<string, string>) => `/staff/${id}/print?${new URLSearchParams(params)}`;

/** Which printout to make for one staff member: the Staff profile, a certificate on file, or a COE. */
export function PrintChoices({ member, onDone }: { member: StaffMember; onDone: () => void }) {
  const [purpose, setPurpose] = useState('');
  const [pay, setPay] = useState(false);
  const problem = coeProblem(member);
  return (
    <FormPanel onSubmit={(e) => e.preventDefault()}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">Print</span>
        <Link className="rounded-md border border-stone-300 bg-white px-3 py-1.5 hover:bg-stone-50" to={printUrl(member.id, { doc: 'profile' })}>
          Staff profile
        </Link>
        {member.certificates.map((c) => (
          <Link key={c.id} className="rounded-md border border-stone-300 bg-white px-3 py-1.5 hover:bg-stone-50" to={printUrl(member.id, { doc: 'certificate', cert: c.id })}>
            {CERT_LABEL[c.type]} {c.number ?? ''}
            {c.scanUrl ? '' : ' (no scan)'}
          </Link>
        ))}
      </div>
      <div className="space-y-2 border-t border-stone-200 pt-3">
        <p className="text-sm font-medium">Certificate of Employment</p>
        {problem ? (
          <Alert tone="info">{problem}</Alert>
        ) : (
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-72">
              <Field label="Purpose" hint="E.g. bank loan application. Leave empty for any legal purpose">
                <Input value={purpose} maxLength={120} onChange={(e) => setPurpose(e.target.value)} />
              </Field>
            </div>
            <Checkbox label="Include pay" checked={pay} onChange={(e) => setPay(e.target.checked)} />
            <Link className="rounded-md bg-teal-700 px-3 py-2 text-sm font-semibold text-white hover:bg-teal-800" to={printUrl(member.id, { doc: 'coe', purpose, ...(pay ? { pay: '1' } : {}) })}>
              Print COE
            </Link>
          </div>
        )}
      </div>
      <div>
        <Button type="button" variant="secondary" onClick={onDone}>
          Done
        </Button>
      </div>
    </FormPanel>
  );
}

/** Label and value pairs, two to a line. */
function PairGrid({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-8 gap-y-1 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="grid grid-cols-[6rem_1fr] gap-x-2">
          <dt className="text-stone-500">{k}</dt>
          <dd className="tabular-nums">{v || '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The business's logo, name, address and contact number across the top, like the payroll printouts. */
function Letterhead() {
  const brand = useBranding().data;
  const details = useBrandingDetails().data;
  return (
    <header className="flex items-center gap-4 border-b-2 border-teal-700 pb-3">
      {brand?.logo && <img src={brand.logo} alt="" className="h-16 w-16 object-contain" />}
      <div>
        <p className="text-lg font-bold text-stone-900">{brand?.businessName ?? 'Business name not set (Settings → Business)'}</p>
        {details?.address && <p className="text-sm text-stone-700">{details.address}</p>}
        {details?.contactNumber && <p className="text-sm text-stone-700">Contact no. {details.contactNumber}</p>}
      </div>
    </header>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="border-b border-stone-300 pb-1 text-xs font-semibold uppercase tracking-widest text-teal-800">{title}</h2>
      {children}
    </section>
  );
}

function Pairs({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[11rem_1fr] gap-x-4 gap-y-1 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-stone-500">{k}</dt>
          <dd>{v || '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

const cell = 'border-b border-stone-200 px-2 py-1 text-left';

function Profile({ p }: { p: StaffMember }) {
  const today = todayManila();
  const roles = rolesHeld(p.terms);
  const current = roles.at(-1);
  // Someone who has left with no last day on record: no end date is claimed.
  const until = p.active ? today : p.resignedOn;
  const certs = [...p.certificates].sort((a, b) => a.type.localeCompare(b.type) || (b.issuedOn ?? b.expiresOn ?? '').localeCompare(a.issuedOn ?? a.expiresOn ?? ''));
  return (
    <>
      <div>
        <p className="text-xs font-semibold uppercase tracking-widest text-teal-700">Staff profile</p>
        <h1 className="text-2xl font-bold">
          {p.lastName}, {p.firstName} {p.middleName ?? ''}
        </h1>
        <p className="text-sm text-stone-600">
          {current?.title ?? ''}
          {p.hireDate && ` · ${p.active ? 'In service since' : 'Served from'} ${writtenDate(p.hireDate)}${!p.active && until ? ` to ${writtenDate(until)}` : ''}${until ? ` (${serviceLength(p.hireDate, until)})` : ''}`}
        </p>
        {!p.active && p.resignedOn && p.leaveReason && p.leaveReason !== 'other' && (
          <p className="text-sm font-semibold text-red-700">
            {leftLabel(p)} {writtenDate(p.resignedOn)}
          </p>
        )}
      </div>
      <Section title="Personal details">
        <Pairs
          rows={[
            ['Birthdate / place', [p.birthdate && writtenDate(p.birthdate), p.birthplace].filter(Boolean).join(' · ')],
            ['Gender / civil status', [p.gender === 'female' ? 'Female' : p.gender === 'male' ? 'Male' : null, p.civilStatus && CIVIL[p.civilStatus]].filter(Boolean).join(' · ')],
            ['Address', p.address],
            ['Contact number', p.contactNumber],
            ['Email', p.email],
            ['Emergency contact', [p.emergencyName && `${p.emergencyName}${p.emergencyRelationship ? ` (${p.emergencyRelationship})` : ''}`, p.emergencyNumber].filter(Boolean).join(' · ')],
            ['Qualification', p.qualification && QUALIFICATION[p.qualification]],
          ]}
        />
      </Section>
      <Section title="Employment">
        <Pairs
          rows={[
            ['Date hired', p.hireDate && writtenDate(p.hireDate)],
            [p.active ? 'Date left' : leftLabel(p), p.active ? '— (still in service)' : p.resignedOn ? writtenDate(p.resignedOn) : 'Date not recorded'],
          ]}
        />
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs uppercase text-stone-500">
              <th className={cell}>From</th>
              <th className={cell}>To</th>
              <th className={cell}>Role</th>
            </tr>
          </thead>
          <tbody>
            {[...roles].reverse().map((r, i) => (
              <tr key={r.from}>
                <td className={cell}>{longDate(i === roles.length - 1 && p.hireDate ? p.hireDate : r.from)}</td>
                <td className={cell}>{r.to ? longDate(r.to) : p.active ? 'present' : p.resignedOn ? longDate(p.resignedOn) : '—'}</td>
                <td className={cell}>{r.title}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-xs text-stone-500">Pay amounts are left off this page.</p>
      </Section>
      {certs.length > 0 && (
        <Section title="Certificates and renewals">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs uppercase text-stone-500">
                <th className={cell}>Certificate</th>
                <th className={cell}>Number</th>
                <th className={cell}>Issued</th>
                <th className={cell}>Expires</th>
                <th className={cell}>Status</th>
              </tr>
            </thead>
            <tbody>
              {certs.map((c) => (
                <tr key={c.id}>
                  <td className={cell}>{CERT_LABEL[c.type]}</td>
                  <td className={cell}>{c.number ?? '—'}</td>
                  <td className={cell}>{c.issuedOn ? longDate(c.issuedOn) : '—'}</td>
                  <td className={cell}>{c.expiresOn ? longDate(c.expiresOn) : '—'}</td>
                  <td className={cell}>{certificateNote(c, p.certificates, today)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}
      <Section title="Government numbers">
        <PairGrid
          rows={[
            ['SSS', p.sssNo],
            ['PhilHealth', p.phicNo],
            ['Pag-IBIG', p.pagibigNo],
            ['TIN', p.tin],
          ]}
        />
      </Section>
      <footer className="flex justify-between border-t border-stone-200 pt-2 text-xs text-stone-500">
        <span>Printed {writtenDate(today)}</span>
        <span>Confidential: staff record</span>
      </footer>
    </>
  );
}

function CertificatePage({ p, cert }: { p: StaffMember; cert: Certificate }) {
  return (
    <>
      <div>
        <p className="text-xs font-semibold uppercase tracking-widest text-teal-700">Certificate on file</p>
        <h1 className="text-xl font-bold">
          {CERT_LABEL[cert.type]}: {p.lastName}, {p.firstName} {p.middleName ?? ''}
        </h1>
        <p className="text-sm text-stone-600">
          Number {cert.number ?? '—'} · Issued {cert.issuedOn ? writtenDate(cert.issuedOn) : '—'} · Expires {cert.expiresOn ? writtenDate(cert.expiresOn) : '—'}
        </p>
      </div>
      {!cert.scanUrl ? (
        <Alert tone="info">No scan on file. Add a link to it in Certificates.</Alert>
      ) : isImageLink(cert.scanUrl) ? (
        <img src={cert.scanUrl} alt={`Scanned ${CERT_LABEL[cert.type]}`} className="w-full border border-stone-200" />
      ) : (
        <p className="print:hidden">
          <a href={cert.scanUrl} target="_blank" rel="noreferrer" className="font-semibold text-teal-800 underline">
            Open the scanned certificate
          </a>{' '}
          <span className="text-sm text-stone-500">to print it from there: the link is a PDF or a page, not a picture.</span>
        </p>
      )}
      <footer className="border-t border-stone-200 pt-2 text-xs text-stone-500">Printed {writtenDate(todayManila())}</footer>
    </>
  );
}

function Coe({ p, purpose, includePay }: { p: StaffMember; purpose: string; includePay: boolean }) {
  const brand = useBranding().data;
  const details = useBrandingDetails().data;
  const problem = coeProblem(p);
  if (problem) return <Alert>{problem}</Alert>;
  const paragraphs = coeParagraphs({ person: p, terms: p.terms, business: brand?.businessName ?? 'the business', purpose, includePay });
  return (
    <div className="space-y-6">
      <p className="text-sm">{writtenDate(todayManila())}</p>
      <h1 className="text-center text-xl font-bold tracking-widest">CERTIFICATE OF EMPLOYMENT</h1>
      {paragraphs.map((t) => (
        <p key={t} className="text-justify leading-relaxed indent-8">
          {t}
        </p>
      ))}
      <div className="w-64 pt-14">
        <p className="border-t border-stone-800 pt-1 font-semibold">{details?.signatoryName ?? 'Signatory (set it in Settings → Business)'}</p>
        {details?.signatoryTitle && <p className="text-sm">{details.signatoryTitle}</p>}
      </div>
      <p className="text-xs text-stone-500">Not valid without signature.</p>
    </div>
  );
}

/**
 * The sheet itself. Sizes are in points, so text prints at letter size whatever the screen scale: without this,
 * paper went back to the browser's full 16px. A COE is one page with its margins as padding, which leaves the
 * browser no room to print its own date, title and web address around it.
 */
const paperStyle = (doc: string) =>
  doc === 'coe'
    ? '@page { size: A4 portrait; margin: 0; } @media print { html { font-size: 10.5pt; } [data-paper] { padding: 20mm 22mm !important; } }'
    : '@page { size: A4 portrait; margin: 15mm; } @media print { html { font-size: 10.5pt; } }';

/** A staff printout on its own page: Staff profile, a certificate on file, or a Certificate of Employment. */
export function StaffPrintPage() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const { data, error } = useStaff();
  const doc = params.get('doc') ?? 'profile';
  if (error) return <Alert>{error.message}</Alert>;
  if (!data) return null;
  const p = data.staff.find((s) => s.id === id);
  if (!p) return <Alert>Staff member not found.</Alert>;
  const cert = p.certificates.find((c) => c.id === params.get('cert'));
  return (
    <div className="mx-auto max-w-3xl space-y-4 print:max-w-none">
      <style>{paperStyle(doc)}</style>
      <div className="flex items-center justify-between print:hidden">
        <Link to="/settings/staff" className="text-sm text-teal-800 hover:underline">
          ← Back to Staff
        </Link>
        <Button onClick={() => window.print()}>Print</Button>
      </div>
      <article className="space-y-5 rounded-lg border border-stone-200 bg-white p-8 text-stone-900 print:rounded-none print:border-0 print:p-0" data-paper>
        <Letterhead />
        {doc === 'coe' ? (
          <Coe p={p} purpose={params.get('purpose') ?? ''} includePay={params.get('pay') === '1'} />
        ) : doc === 'certificate' ? (
          cert ? <CertificatePage p={p} cert={cert} /> : <Alert>Certificate not found.</Alert>
        ) : (
          <Profile p={p} />
        )}
      </article>
    </div>
  );
}
