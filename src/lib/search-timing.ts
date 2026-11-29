/**
 * Times a local search and puts the time in the player log (area `search`),
 * with counts only: never the query or a name. It lets us measure on a slow
 * TV stick whether the scan itself, or the render after it, makes typing slow.
 */
import { diag } from './diag-store';

/** Runs `search` and logs how long it took, the number of entries scanned and the hits. */
export function timedSearch<T extends { length: number }>(kind: string, size: number, search: () => T): T {
  const started = Date.now();
  const hits = search();
  diag('search', kind, { ms: Date.now() - started, size, hits: hits.length });
  return hits;
}
