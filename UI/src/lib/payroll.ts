import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

/** `reliever`: an Outside Reliever on long cover, paid weekly. */
export type PayrollKind = 'therapist' | 'receptionist' | 'reliever';
export type PayrollStatus = 'draft' | 'approved' | 'released';
export type PayWeek = { start: string; end: string };

export const STATUS_LABELS: Record<PayrollStatus, string> = { draft: 'Draft', approved: 'Approved', released: 'Released' };
export const STATUS_TONE = { draft: 'amber', approved: 'teal', released: 'stone' } as const;

export type Payroll = {
  id: string;
  weekStart: string;
  staffId: string;
  kind: PayrollKind;
  status: PayrollStatus;
  gross: number;
  govSss: number;
  govPhic: number;
  govPagibig: number;
  caDeduction: number;
  govDeferred: number;
  govCollected: number;
  govOverride: number | null;
  govAgreed: boolean;
  /** Therapists: what they still owe the shop, this Payroll included. */
  deferredOwed: { total: number; weeks: { weekStart: string; number: number; amount: number }[] } | null;
  commissionBefore: number;
  net: number;
  basic: number;
  displayName: string;
  fullName: string;
  therapistClass: 'regular' | 'lmt' | null;
  generatedAt: string;
  approvedAt: string | null;
  releasedAt: string | null;
  adjustments: Adjustment[];
  lines: PayLines;
  /** The Government Deduction Refund this Payroll carries (ADR 0010). */
  refund?: Refund | null;
  /** Net pay handed over so far, part by part; Released once it reaches net pay. */
  paid: number;
  releases: { id: string; amount: number; businessDay: string; fromShopCash: boolean; createdAt: string }[];
};

/** By agency, signed; `applied` came off Deferred Deductions and `cash` is paid as an Adjustment. */
export type Refund = { weekStart: string | null; bonusYear: number | null; note: string | null; sss: number; phic: number; pagibig: number; total: number; applied: number; cash: number; adjustmentId: string | null };

/** The reason is sent to the Super Admin only. */
export type Adjustment = { id: string; label: string; amount: number; reason?: string; /** Unused Service Incentive Leave, taken off on the Leave page only. */ unusedLeave?: boolean };

export type EarningKey = 'commission' | 'commissionBefore' | 'holidayExtra' | 'reliefPay' | 'basic' | 'paidLeave' | 'restDayPremium' | 'holidayPremium' | 'holidayUnworked' | 'overtime' | 'adjustments';
export type DeductionKey = 'late' | 'undertime' | 'sss' | 'phic' | 'pagibig' | 'deferred' | 'ca';
export type PayLines = {
  earnings: Record<EarningKey, number>;
  deductions: Record<DeductionKey, number>;
  totalEarned: number;
  totalDeductions: number;
  daysPresent: number;
};

/** Which lines each kind of Payroll shows, in Payslip order. */
export const EARNING_LINES: Record<PayrollKind, [EarningKey, string][]> = {
  therapist: [
    ['commission', 'Commission'],
    ['commissionBefore', 'Commission before go-live'],
    ['holidayExtra', 'Holiday Commission (extra)'],
    ['reliefPay', 'Relief pay (front desk)'],
    ['adjustments', 'Adjustments'],
  ],
  receptionist: [
    ['basic', 'Basic pay'],
    ['paidLeave', 'Paid leave'],
    ['restDayPremium', 'Rest Day premium'],
    ['holidayPremium', 'Holiday premium (worked)'],
    ['holidayUnworked', 'Holiday pay (not worked)'],
    ['overtime', 'Overtime'],
    ['reliefPay', 'Relief pay (front desk)'],
    ['adjustments', 'Adjustments'],
  ],
  reliever: [
    ['basic', 'Basic pay (Minimum Wage Rate)'],
    ['holidayPremium', 'Holiday premium (worked)'],
    ['overtime', 'Overtime'],
    ['adjustments', 'Adjustments'],
  ],
};
export const DEDUCTION_LINES: Record<PayrollKind, [DeductionKey, string][]> = {
  therapist: [
    ['sss', 'SSS'],
    ['phic', 'PhilHealth'],
    ['pagibig', 'Pag-IBIG'],
    ['deferred', 'Deferred Deductions'],
    ['ca', 'Cash Advance'],
  ],
  receptionist: [
    ['late', 'Late'],
    ['undertime', 'Undertime'],
    ['sss', 'SSS'],
    ['phic', 'PhilHealth'],
    ['pagibig', 'Pag-IBIG'],
    ['ca', 'Cash Advance'],
  ],
  reliever: [
    ['late', 'Late'],
    ['undertime', 'Undertime'],
  ],
};

