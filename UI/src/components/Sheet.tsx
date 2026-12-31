import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** A panel that slides up from the bottom of a phone with the actions for one thing. */
export function Sheet({ title, sub, onClose, children }: { title: string; sub?: ReactNode; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-40 flex items-end bg-stone-900/50 print:hidden" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className="max-h-[85dvh] w-full overflow-y-auto overscroll-contain rounded-t-2xl bg-white p-4 text-stone-900">
        <h2 className="text-xl font-bold">{title}</h2>
        {sub && <p className="text-sm text-stone-600">{sub}</p>}
        <div className="mt-3 flex flex-col gap-2 [&>*]:min-h-12 [&>*]:w-full [&>*]:text-base">
          {children}
          <button type="button" className="font-medium text-stone-500" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
