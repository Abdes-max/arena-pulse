import { Injectable, inject, untracked } from '@angular/core';
import { TournamentContextService } from './tournament-context.service';

/**
 * Below this age, with no live event since, a tab's snapshot is shown as is:
 * no new requests when going back and forth between tabs quickly (the API
 * limits requests per client).
 */
const FRESH_FOR_MS = 10_000;

interface Entry {
  value: unknown;
  savedAt: number;
  /** The live event batch current when saved (a new one means stale). */
  batch: readonly string[];
}

export interface CachedPage<T> {
  value: T;
  /** Nothing can have changed since: no need to refetch. */
  fresh: boolean;
}

/**
 * What a public tab showed when the visitor left it, so coming back paints it
 * at once. Provided per tournament shell and kept in memory only: gone on a
 * reload or when leaving the tournament. Unless the entry is `fresh`, a page
 * reading it must still refetch as on a first visit -- live scores may have
 * changed while the visitor was on another tab.
 */
@Injectable()
export class PublicPageCache {
  private readonly context = inject(TournamentContextService);
  private readonly entries = new Map<string, Entry>();

  get<T>(key: string): CachedPage<T> | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    const fresh =
      performance.now() - entry.savedAt < FRESH_FOR_MS &&
      entry.batch === untracked(this.context.lastMatchBatch);
    return { value: entry.value as T, fresh };
  }

  /**
   * `settled`: no request was still running, so `value` includes every live
   * event so far -- otherwise the entry is never fresh.
   */
  set<T>(key: string, value: T, settled: boolean): void {
    this.entries.set(key, {
      value,
      savedAt: settled ? performance.now() : -Infinity,
      batch: untracked(this.context.lastMatchBatch),
    });
  }
}