/** `relief`: how a Relief Shift's pay was worked out, on Payrolls generated since it was kept. */
export type TherapistDay = { date: string; services: number; commission: number; holidayExtra?: number; reliefPay?: number; relief?: ReceptionistDay };
export type DayKind = 'ordinary' | 'restDay' | 'special' | 'specialOnRestDay' | 'regular' | 'regularOnRestDay';
export type ReceptionistDay = {
  date: string;
  kind: DayKind;
  worked: boolean;
  lateMin: number;
  undertimeMin: number;
  overtimeMin: number;
  paidMin: number;
  basic: number;
  dayPay: number;
  overtimePay: number;
  holidayPay: number;
  total: number;
  /** Missing on Payrolls made before Payslip lines. */
  dailyRate?: number;
  /** The Super Admin chose not to pay the day: the reason. */
  notPaid?: string;
  /** A day of approved paid leave: what it pays. */
  leavePay?: number;
  /** A Relief Shift from the earlier role that its Payroll left out: what it pays, and how. */
  reliefPay?: number;
  relief?: ReceptionistDay;
};

/** Why a Receptionist's day pays nothing when they held another role that day; it can't be marked paid. */
export const OTHER_ROLE = 'Another role on this day';

export const DAY_KIND_LABELS: Record<DayKind, string> = {
  ordinary: 'Ordinary',
  restDay: 'Rest Day',
  special: 'Special Holiday',
  specialOnRestDay: 'Special Holiday on Rest Day',
  regular: 'Regular Holiday',
  regularOnRestDay: 'Regular Holiday on Rest Day',
};

export type CashAdvance = { id: string; amount: number; businessDay: string; againstWeekStart: string | null; overrideBy: string | null; note: string | null; createdAt: string; cashOutId: string | null };

export type Balance = {
  staffId: string;
  displayName: string;
  kind: PayrollKind;
  balance: number;
  /** False once they have left; listed only while they still owe. */
  active: boolean;
  /** Therapist: only open while last week's payroll is generated and still a draft. */
  cap?: { week: PayWeek; net: number; taken: number; cap: number; open: boolean; reason: 'not_generated' | 'approved' | null; nextWeek: string | null; nextFrom: string | null };
  /** Therapist: an approved payroll not yet fully released; no Cash Advance until it is. */
  unreleased?: { payrollId: string; weekStart: string; left: number } | null;
  /** Receptionist: the standing CA Repayment per Payroll. */
  caRepayment?: number;
  /** Receptionist: the balance her Past Payslips last recorded. */
  suggestedOpening?: number | null;
};

export type Bonus = {
  id: string;
  year: number;
  staffId: string;
  displayName: string;
  kind: 'year_end_bonus' | 'thirteenth_month';
  basis: number;
  bp: number | null;
  amount: number;
  /** Deferred Deductions taken off when paid. */
  deduction: number;
  periodStart: string | null;
  periodEnd: string | null;
  paidAt: string | null;
};

export type BonusSuggestion = {
  period: PayWeek;
  shareBp: number;
  commission: number;
  profitBefore: number;
  thirteenthMonth: number;
  profit: number;
  bp: number | null;
  scenarios: { bp: number; cost: number; left: number }[];
  lines: { staffId: string; displayName: string; commission: number; deferred: number }[];
};

/** Basic pay earned before Go-live, for 13th Month Pay. */
export type OpeningBasic = { staffId: string; displayName: string; amount: number | null; suggested: number };

/** A Therapist's Commission for the days of the first Pay Week before Go-live. */
export type BeforeGoLive = { staffId: string; displayName: string; amount: number | null };

/** A Therapist's Pay Week from before Go-live, from the owner's records. */
export type RecordWeek = { staffId: string; displayName: string; gross: number; daysWorked: number; net: number };

export const usePayWeek = (start: string) =>
  useQuery({
    queryKey: ['payroll', 'week', start],
    queryFn: () => api<{ week: PayWeek; ended: boolean; unclosedDays: string[]; kinds: PayrollKind[]; beforeGoLive: BeforeGoLive[] | null; fromRecords: RecordWeek[]; finalPay?: { staffId: string; displayName: string; lastWorked: string }[]; payrolls: Payroll[] }>(`/payroll/weeks/${start}`),
    placeholderData: (prev) => prev,
  });

export const usePayroll = (id: string) =>
  useQuery({
    queryKey: ['payroll', 'one', id],
    queryFn: () =>
      api<{ payroll: Payroll & { days: (TherapistDay | ReceptionistDay)[] }; advances: CashAdvance[]; caBalance: number; deductionBalance: number; week: PayWeek }>(`/payrolls/${id}`),
  });

