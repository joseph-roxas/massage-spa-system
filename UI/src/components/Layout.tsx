import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { ApiError } from '../lib/api';
import { DefaultAvatar } from './Avatar';
import { BrandMark } from './Brand';
import { can, menuFor, phoneShortcutsFor, type Capability } from '@spa/domain';
import { ROLE_LABELS, useCurrentUser, useLogout } from '../lib/auth';
import { useAttention } from '../lib/attention';

export function RequireAuth({ children }: { children: ReactNode }) {
  const { data: user, isPending } = useCurrentUser();
  const location = useLocation();
  if (isPending) return <p className="p-10 text-stone-500">Loading…</p>;
  if (!user) return <Navigate to="/login" replace />;
  if (user.mustChangePassword && location.pathname !== '/change-password') {
    return <Navigate to="/change-password" replace />;
  }
  return <>{children}</>;
}

export function RequireCapability({ capability, children }: { capability: Capability; children: ReactNode }) {
  const { data: user } = useCurrentUser();
  if (!can(user?.role, capability)) return <Navigate to="/" replace />;
  return <>{children}</>;
}

export function Layout() {
  const { data: user } = useCurrentUser();
  const attention = useAttention(can(user?.role, 'settings.manage'));
  const waiting = attention.data?.items.length ?? 0;
  const urgent = attention.data?.items.some((i) => i.tone === 'urgent') ?? false;
  const logout = useLogout();
  const navigate = useNavigate();
  // Below 1280px the menu folds into a top bar; this opens it over the page.
  // Remembered with the page it was opened on, so going anywhere closes it.
  const location = useLocation();
  const [openOn, setOpenOn] = useState<string | null>(null);
  const menuOpen = openOn === location.key;
  const setMenuOpen = (open: boolean) => setOpenOn(open ? location.key : null);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpenOn(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen]);
  if (!user) return null;
  const shortcuts = phoneShortcutsFor(user.role);
  const isShortcut = (to: string) => shortcuts.some((s) => s.to === to);
  const dayOpen = logout.error instanceof ApiError && logout.error.code === 'day_open';
  const badge = waiting > 0 && (
    <span title="Needs attention" className={`rounded-full px-2 text-xs font-semibold text-white ${urgent ? 'bg-red-600' : 'bg-amber-500'}`}>
      {waiting}
    </span>
  );

  return (
    <div className="min-h-screen bg-stone-100 text-stone-800 xl:flex">
      <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-stone-200 bg-white px-4 py-2 xl:hidden print:hidden">
        <div className="min-w-0">
          <BrandMark />
        </div>
        <button
          type="button"
          aria-expanded={menuOpen}
          aria-controls="main-menu"
          className="flex shrink-0 items-center gap-2 rounded-md border border-stone-300 px-3 py-2 text-sm font-medium text-stone-700 hover:bg-stone-100 max-sm:min-h-11"
          onClick={() => setMenuOpen(true)}
        >
          <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M3 5h14M3 10h14M3 15h14" />
          </svg>
          Menu
          {badge}
        </button>
      </header>
      {menuOpen && <div className="fixed inset-0 z-40 bg-stone-900/40 xl:hidden print:hidden" onClick={() => setMenuOpen(false)} />}
      <aside
        id="main-menu"
        className={`fixed inset-y-0 left-0 z-50 flex h-dvh w-full flex-col border-r border-stone-200 bg-white shadow-xl transition-transform duration-200 sm:w-64 xl:sticky xl:top-0 xl:z-auto xl:w-60 xl:shrink-0 xl:translate-x-0 xl:shadow-none print:hidden ${
          menuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-start justify-between gap-2 px-5 py-3 sm:py-5">
          <BrandMark stacked />
          <button
            type="button"
            aria-label="Close menu"
            className="-mr-2 flex h-11 w-11 items-center justify-center rounded-md text-stone-500 hover:bg-stone-100 xl:hidden"
            onClick={() => setMenuOpen(false)}
          >
            <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M5 5l10 10M15 5L5 15" />
            </svg>
          </button>
        </div>
        <nav className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3">
          <div className="grid grid-cols-2 gap-2 pb-2 sm:hidden">
            {shortcuts.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                className={({ isActive }) => `flex min-h-14 items-center rounded-lg px-4 text-base font-semibold ${isActive ? 'bg-teal-700 text-white' : 'border border-teal-700/30 bg-teal-50 text-teal-900'}`}
              >
                {n.label}
              </NavLink>
            ))}
          </div>
          {menuFor(user.role).map((group, gi) => (
            <div key={group.heading ?? `group-${gi}`} className={gi > 0 ? (group.heading ? 'pt-3' : 'mt-3 border-t border-stone-100 pt-3') : ''}>
              {group.heading && <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-stone-400">{group.heading}</p>}
              <div className="grid grid-cols-2 gap-x-2 sm:block sm:space-y-0.5">
                {group.items.map((n) => (
                  <NavLink
                    key={n.to}
                    to={n.to}
                    end={n.to === '/'}
                    className={({ isActive }) =>
                      `${isShortcut(n.to) ? 'max-sm:hidden ' : ''}block rounded-md px-3 py-1.5 text-sm font-medium max-sm:py-3 max-sm:text-base ${isActive ? 'bg-teal-50 text-teal-800' : 'text-stone-600 hover:bg-stone-100'}`
                    }
                  >
                    <span className="flex items-center justify-between">
                      {n.label}
                      {n.to === '/' && badge}
                    </span>
                  </NavLink>
                ))}
              </div>
            </div>
          ))}
        </nav>
        {/* Always in view: only the list of pages above scrolls. */}
        <div className="shrink-0 border-t border-stone-200 p-4">
          <div className="flex items-center gap-3">
            <DefaultAvatar />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">
                {user.firstName} {user.lastName}
              </p>
              <p className="text-xs text-stone-500">
                {ROLE_LABELS[user.role]}
                {user.actingAs && ` · ${user.actingAs.displayName} relieving`}
              </p>
            </div>
          </div>
          <div className="mt-3 flex gap-3 text-xs">
            <NavLink to="/change-password" className="text-stone-600 hover:underline max-sm:py-2 max-sm:text-sm">
              Change password
            </NavLink>
            <button type="button" className="text-stone-600 hover:underline max-sm:py-2 max-sm:text-sm" onClick={() => logout.mutate()}>
              Log out
            </button>
          </div>
          {logout.error && (
            <div className="mt-3 rounded-md bg-amber-50 p-2 text-xs text-amber-900">
              <p>{logout.error.message}</p>
              {dayOpen && (
                <div className="mt-2 flex flex-wrap gap-3">
                  <button
                    type="button"
                    className="font-medium underline"
                    onClick={() => {
                      logout.reset();
                      navigate('/?close=1');
                    }}
                  >
                    Go to Day Close
                  </button>
                  <button type="button" className="font-medium text-red-700 underline" onClick={() => logout.mutate(true)}>
                    Log out anyway
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
      <main className="min-w-0 flex-1 p-4 2xl:p-8 print:p-0">
        {/* Grows past the window only when a page truly can't fit, so the whole page scrolls sideways, never a box inside it. A phone keeps to its own width. */}
        <div className="sm:min-w-fit">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
