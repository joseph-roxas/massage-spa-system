import { useEffect, useRef, type ReactNode } from 'react';

/** A window over the page; on a phone it fills the screen, with its title and buttons always in view. */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  // Close on a backdrop click only if the press started there too: a slow tap on a button
  // whose dialog shrinks before release must not close it.
  const pressedBackdrop = useRef(false);

  return (
    <div
      className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto overscroll-contain bg-stone-900/50 sm:p-4 sm:pt-16"
      onPointerDown={(e) => (pressedBackdrop.current = e.target === e.currentTarget)}
      onClick={(e) => e.target === e.currentTarget && pressedBackdrop.current && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="min-h-dvh w-full bg-white text-stone-900 shadow-xl sm:min-h-0 sm:max-w-xl sm:rounded-xl"
      >
        <header className="flex items-center justify-between gap-3 border-b border-stone-200 bg-white px-4 py-1 max-sm:sticky max-sm:top-0 max-sm:z-10 sm:rounded-t-xl sm:px-6 sm:py-4">
          <h2 className="min-w-0 text-lg font-semibold">{title}</h2>
          <button type="button" aria-label="Close" className="shrink-0 text-stone-400 hover:text-stone-700 max-sm:-mr-2 max-sm:h-11 max-sm:w-11 max-sm:text-stone-600" onClick={onClose}>
            ✕
          </button>
        </header>
        <div className="p-4 sm:p-6">{children}</div>
      </div>
    </div>
  );
}
