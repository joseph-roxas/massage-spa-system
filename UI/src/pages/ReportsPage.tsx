import { Navigate, useSearchParams } from 'react-router';
import { businessDayOf, choosesReportDates, reportsFor, type ReportName } from '@spa/domain';
import { ReportPicker } from '../components/ui';
import { useCurrentUser } from '../lib/auth';
import { REPORT_HOMES, REPORT_LABELS } from '../lib/reports';
import { ReportView } from './reports/ReportView';

export function ReportsPage() {
  const { data: me } = useCurrentUser();
  const [params, setParams] = useSearchParams();
  const runs = me ? reportsFor(me.role) : [];
  const allowed = runs.filter((r) => !REPORT_HOMES[r]);
  const asked = params.get('r') as ReportName;

  // Older links to a report that now lives on another page keep working, dates and filters included.
  const home = runs.includes(asked) ? REPORT_HOMES[asked] : undefined;
  if (home) {
    const rest = new URLSearchParams(params);
    rest.delete('r');
    for (const [k, v] of Object.entries(home.params)) rest.set(k, v);
    return <Navigate to={`${home.path}?${rest}`} replace />;
  }
  if (!me) return null;

  const name = allowed.includes(asked) ? asked : (allowed[0] ?? 'daily-sales');
  const pick = (r: ReportName) => {
    const today = businessDayOf(new Date());
    const next = new URLSearchParams(params);
    next.set('r', r);
    if (r === 'therapist-detail') {
      next.set('from', today);
      next.set('to', today);
    } else if (r === 'service-times' && me.role !== 'super_admin') {
      // The desk's other reports are often on one day, which says little about busy hours.
      next.delete('from');
      next.delete('to');
    }
    setParams(next);
  };

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Reports</h1>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 2xl:grid-cols-[14rem_minmax(0,1fr)]">
        {/* A dropdown while the menu is folded, then a row of buttons, then a side list. */}
        <div className="space-y-1 xl:hidden">
          <ReportPicker options={allowed.map((r) => ({ value: r, ...REPORT_LABELS[r] }))} value={name} onChange={pick} />
          {!choosesReportDates(me.role, name) && <p className="text-xs text-stone-500">Today’s figures. Services by time of day can show other dates.</p>}
        </div>
        <nav className="hidden flex-wrap gap-2 xl:flex 2xl:block 2xl:space-y-1">
          {allowed.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => pick(r)}
              title={REPORT_LABELS[r].blurb}
              className={`block rounded-md border px-3 py-2 text-left text-sm 2xl:w-full 2xl:border-0 ${
                r === name ? 'border-teal-700 bg-teal-700 text-white' : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100 2xl:bg-transparent'
              }`}
            >
              <span className="block font-medium">{REPORT_LABELS[r].title}</span>
              <span className={`hidden text-xs 2xl:block ${r === name ? 'text-teal-50' : 'text-stone-500'}`}>{REPORT_LABELS[r].blurb}</span>
            </button>
          ))}
          {!choosesReportDates(me.role, name) && <p className="basis-full px-3 pt-2 text-xs text-stone-500">Today’s figures. Services by time of day can show other dates.</p>}
        </nav>
        <ReportView key={name} name={name} keep={{ r: name }} />
      </div>
    </div>
  );
}
