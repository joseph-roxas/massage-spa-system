import type { IsoDate } from './calendar';

/** A Guest is a Regular after `visits` Visits within the last `days` days. */
export type RegularRule = { visits: number; days: number };

export const DEFAULT_REGULAR_RULE: RegularRule = { visits: 3, days: 90 };

export type VisitStats = {
  visits: number;
  lastVisit: IsoDate | null;
  /** Visits inside the Regular window. */
  recentVisits: number;
  isRegular: boolean;
  /** Average days from one Visit to the next; null with fewer than two Visits. */
  avgDaysBetween: number | null;
};

const dayNumber = (d: IsoDate) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;

/**
 * What a Guest's Visits say about them. `visitDays` are the Business Days with a
 * checked-out Booking; repeats are one Visit.
 */
export function visitStats(visitDays: readonly IsoDate[], today: IsoDate, rule: RegularRule): VisitStats {
  const days = [...new Set(visitDays)].sort();
  const since = dayNumber(today) - rule.days;
  const recentVisits = days.filter((d) => dayNumber(d) > since).length;
  const span = days.length > 1 ? dayNumber(days.at(-1)!) - dayNumber(days[0]!) : null;
  return {
    visits: days.length,
    lastVisit: days.at(-1) ?? null,
    recentVisits,
    isRegular: recentVisits >= rule.visits,
    avgDaysBetween: span === null ? null : Math.round((span / (days.length - 1)) * 10) / 10,
  };
}

/** A saved SC/PWD ID shown only by its last four characters. */
export function maskId(id: string | null): string | null {
  if (!id) return null;
  const tail = id.replace(/\s+/g, '').slice(-4);
  return `••••${tail}`;
}

export type GuestIdentity = { name: string | null; phone: string | null };

/** A name as compared with another: capitals, accents and extra spaces do not count. */
const nameKey = (name: string | null) =>
  (name ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();

/** A phone number as compared with another: 0917…, 917… and +63 917… are the same. Null when too short to tell anyone apart. */
export function phoneKey(phone: string | null): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  const local = digits.replace(digits.length >= 11 ? /^(?:0063|63|0)/ : /^0/, '');
  return local.length >= 7 ? local : null;
}

/** Whether two Guests may be the same person, and why; null when neither name nor phone matches. */
export function guestMatch(a: GuestIdentity, b: GuestIdentity): { name: boolean; phone: boolean } | null {
  const name = nameKey(a.name) !== '' && nameKey(a.name) === nameKey(b.name);
  const phone = phoneKey(a.phone) !== null && phoneKey(a.phone) === phoneKey(b.phone);
  return name || phone ? { name, phone } : null;
}

/** One key for a pair of Guest Records, whichever comes first. */
export const guestPair = (a: string, b: string): [string, string] => (a < b ? [a, b] : [b, a]);

/**
 * Guest Records that may be the same person: linked by the same name or phone, less the
 * pairs already said to be different people. Groups of two or more, in the order given.
 */
export function duplicateGroups<G extends GuestIdentity & { id: string }>(records: readonly G[], notSame: readonly (readonly [string, string])[]): G[][] {
  const apart = new Set(notSame.map(([a, b]) => guestPair(a, b).join('|')));
  const parent = new Map(records.map((g) => [g.id, g.id]));
  const root = (id: string): string => {
    let at = id;
    while (parent.get(at) !== at) at = parent.get(at)!;
    parent.set(id, at);
    return at;
  };
  const alike = new Map<string, G[]>();
  for (const g of records) {
    const phone = phoneKey(g.phone);
    for (const key of [nameKey(g.name) && `name:${nameKey(g.name)}`, phone && `phone:${phone}`]) if (key) alike.set(key, [...(alike.get(key) ?? []), g]);
  }
  for (const same of alike.values())
    for (const [i, a] of same.entries()) for (const b of same.slice(i + 1)) if (!apart.has(guestPair(a.id, b.id).join('|'))) parent.set(root(b.id), root(a.id));
  const groups = new Map<string, G[]>();
  for (const g of records) groups.set(root(g.id), [...(groups.get(root(g.id)) ?? []), g]);
  return [...groups.values()].filter((g) => g.length > 1);
}
