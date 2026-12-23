import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { longDate } from './format';

export type StatutoryType = 'senior' | 'pwd';
export type RegularRule = { visits: number; days: number };

export type GuestListed = {
  id: string;
  name: string;
  phone: string | null;
  address: string | null;
  statutoryType: StatutoryType | null;
  /** The saved SC/PWD ID, showing its last four characters only. */
  statutoryIdMasked: string | null;
  /** An Unpaid Cancellation of a Home Service, until the Super Admin clears it. */
  unpaidFlagAt: string | null;
  unpaidFlagNote: string | null;
  visits: number;
  lastVisit: string | null;
  recentVisits: number;
  isRegular: boolean;
  avgDaysBetween: number | null;
};

export type GuestDetail = {
  guest: GuestListed & { statutoryIdNo: string | null; mergedInto: string | null };
  visits: { day: string; startedAt: string | null; serviceName: string; therapistName: string; roomName: string | null; amountDue: number; discountType: string }[];
  vouchers: { id: string; day: string; serviceName: string; qtyPaid: number; qtyFree: number; total: number; status: string }[];
};

export const STATUTORY_LABEL: Record<StatutoryType, string> = { senior: 'Senior Citizen', pwd: 'PWD' };

export const useGuests = (q: string, enabled = true) =>
  useQuery({
    queryKey: ['guests', 'list', q],
    queryFn: () => api<{ guests: GuestListed[]; rule: RegularRule }>(`/guests${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    enabled,
    placeholderData: (prev) => prev,
  });

export type GuestMatched = GuestListed & { same: { name: boolean; phone: boolean } };

/** Saved Guests with exactly this name or phone, who may be the same person. */
export const useGuestMatches = (name: string, phone: string, enabled: boolean) =>
  useQuery({
    queryKey: ['guests', 'matches', name, phone],
    queryFn: () => api<{ guests: GuestMatched[] }>(`/guests/matches?${new URLSearchParams({ name, phone })}`),
    enabled,
  });

export type DuplicatePage = { groups: (GuestListed & { createdAt: string })[][]; total: number; page: number; pages: number; pageSize: number };

/** Guest Records that may be the same person, for the Super Admin to merge or tell apart. */
export const useDuplicates = (page: number, enabled: boolean) =>
  useQuery({ queryKey: ['guests', 'duplicates', page], queryFn: () => api<DuplicatePage>(`/guests/duplicates?page=${page}`), enabled, placeholderData: (prev) => prev });

export type GuestSort = 'recent' | 'name_asc' | 'name_desc' | 'visits';
export type GuestFilter = { q: string; page: number; sort: GuestSort; type: '' | StatutoryType | 'statutory'; regulars: boolean };

/** The Guests page: 25 a page, sorted and filtered on the server. */
export const useGuestPage = (f: GuestFilter) =>
  useQuery({
    queryKey: ['guests', 'page', f],
    queryFn: () => {
      const p = new URLSearchParams({ page: String(f.page), sort: f.sort });
      if (f.q) p.set('q', f.q);
      if (f.type) p.set('type', f.type);
      if (f.regulars) p.set('regulars', '1');
      return api<{ guests: GuestListed[]; rule: RegularRule; total: number; page: number; pages: number; pageSize: number }>(`/guests?${p}`);
    },
    placeholderData: (prev) => prev,
  });

export const useGuest = (id: string | null | undefined) =>
  useQuery({ queryKey: ['guests', 'one', id], queryFn: () => api<GuestDetail>(`/guests/${id}`), enabled: !!id });

export function useGuestAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: { path: string; body?: unknown; method?: string }) => api<{ id?: string; guestId?: string | null }>(req.path, { method: req.method ?? 'POST', body: req.body ?? {} }),
    onSettled: () => {
      for (const key of ['guests', 'front-desk', 'settings']) qc.invalidateQueries({ queryKey: [key] });
    },
  });
}

/** When a Guest last came, e.g. "last visit Dec 3, 2026 · 4 visits". */
export const lastVisitLabel = (g: Pick<GuestListed, 'visits' | 'lastVisit'>) => (g.lastVisit ? `last visit ${longDate(g.lastVisit)} · ${g.visits} ${g.visits === 1 ? 'visit' : 'visits'}` : 'no visits yet');

/** Visits in words, e.g. "Regular · 5 visits". */
export function visitsLabel(g: Pick<GuestListed, 'visits' | 'isRegular'>): string {
  const visits = g.visits === 0 ? 'first visit' : `${g.visits} ${g.visits === 1 ? 'visit' : 'visits'}`;
  return g.isRegular ? `Regular · ${visits}` : visits;
}
