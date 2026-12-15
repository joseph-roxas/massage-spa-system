import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

export type LeaveKind = 'paid' | 'unpaid';
export type LeaveStatus = 'pending' | 'approved' | 'declined' | 'cancelled';

export type LeaveRequest = {
  id: string;
  staffId: string;
  day: string;
  kind: LeaveKind;
  status: LeaveStatus;
  reason: string;
  /** Approved paid leave: the Pay Week whose payroll pays it. */
  payWeekStart: string | null;
  /** That payroll is approved, so the leave can no longer be cancelled. */
  paid: boolean;
  filedAt: string;
  decidedAt: string | null;
  decisionNote: string | null;
};

/** `paidOut`, `earned` and `unused` are hundredths of a day: 248 is 2.48 days. */
export type LeaveYear = {
  year: number;
  allowance: number;
  approved: number;
  pending: number;
  left: number;
  paidOut: number;
  due: { reason: 'year_end' | 'left' | 'role_change'; until: string; earned: number; unused: number; dailyRate: number; amount: number } | null;
};

export type MyLeave = {
  staff: { displayName: string } | null;
  canFile: boolean;
  limits: { from: string; to: string; paidFrom: string };
  years: LeaveYear[];
  requests: LeaveRequest[];
};

export type AllLeave = {
  paidFrom: string;
  people: { staffId: string; displayName: string; receptionist: boolean; years: LeaveYear[] }[];
  requests: (LeaveRequest & { displayName: string })[];
  payouts: { id: string; displayName: string; year: number; earned: number; unused: number; dailyRate: number; amount: number; weekStart: string; paid: boolean }[];
};

export const LEAVE_KIND_LABELS: Record<LeaveKind, string> = { paid: 'Paid', unpaid: 'Unpaid' };
export const LEAVE_STATUS_LABELS: Record<LeaveStatus, string> = { pending: 'Waiting for approval', approved: 'Approved', declined: 'Declined', cancelled: 'Cancelled' };
export const LEAVE_STATUS_TONE = { pending: 'amber', approved: 'teal', declined: 'red', cancelled: 'stone' } as const;

export const useMyLeave = () => useQuery({ queryKey: ['leave', 'mine'], queryFn: () => api<MyLeave>('/me/leave') });
export const useAllLeave = () => useQuery({ queryKey: ['leave', 'all'], queryFn: () => api<AllLeave>('/leave') });

/** Files, decides or pays out leave. `warning`: saved, but a draft payroll could not be worked out again. */
export function useLeaveAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: { path: string; body?: unknown; method?: string }) =>
      api<{ weekStart?: string; warning?: { message: string } | null }>(req.path, { method: req.method ?? 'POST', body: req.body ?? {} }),
    onSettled: () => {
      for (const key of ['leave', 'attention', 'payroll', 'cash-advances', 'bonuses']) qc.invalidateQueries({ queryKey: [key] });
    },
  });
}
