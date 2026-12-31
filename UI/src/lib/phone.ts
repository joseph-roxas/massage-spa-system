import { useSyncExternalStore } from 'react';

/** The same width as Tailwind's `sm`, where the phone layout ends. */
const query = () => window.matchMedia('(max-width: 639px)');

function subscribe(onChange: () => void) {
  const q = query();
  q.addEventListener('change', onChange);
  return () => q.removeEventListener('change', onChange);
}

/** Whether the window is phone-sized, for the few places where a phone gets another layout and not just other sizes. */
export const useIsPhone = () => useSyncExternalStore(subscribe, () => query().matches);