export type MyPay = {
  staff: { displayName: string; kind: 'therapist' | 'receptionist'; dailyRate: number | null; caRepayment: number } | null;
  payslips: { id: string; weekStart: string; kind: 'therapist' | 'receptionist' | 'reliever'; status: 'approved' | 'released'; net: number; /** Handed over so far. */ paid: number; releasedAt: string | null }[];
  pastPayslips: { id: string; weekStart: string; weekEnd: string; paidOn: string | null; net: number }[];
  ca: {
    entries: { id: string; entry: 'opening' | 'advance' | 'repayment' | 'write_off'; amount: number; date: string; weekStart: string | null; note: string | null }[];
    totalTaken: number;
    totalRepaid: number;
    writtenOff: number;
    balance: number;
  } | null;
  /** Paid December pay only, newest year first, as each was printed. */
  bonuses: { year: number; period: { start: string; end: string } | null; yearEnd: YearEndPerson[]; thirteenthMonth: ThirteenthPerson[] }[];
};

export const useMyPay = (enabled = true) => useQuery({ queryKey: ['my-pay'], queryFn: () => api<MyPay>('/me/pay'), enabled });

export const useMyPayslip = (id: string) =>
  useQuery({
    queryKey: ['my-pay', id],
    queryFn: () => api<{ payroll: Payroll & { days: (TherapistDay | ReceptionistDay)[] }; week: PayWeek; /** Payments they recorded and can still remove. */ removable: string[] }>(`/me/payslips/${id}`),
  });

export const useBalances = () =>
  useQuery({ queryKey: ['cash-advances', 'balances'], queryFn: () => api<{ balances: Balance[] }>('/cash-advances/balances') });

export const useBonuses = (year: number) =>
  useQuery({ queryKey: ['bonuses', year], queryFn: () => api<{ bonuses: Bonus[] }>(`/bonuses?year=${year}`) });

export type MonthAmount = { month: string; amount: number };
export type YearEndPerson = {
  id: string;
  staffId: string;
  displayName: string;
  /** "Surname, First name". */
  fullName: string;
  /** The Government Deduction Refund paid with the bonus, and by agency. */
  refund: number;
  refundBy: { sss: number; phic: number; pagibig: number };
  refundNote: string | null;
  deferredWeekStarts: { number: number; weekStart: string }[];
  months: MonthAmount[];
  stale: boolean;
  total: number;
  bp: number | null;
  bonus: number;
  deferredWeeks: number[];
  deduction: number;
  takesHome: number;
  paidAt: string | null;
};
export type ThirteenthPerson = {
  id: string;
  staffId: string;
  displayName: string;
  months: MonthAmount[];
  adjustment: number;
  total: number;
  amount: number;
  caBalance: number;
  deduction: number;
  takesHome: number;
  paidAt: string | null;
};
export type BonusBreakdown = {
  yearEnd: { period: { start: string; end: string } | null; people: YearEndPerson[] };
  thirteenthMonth: { people: ThirteenthPerson[] };
};

/** December pay person by person and month by month. */
export const useBonusBreakdown = (year: number, enabled = true) =>
  useQuery({ queryKey: ['bonuses', 'breakdown', year], queryFn: () => api<BonusBreakdown>(`/bonuses/breakdown?year=${year}`), enabled });

export const useBonusSuggestion = (year: number, shareBp: number) =>
  useQuery({ queryKey: ['bonuses', year, 'suggestion', shareBp], queryFn: () => api<BonusSuggestion>(`/bonuses/year-end/suggestion?year=${year}&share=${shareBp}`) });

export const useOpeningBasic = (year: number) =>
  useQuery({ queryKey: ['bonuses', year, 'opening-basic'], queryFn: () => api<{ people: OpeningBasic[] }>(`/bonuses/opening-basic?year=${year}`) });

export function usePayrollAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: { path: string; body?: unknown; method?: string }) =>
      api<{ generated?: number; computed?: number }>(req.path, { method: req.method ?? 'POST', body: req.body ?? {} }),
    onSettled: () => {
      for (const key of ['payroll', 'cash-advances', 'bonuses', 'cash-outs', 'close-preview', 'front-desk', 'cash', 'leave', 'my-pay', 'attention', 'reports', 'dashboard', 'finance']) qc.invalidateQueries({ queryKey: [key] });
    },
  });
}

function shift(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export const nextWeek = (start: string) => shift(start, 7);
export const payWeekEnd = (start: string) => shift(start, 6);
export const prevWeek = (start: string) => shift(start, -7);
