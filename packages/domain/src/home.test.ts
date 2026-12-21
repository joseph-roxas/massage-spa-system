import { describe, expect, it } from 'vitest';
import { homeHold, homeRoyaltyGross, quoteHomeLine } from './home';
import type { CommissionRate } from './catalogue';
import type { Centavos } from './money';

const regular: CommissionRate = { therapistClass: 'regular', normalBp: 3000, holidayBp: 5000, effectiveFrom: '2026-01-01' };
const lmt: CommissionRate = { therapistClass: 'lmt', normalBp: 4000, holidayBp: 6000, effectiveFrom: '2026-01-01' };
const c = (pesos: number) => (pesos * 100) as Centavos;

describe('Home Service price', () => {
  it('doubles the Regular Price, and Commission is the usual rate on it', () => {
    const q = quoteHomeLine({ regularPrice: c(500), rate: regular, isHoliday: false });
    expect(q).toMatchObject({ regularPrice: c(1000), serviceAmount: c(1000), amountDue: c(1000), commission: { bp: 3000, amount: c(300) } });
    expect(quoteHomeLine({ regularPrice: c(500), rate: lmt, isHoliday: false }).commission.amount).toBe(c(400));
    expect(quoteHomeLine({ regularPrice: c(500), rate: lmt, isHoliday: true }).commission.amount).toBe(c(600));
  });

  it('doubles the Owner’s Set-aside too', () => {
    const q = quoteHomeLine({ regularPrice: c(600), setAside: c(50), rate: regular, isHoliday: false });
    expect(q).toMatchObject({ amountDue: c(1200), setAside: c(100), commission: { amount: c(330) } });
  });

  it('doubles each Top-up', () => {
    const q = quoteHomeLine({ regularPrice: c(500), topUpSteps: [c(250), c(250)], rate: regular, isHoliday: false });
    expect(q).toMatchObject({ regularPrice: c(1000), topUpsTotal: c(1000), amountDue: c(2000), commission: { amount: c(600) } });
  });

  it('takes a Senior or PWD Discount off the doubled price, Top-ups included', () => {
    const q = quoteHomeLine({ regularPrice: c(500), topUpSteps: [c(250)], statutory: 'senior', rate: regular, isHoliday: false });
    expect(q).toMatchObject({ discount: { type: 'senior', amount: c(300) }, amountDue: c(1200), commission: { amount: c(450) } });
  });

  it('charges nothing on an Unpaid Cancellation, yet still pays Commission', () => {
    const q = quoteHomeLine({ regularPrice: c(500), statutory: 'pwd', unpaid: true, rate: regular, isHoliday: false });
    expect(q).toMatchObject({ discount: { type: 'unpaid', amount: c(1000) }, serviceAmount: 0, amountDue: 0, focKind: 'real', commission: { amount: c(300) } });
  });
});

describe('Home Service Royalty', () => {
  it('counts the Regular Price, not the doubled one, less one Set-aside', () => {
    expect(homeRoyaltyGross(c(1000), 0)).toBe(c(500));
    expect(homeRoyaltyGross(c(800), 0)).toBe(c(400));
    expect(homeRoyaltyGross(c(960), c(100))).toBe(c(430));
    expect(homeRoyaltyGross(0, c(100))).toBe(0);
  });
});

describe('Home Service hold', () => {
  it('keeps the Therapist from 30 minutes before until the Services and the trip back are over', () => {
    expect(homeHold('2026-12-21T10:00:00.000Z', 90)).toEqual({ start: '2026-12-21T09:30:00.000Z', end: '2026-12-21T12:00:00.000Z' });
  });
});
