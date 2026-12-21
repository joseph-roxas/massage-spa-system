import { useQuery } from '@tanstack/react-query';
import type { TopUpPart } from '@spa/domain';
import { api } from './api';
import type { DiscountType } from './sales';

export type HomeTripStatus = 'booked' | 'out' | 'back' | 'paid' | 'unpaid' | 'cancelled';

/** One Guest at the address: who, which Service and Therapist, and any extra time. */
export type HomeLine = { guestName: string; serviceId: string; therapistId: string; extraSteps: number; topUpPart: TopUpPart | null };

/** A Home Service trip, as the Front Desk and the Home Service page show it. */
export type HomeTrip = {
  id: string;
  businessDay: string;
  status: HomeTripStatus;
  scheduledAt: string;
  guestId: string | null;
  contactName: string;
  contactPhone: string;
  address: string;
  notes: string | null;
  leftAt: string | null;
  backAt: string | null;
  fareGiven: number;
  fareBack: number;
  commute: number;
  commuteCash: number;
  commuteGcash: number;
  checkedOutAt: string | null;
  cancelReason: string | null;
  unpaidReason: string | null;
  lines: (HomeLine & { id: string; serviceName: string; durationMin: number; therapistName: string })[];
  /** Who went, and when each came back. */
  staff: { staffId: string; displayName: string; leftAt: string; backAt: string | null }[];
  /** What checkout recorded for each Guest. */
  sales: { bookingId: string; guestName: string | null; serviceName: string; therapistName: string; amountDue: number; commission: number; discountType: DiscountType }[];
  servicesPaid: number;
  /** The customer's Unpaid Cancellation flag, until the Super Admin clears it. */
  guestFlag: { at: string; note: string | null } | null;
};

export const HOME_STATUS_LABELS: Record<HomeTripStatus, string> = {
  booked: 'Booked',
  out: 'Out',
  back: 'Back, to check out',
  paid: 'Paid',
  unpaid: 'Unpaid cancellation',
  cancelled: 'Cancelled',
};

export type HomeQuote = {
  lines: { guestName: string; amountDue: number; commission: number; discount: { type: DiscountType; amount: number; label: string } }[];
  servicesDue: number;
};

export const useHomeTrips = (from: string, to: string) =>
  useQuery({ queryKey: ['home-trips', from, to], queryFn: () => api<{ trips: HomeTrip[] }>(`/home-trips?from=${from}&to=${to}`) });
