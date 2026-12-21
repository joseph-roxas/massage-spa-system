import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { payrollProgress } from '@spa/domain';
import { api } from './api';

export type CashTransfer = {
  id: string;
  /** `home_fare`: Home Service fare given out (positive) or brought back with the Commute paid in cash (negative). */
  kind: 'opening' | 'payroll' | 'petty_topup' | 'handover' | 'home_fare';
  amount: number;
  businessDay: string;
  payrollId: string | null;
  note: string | null;
  createdAt: string;
  createdByName?: string | null;
  /** A payroll payment: who it went to and the Pay Week it was for. */
  paidToName?: string | null;
  payWeekStart?: string | null;
  /** In the history: its Business Day is closed. */
  dayClosed?: boolean;
  receivedAmount: number | null;
  receivedOn: string | null;
  receivedByName: string | null;
  receiveNote: string | null;
  confirmedAt: string | null;
  confirmedByName?: string | null;
};

export const TRANSFER_LABELS: Record<CashTransfer['kind'], string> = {
  opening: 'Opening count',
  payroll: 'Payroll paid',
  petty_topup: 'Petty cash top-up',
  handover: 'Handed to owner',
  home_fare: 'Home service fare',
};

export type CashSummary = {
  day: string;
  salesCash: number;
  pettyCash: number;
  /** What petty cash was used for since the last Top-up; the items and `notRefilled` add up to what it is short of ₱800. */
  pettyUsed: { lastTopUp: { day: string; amount: number } | null; items: { id: string; day: string; purpose: string; amount: number }[]; total: number; notRefilled: number };
  /** Saturday only: what brings petty cash back to ₱800. */
  topUpDue: number;
  reminder: 'hold' | 'hand_over' | 'none';
  /** When the Cash Handover became due. */
  dueSince: string | null;
  /** Logged in as the Reliever: hand over all Sales Cash at the end of the Relief Shift. */
  relief: boolean;
  /** The Therapists' last finished Pay Week (Monday to Sunday) and whether all of it is paid. */
  payWeek: { start: string; end: string };
  payrollReleased: boolean;
  /** Whether this login may see the Therapists' net pay. */
  seesPay: boolean;
  /** How far that week's Payroll is, in net pay; null before it is generated. */
  payProgress: ReturnType<typeof payrollProgress>;
  /** The Receptionist's last finished Pay Week (Sunday to Saturday) and whether it is fully paid. */
  receptionistPayWeek: { start: string; end: string };
  receptionistPaid: boolean;
  laundryPaid: boolean;
  lastHandover: CashTransfer | null;
  /** How the Sales Cash built up since the last handover; the parts add up to salesCash. */
  sinceHandover: { days: { day: string; cash: number }[]; paidOut: number; homeFare: number; countDifference: number; carried: number } | null;
  waiting: CashTransfer[];
};

export const useCashSummary = () => useQuery({ queryKey: ['cash', 'summary'], queryFn: () => api<CashSummary>('/cash/summary') });

export const useCashTransfers = (from: string, to: string) =>
  useQuery({
    queryKey: ['cash', 'transfers', from, to],
    queryFn: () => api<{ transfers: CashTransfer[] }>(`/cash/transfers?from=${from}&to=${to}`),
    placeholderData: (prev) => prev,
  });

/** Any cash write; refreshes the summary, history and Day Close. */
export function useCashAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: { path: string; body?: unknown; method?: string }) => api<{ id?: string }>(req.path, { method: req.method ?? 'POST', body: req.body ?? {} }),
    onSettled: () => {
      for (const key of ['cash', 'cash-outs', 'close-preview', 'front-desk', 'attention', 'day-detail', 'reports', 'dashboard']) qc.invalidateQueries({ queryKey: [key] });
    },
  });
}
