/** Finished Services with the last one finished on top; the earlier ones follow. */
export function lastFinishedFirst<T extends { doneAt: string | null }>(finished: readonly T[]): T[] {
  return [...finished].sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''));
}
