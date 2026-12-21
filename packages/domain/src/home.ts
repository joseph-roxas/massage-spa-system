import { addMinutes, RESERVED_LEAD_MIN, type Span } from './booking';
import type { CommissionRate } from './catalogue';
import { royaltySetAside } from './expenses';
import type { Centavos } from './money';
import { commissionFor, quoteSale, type Quote, type StatutoryKind } from './pricing';

/** A Home Service costs this many times the Regular Price, Top-ups included. */
export const HOME_PRICE_FACTOR = 2;

/** Travel the hold allows for on each side of the time at the house. */
export const HOME_TRAVEL_MIN = 30;

export type HomeLineInput = {
  /** The Service's Regular Price at the shop. */
  regularPrice: Centavos;
  /** Each 30-minute Top-up step at its shop price, in order. */
  topUpSteps?: readonly Centavos[];
  /** The Owner's Set-aside at the shop. */
  setAside?: number;
  statutory?: StatutoryKind | null;
  /** An Unpaid Cancellation: nothing was paid, yet the Therapist still earns Commission. */
  unpaid?: boolean;
  rate: CommissionRate;
  isHoliday: boolean;
};

export type HomeQuote = Quote & { setAside: Centavos; commission: { bp: number; amount: Centavos } };

/**
 * Prices one Guest's Home Service: twice the Regular Price and twice each Top-up. Only a
 * Statutory Discount applies; Promos and Vouchers are for the shop. Commission is the usual
 * rate on the doubled price less a doubled Owner's Set-aside.
 */
export function quoteHomeLine(input: HomeLineInput): HomeQuote {
  const double = (x: number) => (x * HOME_PRICE_FACTOR) as Centavos;
  const steps = (input.topUpSteps ?? []).map(double);
  const quote = quoteSale({
    serviceId: '',
    regularPrice: double(input.regularPrice),
    startDate: '',
    startTime: '',
    promos: [],
    promoId: null,
    statutory: input.unpaid ? null : input.statutory,
    topUpSteps: steps,
  });
  const setAside = double(input.setAside ?? 0);
  const commission = commissionFor((quote.regularPrice + quote.topUpsTotal) as Centavos, input.rate, input.isHoliday, setAside);
  if (!input.unpaid) return { ...quote, setAside, commission };
  const whole = (quote.regularPrice + quote.topUpsTotal) as Centavos;
  return {
    ...quote,
    discount: { type: 'unpaid', bp: 10_000, amount: whole, promoId: null, label: 'Unpaid cancellation' },
    serviceAmount: 0 as Centavos,
    amountDue: 0 as Centavos,
    focKind: 'real',
    setAside,
    commission,
  };
}

/** Royalty Gross Sales of a Home Service sale: the Regular Price, not the doubled one, so half of what was paid, less one Owner's Set-aside. */
export function homeRoyaltyGross(serviceAmount: number, setAside: number): Centavos {
  const half = Math.floor(serviceAmount / HOME_PRICE_FACTOR);
  return (half - royaltySetAside(half, Math.floor(setAside / HOME_PRICE_FACTOR))) as Centavos;
}

/** How long a booked trip keeps a Therapist: from 30 minutes before the time at the house until their Services and the trip back should be over. */
export function homeHold(scheduledAt: string, serviceMinutes: number): Span {
  return { start: addMinutes(scheduledAt, -RESERVED_LEAD_MIN), end: addMinutes(scheduledAt, serviceMinutes + HOME_TRAVEL_MIN) };
}
