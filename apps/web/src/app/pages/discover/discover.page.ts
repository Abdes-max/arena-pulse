import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { AssetUrlService, PublicApiService } from 'api-client';
import {
  LanguageSwitcher,
  Logo,
  Select,
  TextField,
  TimeFilter,
  TimeFilterValue,
  TournamentCard,
} from 'design-system';
import { LanguageCode, LanguageService, SUPPORTED_LANGUAGES } from 'design-tokens';
import { debounceTime, switchMap } from 'rxjs';
import { PublicSport, PublicTournamentDirectoryItem, registrationCard } from 'shared-models';

const PAGE_SIZE = 20;

import { GameFormatPipe } from '../../shared/game-format.pipe';

@Component({
  selector: 'app-discover-page',
  imports: [
    GameFormatPipe,
    RouterLink,
    LanguageSwitcher,
    Logo,
    TextField,
    Select,
    TimeFilter,
    TournamentCard,
    TranslocoPipe,
  ],
  templateUrl: './discover.page.html',
  styleUrl: './discover.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DiscoverPage {
  private readonly router = inject(Router);
  private readonly languageService = inject(LanguageService);
  private readonly api = inject(PublicApiService);
  private readonly assetUrl = inject(AssetUrlService);

  protected readonly language = this.languageService.language;
  protected readonly languages = SUPPORTED_LANGUAGES;

  protected readonly q = signal('');
  protected readonly sportId = signal('');
  protected readonly place = signal('');
  protected readonly dateFrom = signal('');
  private readonly query = inject(ActivatedRoute).snapshot.queryParamMap;
  // Shareable: ?periode=a-venir|passes, and ?inscriptions=1 for the
  // tournaments taking pre-registrations (the "M'inscrire à un tournoi"
  // buttons use both).
  protected readonly timeFilter = signal<TimeFilterValue>(
    ({ 'a-venir': 'upcoming', passes: 'past' } as Record<string, TimeFilterValue>)[
      this.query.get('periode') ?? ''
    ] ?? '',
  );
  protected readonly registrationOnly = signal(this.query.get('inscriptions') === '1');
  private readonly transloco = inject(TranslocoService);
  protected readonly sports = signal<PublicSport[]>([]);
  private readonly allSportsLabel = toSignal(
    this.transloco.langChanges$.pipe(
      switchMap((lang) => this.transloco.selectTranslate('discover.filters.allSports', {}, lang)),
    ),
    { initialValue: '' },
  );
  protected readonly sportOptions = computed(() => {
    return [
      { value: '', label: this.allSportsLabel() },
      ...this.sports().map((sport) => ({ value: sport.id, label: sport.name })),
    ];
  });

  protected readonly items = signal<PublicTournamentDirectoryItem[]>([]);
  protected readonly total = signal(0);
  protected readonly loading = signal(false);
  protected readonly hasSearched = signal(false);
  protected readonly hasMore = computed(() => this.items().length < this.total());

  // The card's [organizerName] wants plain text and [logoUrl] wants an
  // already-resolved (absolute) URL -- same "dumb presenter" reasoning as
  // landing.page.ts's own logoUrl()/marqueeTournaments, applied per-item
  // here instead since this list doesn't get its own dedicated computed.
  protected readonly resolvedItems = computed(() =>
    this.items().map((item) => ({
      ...item,
      logoUrl: this.assetUrl.resolve(item.logoUrl),
      winners: (item.winners ?? []).map((w) => ({
        ...w,
        logoUrl: this.assetUrl.resolve(w.logoUrl),
      })),
      band: registrationCard(
        item,
        (key, params) => this.transloco.translate(key, params),
        this.languageService.language(),
      ),
    })),
  );

  // page is plain component state, not a signal -- it never drives its own
  // template binding (only loadMore()/the filters effect below read or
  // write it), so there's nothing for reactivity to buy here.
  private page = 1;

  private readonly filters = computed(() => ({
    q: this.q().trim(),
    sportId: this.sportId(),
    location: this.place().trim(),
    dateFrom: this.dateFrom(),
    time: this.timeFilter(),
    registrationOnly: this.registrationOnly(),
  }));

  constructor() {
    void this.api.listSports().then((sports) => this.sports.set(sports));

    // Every filter change re-runs the search from page 1 -- debounced so
    // typing in the name/location fields doesn't fire a request per
    // keystroke (first use of this pattern in the repo: no other page here
    // does a server-side, as-you-type search, see the PR description).
    toObservable(this.filters)
      .pipe(debounceTime(300), takeUntilDestroyed())
      .subscribe((filters) => {
        this.page = 1;
        void this.runSearch(filters, false);
      });
  }

  protected goBack(): void {
    void this.router.navigateByUrl('/');
  }

  protected onLanguageChange(code: string): void {
    this.languageService.setLanguage(code as LanguageCode);
  }

  protected loadMore(): void {
    this.page += 1;
    void this.runSearch(this.filters(), true);
  }

  private async runSearch(
    filters: {
      q: string;
      sportId: string;
      location: string;
      dateFrom: string;
      time: TimeFilterValue;
      registrationOnly: boolean;
    },
    append: boolean,
  ): Promise<void> {
    this.loading.set(true);
    try {
      const result = await this.api.searchTournaments({
        q: filters.q || undefined,
        sportId: filters.sportId || undefined,
        location: filters.location || undefined,
        dateFrom: filters.dateFrom || undefined,
        time: filters.time || undefined,
        registration: filters.registrationOnly ? 'open' : undefined,
        page: this.page,
        pageSize: PAGE_SIZE,
      });
      this.items.set(append ? [...this.items(), ...result.items] : result.items);
      this.total.set(result.total);
      this.hasSearched.set(true);
    } finally {
      this.loading.set(false);
    }
  }
}
