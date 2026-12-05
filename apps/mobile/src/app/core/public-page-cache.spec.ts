import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PublicPageCache } from './public-page-cache';
import { TournamentContextService } from './tournament-context.service';

describe('PublicPageCache', () => {
  const lastMatchEvent = signal<{ matchId: string } | null>(null);
  let cache: PublicPageCache;
  let now = 0;

  beforeEach(() => {
    lastMatchEvent.set(null);
    now = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    TestBed.configureTestingModule({
      providers: [
        PublicPageCache,
        { provide: TournamentContextService, useValue: { lastMatchEvent } },
      ],
    });
    cache = TestBed.inject(PublicPageCache);
  });

  afterEach(() => vi.restoreAllMocks());

  it('has nothing for a tab never left', () => {
    expect(cache.get('schedule')).toBeUndefined();
  });

  it('is fresh just after leaving, with no live event since', () => {
    cache.set('schedule', { score: 1 }, true);
    now += 5_000;
    expect(cache.get('schedule')).toEqual({ value: { score: 1 }, fresh: true });
  });

  it('is stale once a live event arrived, so the page refetches', () => {
    cache.set('schedule', { score: 1 }, true);
    lastMatchEvent.set({ matchId: 'match-1' });
    expect(cache.get('schedule')?.fresh).toBe(false);
  });

  it('is stale after 10 seconds', () => {
    cache.set('schedule', { score: 1 }, true);
    now += 10_000;
    expect(cache.get('schedule')?.fresh).toBe(false);
  });

  it('is never fresh when saved while requests were still running', () => {
    cache.set('schedule', { score: 1 }, false);
    expect(cache.get('schedule')).toEqual({ value: { score: 1 }, fresh: false });
  });
});
