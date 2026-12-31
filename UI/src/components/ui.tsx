import type { ButtonHTMLAttributes, FormEvent, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import { BrandMark } from './Brand';

const BUTTON_VARIANTS = {
  primary: 'bg-teal-700 text-white hover:bg-teal-800 disabled:bg-teal-700/50',
  secondary: 'border border-stone-300 bg-white text-stone-800 hover:bg-stone-100 disabled:opacity-50',
  danger: 'border border-red-300 bg-white text-red-700 hover:bg-red-50 disabled:opacity-50',
  /** Solid red, for the one action that must not be missed: closing the day. */
  alarm: 'bg-red-600 text-white hover:bg-red-700 disabled:bg-red-600/50',
} as const;

export function Button({
  variant = 'primary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof BUTTON_VARIANTS }) {
  return (
    <button
      className={`inline-flex h-10 items-center justify-center rounded-md px-4 text-sm font-medium transition-colors max-sm:min-h-11 disabled:cursor-not-allowed ${BUTTON_VARIANTS[variant]} ${className}`}
      {...props}
    />
  );
}

/** `invalid` turns the label and its box red, after the API has rejected the field. */
export function Field({ label, hint, invalid, children }: { label: string; hint?: string; invalid?: boolean; children: ReactNode }) {
  return (
    <label className={`block ${invalid ? '[&_input]:border-red-500 [&_input]:ring-2 [&_input]:ring-red-500/20 [&_select]:border-red-500 [&_select]:ring-2 [&_select]:ring-red-500/20' : ''}`}>
      <span className={`mb-1 block text-sm font-medium ${invalid ? 'text-red-700' : 'text-stone-700'}`}>{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-stone-500">{hint}</span>}
    </label>
  );
}

/** Every box to type in or pick from: a clear border so it stands out from the page. */
export const CONTROL_LOOK =
  'rounded-md border border-stone-400 bg-white text-sm text-stone-900 shadow-sm outline-none placeholder:text-stone-400 disabled:bg-stone-100 disabled:text-stone-500 focus:border-teal-600 focus:ring-2 focus:ring-teal-600/20';
const has = (extra: string, prefix: string) => extra.split(/\s+/).some((c) => c.startsWith(prefix));

/** The box's look, then the caller's classes; a width, height or padding from the caller replaces the default. */
const control = (extra = '') => [CONTROL_LOOK, has(extra, 'w-') ? '' : 'w-full', has(extra, 'h-') ? '' : 'h-10', has(extra, 'px-') ? '' : 'px-3', extra].filter(Boolean).join(' ');
const widthOr = (extra: string) => (has(extra, 'w-') ? extra : `w-full ${extra}`);

export function Input({ className = '', ...props }: InputHTMLAttributes<HTMLInputElement>) {
  // Without a maximum, a date box takes a year of six digits.
  return <input className={control(className)} {...(props.type === 'date' ? { max: '9999-12-31' } : {})} {...props} />;
}

export function Select({ className = '', ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={control(className)} {...props} />;
}

/** A search box: a magnifying glass on the right says what it is for. */
export function SearchInput({ className = '', ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  return (
    <span className={`relative block ${widthOr(className)}`}>
      <input type="search" enterKeyHint="search" className={`${control('w-full')} pr-9 [&::-webkit-search-cancel-button]:hidden`} {...props} />
      <svg
        aria-hidden="true"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-stone-500"
      >
        <circle cx="8.5" cy="8.5" r="5.5" />
        <path d="m13 13 4 4" />
      </svg>
    </span>
  );
}

export function Alert({ tone = 'error', children }: { tone?: 'error' | 'success' | 'info'; children: ReactNode }) {
  const tones = {
    error: 'border-red-200 bg-red-50 text-red-800',
    success: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    info: 'border-sky-200 bg-sky-50 text-sky-800',
  };
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`rounded-md border px-3 py-2 text-sm ${tones[tone]}`}>
      {children}
    </div>
  );
}

export function Card({ title, actions, children }: { title?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-stone-200 bg-white">
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-stone-200 px-4 py-3 2xl:px-5">
          <h2 className="font-semibold text-stone-800">{title}</h2>
          {actions}
        </header>
      )}
      <div className="p-4 2xl:p-5">{children}</div>
    </section>
  );
}

export function Checkbox({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label className="inline-flex items-center gap-2 text-sm text-stone-700 max-sm:min-h-11">
      <input type="checkbox" className="h-4 w-4 shrink-0 rounded max-sm:h-5 max-sm:w-5 border-stone-300 accent-teal-700" {...props} />
      {label}
    </label>
  );
}

export function Badge({ tone = 'stone', children }: { tone?: 'stone' | 'teal' | 'amber' | 'red'; children: ReactNode }) {
  const tones = {
    stone: 'bg-stone-100 text-stone-600',
    teal: 'bg-teal-50 text-teal-800',
    amber: 'bg-amber-100 text-amber-800',
    red: 'bg-red-100 text-red-700',
  };
  return <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

/** A row of pills for switching between views of one page. */
export function PillTabs<T extends string>({ tabs, value, onChange }: { tabs: readonly (readonly [T, string])[]; value: T; onChange: (tab: T) => void }) {
  return (
    <div className="inline-flex flex-wrap gap-0.5 rounded-md border border-stone-300 bg-white p-0.5 text-sm">
      {tabs.map(([key, label]) => (
        <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)} className={`rounded px-3 py-1.5 max-sm:min-h-10 ${value === key ? 'bg-teal-700 text-white' : 'text-stone-700 hover:bg-stone-100'}`}>
          {label}
        </button>
      ))}
    </div>
  );
}

