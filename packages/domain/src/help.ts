import type { Role } from './permissions';

/** One Help guide: a situation and the steps to handle it, for the roles it is written for. */
export type HelpGuide = {
  id: string;
  /** The situation the guide belongs under, e.g. "Daily routine". */
  topic: string;
  title: string;
  roles: readonly Role[];
  steps: readonly string[];
  /** Optional lines after the steps: rules to remember, or why. */
  notes?: readonly string[];
};

const words = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}₱]+/gu, ' ')
    .split(' ')
    .filter(Boolean);

/**
 * The guides one role sees, filtered by a search: every word typed must appear somewhere in the guide's
 * topic, title, steps or notes (any order, case ignored; a word may be the start of a longer one,
 * so "hand" finds "handover"). An empty search returns all of the role's guides, in their order.
 */
export function findGuides(guides: readonly HelpGuide[], role: Role, query: string): HelpGuide[] {
  const wanted = words(query);
  return guides.filter((g) => {
    if (!g.roles.includes(role)) return false;
    if (!wanted.length) return true;
    const text = words([g.topic, g.title, ...g.steps, ...(g.notes ?? [])].join(' '));
    return wanted.every((w) => text.some((t) => t.startsWith(w)));
  });
}
