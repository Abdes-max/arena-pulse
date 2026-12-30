import { ViewportScroller } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AssetUrlService, PublicApiService, PublicLaunchOffer } from 'api-client';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import {
  Button,
  LanguageSwitcher,
  Logo,
  TextField,
  ThemeModeToggle,
  TournamentCard,
  TournamentMarquee,
  TimeFilter,
  TimeFilterValue,
  tournamentTiming,
} from 'design-system';
import {
  LanguageCode,
  LanguageService,
  MODE_STORAGE_KEY,
  preferredMode,
  SUPPORTED_LANGUAGES,
  ThemeMode,
  ThemeService,
} from 'design-tokens';
import {
  PublicSport,
  PublicTournamentSummary,
  isTournamentCurrentOrUpcoming,
  isTournamentPastPublic,
} from 'shared-models';
import { AuthService } from '../../admin/core/auth.service';
import { LandingStage } from './landing-stage/landing-stage';
import { APP_STORE_URL } from '../../core/app-store';
import { CountUp, Reveal } from './landing-motion';

// One concrete, product-true detail per sport (not interchangeable filler)
// for the #sports section -- each names a real TournArena capability
// (poules, tirs au but, prolongations, têtes de série...) rather than a
// generic "manage your tournament" line repeated nine times. Falls back to
// a neutral line for any sport seeded later that isn't listed here yet.
// Maps to a landing.sports.description.* Transloco key (not the text
// itself) so the description re-renders reactively on language change, same
// reasoning as every other string on this page -- the switch/case's keys
// (backend sport names, e.g. "Football") are data, distinct from the
// Transloco keys they map to.
const SPORT_DESCRIPTION_KEYS: Record<string, string> = {
  Football: 'landing.sports.description.football',
  Basketball: 'landing.sports.description.basketball',
  Volleyball: 'landing.sports.description.volleyball',
  Handball: 'landing.sports.description.handball',
  Rugby: 'landing.sports.description.rugby',
  Tennis: 'landing.sports.description.tennis',
  Badminton: 'landing.sports.description.badminton',
  Futsal: 'landing.sports.description.futsal',
  Esport: 'landing.sports.description.esport',
  Padel: 'landing.sports.description.padel',
};
const DEFAULT_SPORT_DESCRIPTION_KEY = 'landing.sports.description.default';

import { GameFormatPipe } from '../../shared/game-format.pipe';

