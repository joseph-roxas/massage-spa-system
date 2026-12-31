import { EVERY_DAY, PROMO_VERDICTS, WEEKDAY_NAMES, weekdaysText } from '@spa/domain';
import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Alert, Badge, Button, Card, Checkbox, Field, FormPanel, Input, PillTabs, Select } from '../../components/ui';
import { usePromos, useSave, useServices, type Promo } from '../../lib/catalogue';
import { clock, longDate, percent, todayManila } from '../../lib/format';
import { useReport } from '../../lib/reports';
import { TimeInput } from '../../components/TimeInput';
import { ReportView } from '../reports/ReportView';

type Draft = Omit<Promo, 'id' | 'percentBp' | 'used' | 'lastUsed'> & { percent: string };
/** Monday first. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];

const addDays = (day: string, by: number) => new Date(Date.parse(`${day}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);

/** `promo` edits it; `copyOf` starts a new run on its terms, from today and as long as it ran. */
function PromoForm({ promo, copyOf, onDone }: { promo?: Promo; copyOf?: Promo; onDone: () => void }) {
  const services = useServices();
  const terms = promo ?? copyOf;
  const today = todayManila();
  const ranFor = copyOf ? Math.round((Date.parse(copyOf.validTo) - Date.parse(copyOf.validFrom)) / 86_400_000) : 0;
  const [d, setD] = useState<Draft>({
    name: terms?.name ?? '',
    serviceId: terms?.serviceId ?? '',
    percent: terms ? String(terms.percentBp / 100) : '10',
    startTime: terms?.startTime ?? '14:00',
    endTime: terms?.endTime ?? '18:00',
    validFrom: promo?.validFrom ?? today,
    validTo: promo?.validTo ?? addDays(today, ranFor),
    weekdays: terms?.weekdays ?? [...EVERY_DAY],
    active: promo?.active ?? true,
  });
  // With Sales, a run keeps its first day, and its last day too once it is over.
  const over = !!promo?.used && promo.validTo < today;
  const save = useSave(
    (body: Omit<Promo, 'id' | 'used' | 'lastUsed'>) => (promo ? { path: `/catalogue/promos/${promo.id}`, method: 'PUT', body } : { path: '/catalogue/promos', body }),
    'catalogue',
  );
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));

  function submit(e: FormEvent) {
    e.preventDefault();
    const { percent: pct, ...rest } = d;
    save.mutate({ ...rest, percentBp: Math.round(Number(pct) * 100) }, { onSuccess: onDone });
  }

  return (
    <FormPanel onSubmit={submit}>
      {save.error && <Alert>{save.error.message}</Alert>}
      {promo?.used && <p className="text-sm text-stone-600">This promo already has sales, so its service, discount, hours, weekdays and first day are fixed. {over ? 'This run is over, so its last day is fixed too. For new dates, use Run again.' : 'For different terms, add a new promo.'}</p>}
      {copyOf && <p className="text-sm text-stone-600">A new run of {copyOf.name}. The old one keeps its own dates and results.</p>}
      <div className="grid sm:grid-cols-4 gap-3">
        <Field label="Promo name">
          <Input required value={d.name} onChange={(e) => set('name', e.target.value)} />
        </Field>
        <div className="col-span-2">
          <Field label="Service">
            <Select required disabled={promo?.used} value={d.serviceId} onChange={(e) => set('serviceId', e.target.value)}>
              <option value="">Choose…</option>
              {services.data?.services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code} · {s.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Discount (%)">
          <Input type="number" min={0.01} max={100} step={0.01} required disabled={promo?.used} value={d.percent} onChange={(e) => set('percent', e.target.value)} />
        </Field>
        <Field label="Service starts from" hint="Inclusive">
          <TimeInput required disabled={promo?.used} value={d.startTime} onChange={(v) => set('startTime', v)} />
        </Field>
        <Field label="…up to" hint="Inclusive: a 6:00 PM end means a 6:00 PM start still counts">
          <TimeInput required disabled={promo?.used} value={d.endTime} onChange={(v) => set('endTime', v)} />
        </Field>
        <Field label="First day">
          <Input type="date" required disabled={promo?.used} value={d.validFrom} onChange={(e) => set('validFrom', e.target.value)} />
        </Field>
        <Field label="Last day">
          <Input type="date" required disabled={over} min={promo?.lastUsed ?? d.validFrom} value={d.validTo} onChange={(e) => set('validTo', e.target.value)} />
        </Field>
      </div>
      <fieldset className="flex flex-wrap gap-x-4 gap-y-2" disabled={promo?.used}>
        <legend className="mb-1 text-sm font-medium">Days of the week</legend>
        {WEEK.map((w) => (
          <Checkbox key={w} label={WEEKDAY_NAMES[w]!} checked={d.weekdays.includes(w)} onChange={(e) => set('weekdays', e.target.checked ? [...d.weekdays, w] : d.weekdays.filter((x) => x !== w))} />
        ))}
      </fieldset>
      <Checkbox label="Active" checked={d.active} onChange={(e) => set('active', e.target.checked)} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={save.isPending || !d.weekdays.length}>{promo ? 'Save promo' : copyOf ? 'Start this run' : 'Add promo'}</Button>
        <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
    </FormPanel>
  );
}

