import { describe, expect, it } from 'vitest';
import { autoClockOutAt, differenceAfterClose, movedDay } from './day-close';

describe('autoClockOutAt', () => {
  const entry = { businessDay: '2026-11-09', clockIn: '2026-11-09T06:09:00.000Z' };

  it('uses the Day Close time when the day was closed', () => {
    expect(autoClockOutAt(entry, '2026-11-09T15:40:00.000Z')).toBe('2026-11-09T15:40:00.000Z');
  });

  it('uses 11:00pm Manila when the day was never closed', () => {
    expect(autoClockOutAt(entry, null)).toBe('2026-11-09T15:00:00.000Z');
  });

  it('never ends before the clock-in, e.g. someone who clocked in after the close', () => {
    const late = { businessDay: '2026-11-09', clockIn: '2026-11-09T16:30:00.000Z' };
    expect(autoClockOutAt(late, '2026-11-09T15:40:00.000Z')).toBe(late.clockIn);
    expect(autoClockOutAt(late, null)).toBe(late.clockIn);
  });
});

describe('movedDay', () => {
  const day = { expectedCash: 70000, expectedGcash: 10000, countedCash: 69000, variance: -1000 };

  it('moves the expected money, keeps the count and follows with the variance', () => {
    expect(movedDay(day, { cash: -50000, gcash: 50000 })).toEqual({ expectedCash: 20000, expectedGcash: 60000, countedCash: 69000, variance: 49000 });
  });

  it('leaves the day as it was when no money moved', () => {
    expect(movedDay(day, { cash: 0, gcash: 0 })).toEqual(day);
  });

  it('has no variance on a day with no count', () => {
    expect(movedDay({ ...day, countedCash: null, variance: null }, { cash: 5000, gcash: 0 })).toEqual({ expectedCash: 75000, expectedGcash: 10000, countedCash: null, variance: null });
  });
});

describe('differenceAfterClose', () => {
  it('is nothing once the close has paid what was owed', () => {
    expect(differenceAfterClose(19500, 19500)).toBe(0);
  });

  it('is negative when more was paid than the Commission now comes to', () => {
    expect(differenceAfterClose(15000, 19500)).toBe(-4500);
  });
});