import { gameFormatLabel, PublicTournamentDirectoryItem, registrationCard } from 'shared-models';
@Component({
  selector: 'app-landing-page',
  imports: [
    GameFormatPipe,
    TimeFilter,
    RouterLink,
    Button,
    LandingStage,
    LanguageSwitcher,
    Logo,
    ThemeModeToggle,
    TournamentCard,
    TournamentMarquee,
    TextField,
    TranslocoPipe,
    Reveal,
    CountUp,
  ],
  templateUrl: './landing.page.html',
  styleUrls: [
    './landing.page.scss',
    './landing-hero.scss',
    './landing-motion.scss',
    './landing-promo.scss',
    './landing-modern.scss',
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LandingPage {
  private readonly themeService = inject(ThemeService);
  private readonly languageService = inject(LanguageService);
  private readonly api = inject(PublicApiService);
  private readonly transloco = inject(TranslocoService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly viewportScroller = inject(ViewportScroller);
  private readonly assetUrl = inject(AssetUrlService);
  protected readonly authService = inject(AuthService);

  protected readonly mode = this.themeService.mode;
  protected readonly language = this.languageService.language;
  protected readonly languages = SUPPORTED_LANGUAGES;
  protected readonly tournaments = signal<PublicTournamentSummary[]>([]);
  protected readonly sports = signal<PublicSport[]>([]);
  protected readonly query = signal('');
  // Mobile nav (< 720px, see .landing-page__nav-links breakpoint): the
  // Fonctionnalités/Sports/Tarifs links and the CTA/login buttons all move
  // into this slide-down panel behind a hamburger toggle instead of being
  // hidden outright, which is what broke access to them on mobile before.
  protected readonly mobileMenuOpen = signal(false);
  protected readonly appStoreUrl = APP_STORE_URL;
  // Android isn't published yet (no Google Play listing to send anyone to)
  // -- the badge stays visible (same "here's what's coming" reasoning as
  // keeping the button in the layout at all) but its click opens this
  // dialog instead of a dead link.
  protected readonly googleComingSoonOpen = signal(false);

  // Client-side over a wider-than-displayed fetch (50, not just the first
  // handful) -- same pattern as team-search.page's filteredTeams, and simple
  // enough while the directory stays this size. Revisit with a server-side
  // search param if the published-tournament count ever outgrows one page.
  // Unlike marqueeTournaments below, this section ("Événements publiés")
  // shows every published tournament regardless of date -- no
  // isTournamentCurrentOrUpcoming filter here, matching apps/mobile's own
  // "Événements publiés" list (tournament-entry.page.ts's searchItems,
  // which never applies that filter either).
  protected readonly timeFilter = signal<TimeFilterValue>('');
  // "Inscriptions ouvertes" pill (same as the Découvrir page): narrows the
  // list to the tournaments taking pre-registrations right now. Their ids
  // come from the directory search, fetched the first time the pill is on.
  protected readonly registrationOnly = signal(false);
  // Same directory search also gives each one's places (taken/total) and
  // price: the cards show the same band as the Découvrir page.
  private readonly openRegistrations = signal<Map<string, PublicTournamentDirectoryItem> | null>(
    null,
  );
  protected readonly openRegistrationIds = computed(() => {
    const open = this.openRegistrations();
    return open ? new Set(open.keys()) : null;
  });

  /** "Inscriptions ouvertes (12/15)" / "Complet (16/16)" + price, or nulls. */
  protected registrationBand(id: string): {
    label: string | null;
    price: string | null;
    full: boolean;
  } {
    const item = this.openRegistrations()?.get(id);
    const lang = this.languageService.language();
    return item
      ? registrationCard(item, (key, params) => this.transloco.translate(key, params, lang), lang)
      : { label: null, price: null, full: false };
  }

  /** The marquee's one word: Ouvert, Complet (red) or Fermé (grey). */
  /** The open-registrations search answered: until then (or if it fails), no word at all. */
  private readonly registrationsKnown = signal(false);

  private marqueeRegistration(id: string): {
    registrationLabel: string | null;
    registrationFull: boolean;
    registrationClosed: boolean;
  } {
    if (!this.registrationsKnown()) {
      return { registrationLabel: null, registrationFull: false, registrationClosed: false };
    }
    const lang = this.languageService.language();
    const t = (key: string) => this.transloco.translate(`registrationCard.${key}`, {}, lang);
    const item = this.openRegistrations()?.get(id);
    if (!item) {
      return {
        registrationLabel: t('shortClosed'),
        registrationFull: false,
        registrationClosed: true,
      };
    }
    // The cards' band in short: « Ouvert 9/10 », « Complet 10/10 » (no count
    // when unlimited or several categories, same rule as the cards).
    const SHORT: Record<string, string> = {
      'registrationCard.open': 'registrationCard.shortOpenCount',
      'registrationCard.openNoLimit': 'registrationCard.shortOpen',
      'registrationCard.full': 'registrationCard.shortFullCount',
    };
    const band = registrationCard(
      item,
      (key, params) => this.transloco.translate(SHORT[key] ?? key, params, lang),
      lang,
    );
    return {
      registrationLabel: band.label,
      registrationFull: band.full,
      registrationClosed: false,
    };
  }

  /** The list shows its first LIST_PREVIEW events until « Voir tous ». */
  protected readonly showAllTournaments = signal(false);
  protected readonly visibleTournaments = computed(() =>
    this.showAllTournaments()
      ? this.filteredTournaments()
      : this.filteredTournaments().slice(0, LIST_PREVIEW),
  );

  protected readonly filteredTournaments = computed(() => {
    const time = this.timeFilter();
    const openIds = this.registrationOnly() ? this.openRegistrationIds() : null;
    const all = this.tournaments().filter(
      (t) =>
        (!time || this.timeOf(t) === time) && (!this.registrationOnly() || !!openIds?.has(t.id)),
    );
    // « Inscriptions ouvertes » on: the full ones last (a team looks for a
    // place) -- same order as the directory search's own filter.
    const sorted = this.registrationOnly()
      ? [...all].sort(
          (a, b) =>
            Number(this.registrationBand(a.id).full) - Number(this.registrationBand(b.id).full),
        )
      : all;
    const q = this.query().trim().toLowerCase();
    if (!q) {
      return sorted;
    }
    return sorted.filter(
      (t) => t.name.toLowerCase().includes(q) || t.sportName.toLowerCase().includes(q),
    );
  });

  /** À venir / En cours / Passés, as the directory search reads it (same « Passés » rule). */
  private timeOf(t: PublicTournamentSummary): 'upcoming' | 'ongoing' | 'past' {
    if (isTournamentPastPublic(t)) {
      return 'past';
    }
    return tournamentTiming(t.startDate, t.endDate, t.lastMatchDate) === 'ongoing'
      ? 'ongoing'
      : 'upcoming';
  }

  protected toggleRegistrationOnly(): void {
    this.registrationOnly.update((on) => !on);
  }

  // ap-tournament-marquee's TournamentMarqueeItem needs a resolved (absolute)
  // logoUrl -- it's a dumb presenter, same reason ap-tournament-card gets
  // its own [logoUrl]="logoUrl(t.logoUrl)" binding per-card below instead.
  // Live/upcoming-only, same as filteredTournaments above -- see
  // isTournamentCurrentOrUpcoming's own doc comment (shared with apps/mobile's
  // equivalent strip on tournament-entry.page.ts) for the endDate/
  // lastMatchDate fallback it applies.
  private readonly gameFormatLang = inject(LanguageService).language;
  protected readonly marqueeTournaments = computed(() =>
    this.tournaments()
      .filter((t) => isTournamentCurrentOrUpcoming(t))
      .map((t) => ({
        ...t,
        logoUrl: this.logoUrl(t.logoUrl),
        format: gameFormatLabel(t.format, t.sportName, this.gameFormatLang()) || null,
        // Short « Ouvert » / « Complet » / « Fermé » (the cards give the places).
        ...this.marqueeRegistration(t.id),
      })),
  );

  // listTournaments(50) caps the fetch, so a full page means "at least 50"
  // -- shown as "50+" in the stats strip rather than understating it.
  protected readonly tournamentCountSuffix = computed(() =>
    this.tournaments().length >= 50 ? '+' : '',
  );

  /** Pricing card while the launch offer lasts: « 79,50 € » and « 159 € » struck through. */
  protected readonly launchOfferPrices = computed(() => {
    const offer = this.launchOffer();
    if (!offer?.available || offer.priceCents == null || offer.discountedPriceCents == null) {
      return null;
    }
    const format = (cents: number) =>
      new Intl.NumberFormat(this.languageService.language(), {
        style: 'currency',
        currency: (offer.currency ?? 'eur').toUpperCase(),
      }).format(cents / 100);
    return {
      discounted: format(offer.discountedPriceCents),
      full: format(offer.priceCents),
      percent: offer.percent,
    };
  });
  private readonly launchOffer = signal<PublicLaunchOffer | null>(null);

  constructor() {
    // The vitrine opens in light mode (light content under a dark band, like
    // the app) unless the visitor chose a mode with the toggle; the default
    // mode comes back when leaving, so no other page changes.
    if (!hasStoredMode()) {
      this.themeService.setMode(document.documentElement, 'light');
      inject(DestroyRef).onDestroy(() => {
        if (!hasStoredMode()) {
          this.themeService.setMode(document.documentElement, preferredMode());
        }
      });
    }
    void this.api
      .getLaunchOffer()
      .then((offer) => this.launchOffer.set(offer))
      .catch(() => this.launchOffer.set(null));
    void this.api
      .searchTournaments({ registration: 'open', page: 1, pageSize: 50 })
      .then((result) => {
        this.openRegistrations.set(new Map(result.items.map((t) => [t.id, t])));
        this.registrationsKnown.set(true);
      })
      .catch(() => this.openRegistrations.set(new Map()));
    const tournamentsLoaded = this.api
      .listTournaments(50)
      .then((tournaments) => this.tournaments.set(tournaments));
    const sportsLoaded = this.api.listSports().then((sports) => this.sports.set(sports));

    // withInMemoryScrolling's anchorScrolling (app.config.ts) scrolls to the
    // URL's fragment on NavigationEnd, which fires immediately -- long
    // before these two API calls resolve. #tarifs sits below both the
    // tournaments and sports sections, whose height depends entirely on
    // what comes back (empty tournaments()/sports() render nothing), so a
    // visitor opening a direct link to /#tarifs (e.g. the mobile app's
    // Paramètres > Tarifs row) landed short of the real section: the page
    // was scrolled to where #tarifs would be in the *empty* layout, then
    // grew taller underneath the viewport once data arrived. How far short
    // depended on how tall the tournaments/sports grids render at that
    // viewport's width (a different number of cards per row on phone vs.
    // tablet vs. desktop) -- which is exactly why this looked like landing
    // in a different section altogether depending on the device, even
    // though it's the same one root cause everywhere.
    void Promise.all([tournamentsLoaded, sportsLoaded]).then(() => {
      const fragment = this.route.snapshot.fragment;
      if (!fragment) {
        return;
      }
      const scrollToFragment = () => this.viewportScroller.scrollToAnchor(fragment);
      // Double rAF: one frame to let Angular flush the signal updates above
      // into the DOM, a second to make sure that layout has actually been
      // committed before scrolling against it -- a single frame can still
      // catch the browser mid-reflow, especially on slower mobile devices.
      requestAnimationFrame(() => requestAnimationFrame(scrollToFragment));
      // Images (tournament/sport logos) can shift the layout again once
      // *they* finish loading, later than the frame above -- re-correct
      // once more after the whole page (images included) has settled, if
      // it hasn't already by then.
      if (document.readyState !== 'complete') {
        window.addEventListener('load', scrollToFragment, { once: true });
      }
    });
  }

  protected logoUrl(url: string | null): string | null {
    return this.assetUrl.resolve(url);
  }

  // Apple's own two official badge colors (developer.apple.com/app-store/
  // marketing/guidelines -- "black" badge is the default/preferred one,
  // "white" only where the black badge would otherwise sit on a dark
  // surface and read as visually heavy). onDarkBackground is passed by each
  // call site rather than read from a shared signal here, since the hero's
  // own background is *always* dark regardless of the page-wide light/dark
  // toggle (data-mode="dark" is hardcoded on landing-page__hero), while the
  // #stores section below follows that toggle (`mode()`). Each of the 6
  // supported locales has its own official badge asset (text baked into the
  // artwork by Apple's badge service), so the filename also follows
  // `language()` and re-renders when the visitor switches language.
  protected appleBadgeSrc(onDarkBackground: boolean): string {
    const color = onDarkBackground ? 'white' : 'black';
    return `badge-app-store-${this.language()}-${color}.svg`;
  }

  // Google Play badge: no official white/light variant exists (unlike
  // Apple's two-tier system), so this is a hand-built recreation using
  // official brand colors/shapes for the parts that must stay fixed, with
  // only the small locale label swapped per language -- see the generator
  // script used to produce these assets. Same per-locale + per-background
  // pattern as appleBadgeSrc above.
  protected googleBadgeSrc(onDarkBackground: boolean): string {
    const color = onDarkBackground ? 'white' : 'black';
    return `badge-google-play-${this.language()}-${color}.svg`;
  }

  // « 6 langues »: back to the top and open the header's language picker.
  protected openLanguages(): void {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    // After this click has finished bubbling -- the picker closes on any
    // click outside it, this one included.
    setTimeout(() =>
      document.querySelector<HTMLButtonElement>('.ap-language-switcher__trigger')?.click(),
    );
  }

  protected openGoogleComingSoon(event: Event): void {
    event.preventDefault();
    this.googleComingSoonOpen.set(true);
  }

  protected closeGoogleComingSoon(): void {
    this.googleComingSoonOpen.set(false);
  }

  protected onModeChange(next: ThemeMode): void {
    this.themeService.setMode(document.documentElement, next, true);
  }

  protected onLanguageChange(code: string): void {
    this.languageService.setLanguage(code as LanguageCode);
  }

  protected onQueryChange(value: string): void {
    this.query.set(value);
  }

  // Nav "Sports" dropdown item -- filters the tournaments grid by this
  // sport's name, reusing the same search box the grid already exposes,
  // and lets the #tournaments anchor (native <a href>) scroll there.
  protected onSportNavClick(sportName: string): void {
    this.query.set(sportName);
  }

  protected sportDescriptionKey(sportName: string): string {
    return SPORT_DESCRIPTION_KEYS[sportName] ?? DEFAULT_SPORT_DESCRIPTION_KEY;
  }

  // Only ever needs the slug -- narrower than PublicTournamentSummary so it
  // stays compatible with ap-tournament-marquee's own, deliberately
  // decoupled TournamentMarqueeItem shape (see that component's doc
  // comment), which doesn't mirror every field PublicTournamentSummary
  // happens to carry.
  protected goToTournament(tournament: { slug: string }): void {
    void this.router.navigate(['/', tournament.slug]);
  }

  protected toggleMobileMenu(): void {
    this.mobileMenuOpen.update((open) => !open);
  }

  protected closeMobileMenu(): void {
    this.mobileMenuOpen.set(false);
  }

  protected async logout(): Promise<void> {
    this.closeMobileMenu();
    await this.authService.logout();
  }
}

/** Events shown before « Voir tous les événements ». */
const LIST_PREVIEW = 6;

/** Whether the visitor picked light or dark with the toggle (remembered). */
function hasStoredMode(): boolean {
  try {
    return localStorage.getItem(MODE_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}
