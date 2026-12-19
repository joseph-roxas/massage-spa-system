import { Link } from 'react-router';
import { Card } from '../../components/ui';

/** Pages used once to set the system up, kept out of the menu but still open for a correction. */
const HIDDEN_PAGES = [
  { to: '/admin/catch-up', label: 'Nov 2–8 entry', about: 'Sales, time records, expenses and cash advances for Nov 2–8, typed in from the paper records.' },
  { to: '/admin/go-live', label: 'Go-live', about: 'The checklist for the first day of real sales, and the starting count of sales cash in the shop.' },
  { to: '/admin/backfill', label: 'This year’s records', about: 'Daily totals and payslips from before go-live, uploaded from the spreadsheets.' },
];

export function HiddenPagesSettings() {
  return (
    <Card title="Hidden pages">
      <p className="mb-4 text-sm text-stone-600">These pages were for setting the system up, so they are no longer in the menu. Open one here if something on it needs fixing.</p>
      <ul className="divide-y divide-stone-100">
        {HIDDEN_PAGES.map((p) => (
          <li key={p.to} className="py-3">
            <Link to={p.to} className="font-medium text-teal-800 underline underline-offset-2 hover:text-teal-900">
              {p.label}
            </Link>
            <p className="text-sm text-stone-500">{p.about}</p>
          </li>
        ))}
      </ul>
    </Card>
  );
}
