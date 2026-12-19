import { useState, type FormEvent } from 'react';
import { Alert, Button, Card, Field, Input } from '../../components/ui';
import { VaultSettings } from './VaultSettings';
import { isSvg, shrinkLogo, useBranding, useBrandingDetails, useSaveBranding, type Branding, type BrandingDetails } from '../../lib/branding';

function BusinessForm({ saved }: { saved: Branding & BrandingDetails }) {
  const save = useSaveBranding();
  const [businessName, setName] = useState(saved.businessName ?? '');
  const [logo, setLogo] = useState(saved.logo);
  const [contactNumber, setContactNumber] = useState(saved.contactNumber ?? '');
  const [address, setAddress] = useState(saved.address ?? '');
  const [signatoryName, setSignatoryName] = useState(saved.signatoryName ?? '');
  const [signatoryTitle, setSignatoryTitle] = useState(saved.signatoryTitle ?? '');
  const [problem, setProblem] = useState<string | null>(null);

  async function pick(file: File | undefined) {
    if (!file) return;
    setProblem(null);
    save.reset();
    try {
      setLogo(await shrinkLogo(file));
    } catch (e) {
      setProblem(e instanceof Error && isSvg(file) ? e.message : 'That file could not be read as an image. Try an SVG, PNG or JPG.');
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    save.mutate({ businessName: businessName.trim() || null, logo, contactNumber: contactNumber.trim() || null, address: address.trim() || null, signatoryName: signatoryName.trim() || null, signatoryTitle: signatoryTitle.trim() || null });
  }

  return (
    <form className="max-w-lg space-y-4" onSubmit={submit}>
      <p className="text-sm text-stone-600">Shown in the side menu, the login page, the Clock-in Screen and printed Payslips. The logo is also the browser tab icon.</p>
      {(problem || save.error) && <Alert>{problem ?? save.error!.message}</Alert>}
      {save.isSuccess && <Alert tone="success">Saved.</Alert>}
      <Field label="Business name">
        <Input maxLength={120} value={businessName} onChange={(e) => setName(e.target.value)} placeholder="E.g. Nuat Thai Lawaan" />
      </Field>
      <Field label="Logo" hint="An SVG, PNG, JPG or WebP image. SVG stays sharp at any size; the others are shrunk automatically">
        <div className="flex items-center gap-4">
          {logo && <img src={logo} alt="Logo preview" className="h-16 w-16 rounded border border-stone-200 object-contain" />}
          <input type="file" accept="image/svg+xml,.svg,image/png,image/jpeg,image/webp" aria-label="Choose logo" className="text-sm" onChange={(e) => pick(e.target.files?.[0])} />
          {logo && (
            <button type="button" className="text-xs text-stone-500 underline" onClick={() => setLogo(null)}>
              Remove
            </button>
          )}
        </div>
      </Field>
      <Field label="Contact number" hint="Printed on the payroll summary and staff printouts">
        <Input maxLength={40} value={contactNumber} onChange={(e) => setContactNumber(e.target.value)} />
      </Field>
      <Field label="Address" hint="Printed on the payroll summary and staff printouts">
        <Input maxLength={200} value={address} onChange={(e) => setAddress(e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Signatory" hint="Signs the Certificate of Employment">
          <Input maxLength={120} value={signatoryName} onChange={(e) => setSignatoryName(e.target.value)} />
        </Field>
        <Field label="Signatory’s title" hint="E.g. Owner">
          <Input maxLength={80} value={signatoryTitle} onChange={(e) => setSignatoryTitle(e.target.value)} />
        </Field>
      </div>
      <Button type="submit" disabled={save.isPending}>Save</Button>
    </form>
  );
}

/** The business's own name and logo, set by the Super Admin. */
export function BusinessSettings() {
  const { data, error } = useBranding();
  const details = useBrandingDetails();
  return (
    <div className="space-y-6">
      <Card title="Business">
        {(error ?? details.error) && <Alert>{(error ?? details.error)!.message}</Alert>}
        {data && details.data && <BusinessForm saved={{ ...data, ...details.data }} />}
      </Card>
      <VaultSettings />
    </div>
  );
}
