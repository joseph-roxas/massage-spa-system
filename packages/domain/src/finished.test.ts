import { describe, expect, it } from 'vitest';
import { lastFinishedFirst } from './finished';

describe('lastFinishedFirst', () => {
  it('goes by when a Service finished, not when it started', () => {
    const long = { id: 'long', startedAt: '2026-01-05T06:00:00.000Z', doneAt: '2026-01-05T08:00:00.000Z' };
    const short = { id: 'short', startedAt: '2026-01-05T06:30:00.000Z', doneAt: '2026-01-05T07:30:00.000Z' };
    const early = { id: 'early', startedAt: '2026-01-05T05:00:00.000Z', doneAt: '2026-01-05T06:00:00.000Z' };
    const given = [early, long, short];
    expect(lastFinishedFirst(given).map((x) => x.id)).toEqual(['long', 'short', 'early']);
    expect(given.map((x) => x.id)).toEqual(['early', 'long', 'short']);
  });
});
