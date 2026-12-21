import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import type { BookingStatus } from './front-desk';
import type { VoucherBundle } from './vouchers';

export type DiscountType = 'none' | 'senior' | 'pwd' | 'promo' | 'voucher' | 'complimentary' | 'unpaid';

export type PriceChoice = {
  bookingId: string;
  statutory: 'senior' | 'pwd' | null;
  /** The Promo picked, or null for none; left out, the server uses the best that applies. */
  promoId?: string | null;
  complimentary: boolean;
  voucherSerial: string | null;
};

export type Quote = {
  regularPrice: number;
  topUpsTotal: number;
  discount: { type: DiscountType; bp: number; amount: number; promoId: string | null; label: string };
  serviceAmount: number;
  amountDue: number;
  focKind: 'none' | 'prepaid' | 'real';
  /** Every running Promo, with why it doesn't cover this Service (null if it does). */
  promos: { id: string; name: string; percentBp: number; problem: string | null }[];
  voucherBundle: VoucherBundle | null;
};

export type PaymentLine = { method: 'cash' | 'gcash'; amount: number; gcashRef?: string | null };

export type BusinessDay = {
  date: string;
  openedAt: string;
  earlyCloseAt: string | null;
  earlyCloseReason: string | null;
  earlyCloseStatus: 'recorded' | 'rejected' | null;
  closedAt: string | null;
  expectedCash: number | null;
  countedCash: number | null;
  variance: number | null;
};

export const CASH_OUT_CATEGORIES = {
  petty_cash: 'Petty cash',
  laundry: 'Laundry',
  gcash_tip: 'GCash tip',
  supplies: 'Supplies',
  food: 'Food / rice',
  transport: 'Transport',
  other: 'Other',
  on_call_commission: 'On-call pay',
  cash_advance: 'Cash Advance',
} as const;

/** What the Cash-out form offers, and where each one's cash comes from. */
export const FORM_CASH_OUTS = {
  petty_cash: { hint: 'From the petty cash fund: rice, ballpens, paper, tape, phone load' },
  laundry: { hint: 'From sales cash. Enter each day’s amount due; the total adds itself up.' },
  gcash_tip: { hint: 'From sales cash: a guest sent the tip by GCash and you give it to the therapist in cash' },
} as const;

export type CashOut = {
  /** On-call pay for an earlier day, given after a correction; null for what Day Close paid. */
  forDay: string | null;
  id: string;
  businessDay: string;
  category: keyof typeof CASH_OUT_CATEGORIES;
  source: 'sales' | 'petty';
  amount: number;
  purpose: string;
  createdAt: string;
  /** Laundry Breakdown: the days paid for; null for other Cash-outs and older Laundry. */
  breakdown: { day: string; amount: number }[] | null;
};

export type ClosePreview = {
  day: BusinessDay;
  blockers: {
    bookingId: string;
    /** `home`: a Home Service not checked out, finished on the Front Desk. */
    status: BookingStatus | 'home';
    guest: string;
    guestName: string | null;
    guestId: string | null;
    serviceId: string;
    service: string;
    therapistName: string | null;
    problem: string;
  }[];
  owed: { staffId: string; displayName: string; amount: number }[];
  totals: { carriedIn: number; cashIn: number; gcashIn: number; cashOut: number; transfersOut: number; expectedCash: number; expectedGcash: number };
  /** Paid into the drawer for Vouchers sold today; already in the cash and GCash totals. */
  vouchersSold: number;
  cashOuts: CashOut[];
  guests: number;
  /** Everyone still clocked in, whom closing clocks out at the close time. */
  stillIn: { id: string; staffId: string; displayName: string; clockIn: string }[];
};

/** The server prices every change of discount, so the screen never disagrees with the record. */
/** One quote per Service being checked out; a stay has several. */
export const useQuotes = (choices: PriceChoice[]) =>
  useQueries({
    queries: choices.map((choice) => ({
      queryKey: ['quote', choice],
      queryFn: () => api<Quote>('/sales/quote', { body: choice }),
      placeholderData: (prev: Quote | undefined) => prev,
      retry: false,
    })),
  });

export type StayBooking = {
  id: string;
  status: string;
  serviceId: string;
  serviceName: string;
  durationMin: number;
  therapistName: string | null;
  startedAt: string | null;
  doneAt: string | null;
  /** An Added Service, which the desk can cancel before payment. */
  addedService: boolean;
  paid: boolean;
};

/** A Booking and its Added Services, checked out together. */
export const useStay = (bookingId: string) =>
  useQuery({ queryKey: ['stay', bookingId], queryFn: () => api<{ bookings: StayBooking[] }>(`/bookings/${bookingId}/stay`) });

export const useClosePreview = (date: string) =>
  useQuery({ queryKey: ['close-preview', date], queryFn: () => api<ClosePreview>(`/days/${date}/close-preview`), staleTime: 0 });

export const useCashOuts = (day: string) =>
  useQuery({ queryKey: ['cash-outs', day], queryFn: () => api<{ cashOuts: CashOut[] }>(`/cash-outs?day=${day}`) });

/** Laundry days already paid within reach of a new Laundry Breakdown. */
export const useLaundryPaidDays = () =>
  useQuery({ queryKey: ['cash-outs', 'laundry-paid-days'], queryFn: () => api<{ today: string; earliest: string; days: string[] }>('/cash-outs/laundry-paid-days') });

/** Any sales or Business Day write; refreshes the board, the drawer and the close preview. */
export function useDayAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: { path: string; body?: unknown; method?: string }) =>
      api<{ id?: string; total?: number; serials?: string[] }>(req.path, { method: req.method ?? 'POST', body: req.body ?? {} }),
    onSettled: () => {
      for (const key of ['front-desk', 'cash-outs', 'close-preview', 'voucher-sales', 'vouchers', 'cash']) qc.invalidateQueries({ queryKey: [key] });
    },
  });
}
