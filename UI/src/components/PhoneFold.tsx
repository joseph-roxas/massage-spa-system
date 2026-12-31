import type { ReactNode } from 'react';
import { useIsPhone } from '../lib/phone';

/** Explanations and details: folded under one line on a phone, shown in full on anything wider. */
export function PhoneFold({ title, children }: { title: string; children: ReactNode }) {
  if (!useIsPhone()) return <>{children}</>;
  return (
    <details className="group mt-2 rounded-lg border border-stone-200 bg-white">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-3 text-sm font-medium text-stone-700 [&::-webkit-details-marker]:hidden">
        {title}
        <span aria-hidden="true" className="text-lg text-stone-400 transition-transform group-open:rotate-90">
          ›
        </span>
      </summary>
      <div className="px-3 pb-3">{children}</div>
    </details>
  );
}