/**
 * Which report to show, on phones and tablets (while the menu is folded): a row of buttons takes too much
 * room there. What the chosen one shows is beside it, or under it on a phone.
 */
export function ReportPicker<T extends string>({ options, value, onChange }: { options: readonly { value: T; title: string; blurb: string }[]; value: T; onChange: (value: T) => void }) {
  return (
    <div className="flex w-full flex-col gap-1 sm:flex-row sm:items-center sm:gap-3 xl:hidden print:hidden">
      <Select aria-label="Report" className="w-full font-medium sm:w-64" value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.title}
          </option>
        ))}
      </Select>
      <p className="min-w-0 text-sm text-stone-500">{options.find((o) => o.value === value)?.blurb}</p>
    </div>
  );
}

/** A light panel for an inline add/edit form. */
export function FormPanel({ children, onSubmit }: { children: ReactNode; onSubmit: (e: FormEvent) => void }) {
  return (
    <form onSubmit={onSubmit} className="space-y-3 rounded-md border border-stone-200 bg-stone-50 p-4">
      {children}
    </form>
  );
}

export type Paging = { total: number; page: number; pages: number; pageSize: number };

/** "6–10 of 42 sales" with Previous and Next, under a paged list. */
export function Pager({ paging, one, many, onPage }: { paging: Paging; one: string; many: string; onPage: (page: number) => void }) {
  const { total, page, pages, pageSize } = paging;
  if (!total) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-stone-600">
      <span>
        {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total} {total === 1 ? one : many}
      </span>
      {pages > 1 && (
        <div className="flex items-center gap-2">
          <Button type="button" variant="secondary" className="h-8" disabled={page <= 1} onClick={() => onPage(page - 1)}>
            ‹ Previous
          </Button>
          <span>
            Page {page} of {pages}
          </span>
          <Button type="button" variant="secondary" className="h-8" disabled={page >= pages} onClick={() => onPage(page + 1)}>
            Next ›
          </Button>
        </div>
      )}
    </div>
  );
}

export const th = 'px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-stone-500';
export const td = 'px-3 py-2 align-top text-sm';

export function AuthShell({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-stone-100 px-4">
      <div className="w-full max-w-sm">
        <div className="mb-6">
          <BrandMark center stacked large />
        </div>
        <div className="rounded-xl border border-stone-200 bg-white p-8 shadow-sm">
          <h1 className="text-xl font-semibold text-stone-900">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-stone-500">{subtitle}</p>}
          <div className="mt-6">{children}</div>
        </div>
      </div>
    </main>
  );
}
