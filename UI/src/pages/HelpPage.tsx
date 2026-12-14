import { useState } from 'react';
import { findGuides } from '@spa/domain';
import { SearchInput } from '../components/ui';
import { useCurrentUser } from '../lib/auth';
import { GUIDES, TOPICS } from './help/guides';

/** Step-by-step guides for the signed-in role, grouped by situation, with a search over their words. */
export function HelpPage() {
  const { data: user } = useCurrentUser();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());
  if (!user) return null;
  const found = findGuides(GUIDES, user.role, query);
  const searching = query.trim().length > 0;
  const toggle = (id: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Help</h1>
        <p className="text-sm text-stone-600">How to handle each situation, step by step. Type a few words to find a guide.</p>
      </div>
      <SearchInput className="w-full max-w-md" placeholder="Search, e.g. handover, GCash, clock out" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search the guides" />
      {found.length === 0 && <p className="text-sm text-stone-500">No guide matches “{query.trim()}”. Try fewer or other words.</p>}
      {TOPICS.map((topic) => {
        const guides = found.filter((g) => g.topic === topic);
        if (!guides.length) return null;
        return (
          <section key={topic} className="space-y-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-teal-700">{topic}</h2>
            <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200 bg-white">
              {guides.map((g) => {
                const shown = searching || open.has(g.id);
                return (
                  <li key={g.id}>
                    <button type="button" aria-expanded={shown} onClick={() => toggle(g.id)} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left font-medium hover:bg-stone-50">
                      {g.title}
                      <span aria-hidden="true" className="text-stone-400">
                        {shown ? '−' : '+'}
                      </span>
                    </button>
                    {shown && (
                      <div className="space-y-2 px-4 pb-4 text-sm">
                        <ol className="list-decimal space-y-1 pl-5">
                          {g.steps.map((s) => (
                            <li key={s}>{s}</li>
                          ))}
                        </ol>
                        {g.notes && (
                          <ul className="space-y-1 rounded-md bg-amber-50 p-3 text-amber-950">
                            {g.notes.map((n) => (
                              <li key={n}>{n}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