const VERDICT_TONES: Record<string, 'teal' | 'red' | 'stone'> = { [PROMO_VERDICTS.worth_it]: 'teal', [PROMO_VERDICTS.not_worth_it]: 'red' };

/** The promos, or how each run of them did. */
export function PromosSettings() {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'results' ? 'results' : 'promos';
  return (
    <div className="space-y-4">
      <PillTabs tabs={[['promos', 'Promos'], ['results', 'Results']]} value={view} onChange={(v) => setParams(v === 'results' ? { view: v } : {})} />
      {view === 'results' ? <ReportView name="promo-results" keep={{ view }} /> : <PromoList />}
    </div>
  );
}

function PromoList() {
  const promos = usePromos();
  const services = useServices();
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [again, setAgain] = useState<string | null>(null);
  const open = (edit: string | null, copy: string | null) => {
    setEditing(edit);
    setAgain(copy);
  };
  const today = todayManila();
  // The last year's runs, the most one report covers; an older one opens its results without the answer here.
  const yearAgo = addDays(today, -365);
  const results = useReport('promo-results', yearAgo, today);
  const verdicts = new Map(results.data?.report.rows.map((r) => [r.id, String(r.verdict)]));
  const name = (id: string) => services.data?.services.find((s) => s.id === id)?.name ?? id;

  return (
    <Card title="Promos" actions={editing !== 'new' && <Button onClick={() => open('new', null)}>Add promo</Button>}>
      <p className="mb-4 text-sm text-stone-500">
        A promo is one Discount option. The guest always gets the single largest Discount they qualify for; Discounts never stack. Each finished promo shows whether it paid for itself; press the answer to see why.
      </p>
      {editing === 'new' && (
        <div className="mb-4">
          <PromoForm onDone={() => setEditing(null)} />
        </div>
      )}
      <ul className="divide-y divide-stone-100">
        {promos.data?.promos.map((p) => {
          const status = !p.active ? 'Off' : p.validTo < today ? 'Ended' : p.validFrom > today ? 'Upcoming' : 'Running';
          const finished = status === 'Ended' || status === 'Off';
          const verdict = verdicts.get(p.id) ?? (finished && p.validTo < yearAgo ? 'See results' : null);
          const resultsTo = p.validTo < today ? p.validTo : today;
          const resultsFrom = [p.validFrom, addDays(resultsTo, -365)].sort().at(-1)!;
          return (
            <li key={p.id} className="py-3">
              {editing === p.id ? (
                <PromoForm promo={p} onDone={() => setEditing(null)} />
              ) : (
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="font-medium">
                      {p.name} <Badge tone={status === 'Running' ? 'teal' : status === 'Upcoming' ? 'amber' : 'stone'}>{status}</Badge>{' '}
                      {finished && verdict && (
                        <Link to={`?view=results&from=${resultsFrom}&to=${resultsTo}`} title="See how it did" className="underline decoration-dotted underline-offset-2">
                          <Badge tone={VERDICT_TONES[verdict] ?? 'stone'}>{verdict}</Badge>
                        </Link>
                      )}
                    </p>
                    <p className="text-sm text-stone-600">
                      {percent(p.percentBp)} off {name(p.serviceId)} · starts {clock(p.startTime)} to {clock(p.endTime)}, {weekdaysText(p.weekdays)} ·{' '}
                      {longDate(p.validFrom)} – {longDate(p.validTo)}
                    </p>
                  </div>
                  <div className="flex flex-wrap justify-end gap-2">
                    {finished && again !== p.id && (
                      <Button variant="secondary" className="h-8 px-3" onClick={() => open(null, p.id)}>Run again</Button>
                    )}
                    <Button variant="secondary" className="h-8 px-3" onClick={() => open(p.id, null)}>Edit</Button>
                  </div>
                </div>
              )}
              {again === p.id && (
                <div className="mt-3">
                  <PromoForm copyOf={p} onDone={() => setAgain(null)} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
