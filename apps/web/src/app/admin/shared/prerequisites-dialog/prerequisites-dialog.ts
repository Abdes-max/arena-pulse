import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { Button, TextField } from 'design-system';
import { Category, Team, Venue } from '../../core/models';
import { RegistrationsService } from '../../core/registrations.service';
import { TeamsService } from '../../core/teams.service';
import { TournamentsService } from '../../core/tournaments.service';

/** Fewer teams than this in a category: no match can be generated for it. */
export const MIN_TEAMS_PER_CATEGORY = 2;
const MAX_FIELDS = 30;
const MAX_TEAMS_PER_CATEGORY = 64;
// Same prefix as the quick plateau's teams (apps/api quick-plateau.service.ts),
// so the review page offers to rename them by pasting the real list.
const PLACEHOLDER_TEAM_PREFIX = 'Équipe';

/**
 * « Avant de continuer »: shown over the Calendrier / Structure / Classement
 * pages when the tournament still lacks what they need -- categories, fields
 * (only where `requireFields`), or teams (fewer than 2 in a category) -- to
 * fill them in right there instead of hunting for the right form. Loads the
 * tournament's own data; with nothing missing it closes itself without ever
 * showing, so a page can mount it unconditionally. Emits `completed` once all
 * of it is saved, for the page to reload (each save confirms itself in a
 * snackbar through the feedback interceptor).
 */
@Component({
  selector: 'app-prerequisites-dialog',
  imports: [Button, TextField, TranslocoPipe],
  templateUrl: './prerequisites-dialog.html',
  styleUrl: './prerequisites-dialog.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PrerequisitesDialog {
  readonly organizationId = input.required<string>();
  readonly tournamentId = input.required<string>();
  /** The calendar needs fields; the structure and the standings don't. */
  readonly requireFields = input(true);
  /** Dismissed; true when something was saved first (a partial save), to reload. */
  readonly closed = output<boolean>();
  /** Everything asked was saved: the page reloads and drops the dialog. */
  readonly completed = output<void>();
  private savedSomething = false;

  private readonly tournamentsService = inject(TournamentsService);
  private readonly teamsService = inject(TeamsService);
  private readonly registrationsService = inject(RegistrationsService);
  private readonly transloco = inject(TranslocoService);

  private readonly categories = signal<Category[] | null>(null);
  private readonly venues = signal<Venue[]>([]);
  private readonly teams = signal<Team[]>([]);

  protected readonly categoryNames = signal('');
  protected readonly venueName = signal('');
  protected readonly fieldCount = signal('2');
  protected readonly teamCount = signal('');
  protected readonly saving = signal(false);
  protected readonly failed = signal(false);

  protected readonly missingCategories = computed(() => this.categories()?.length === 0);
  protected readonly missingFields = computed(
    () =>
      this.requireFields() &&
      this.categories() !== null &&
      this.venues().every((venue) => venue.fields.length === 0),
  );
  /** A venue to add the fields to already exists: only the count is asked. */
  protected readonly hasVenue = computed(() => this.venues().length > 0);
  /** Existing categories with fewer than 2 teams. */
  protected readonly categoriesShortOfTeams = computed(() =>
    (this.categories() ?? []).filter(
      (category) =>
        this.teams().filter((team) => team.categoryId === category.id).length <
        MIN_TEAMS_PER_CATEGORY,
    ),
  );
  protected readonly missingTeams = computed(
    () => this.missingCategories() || this.categoriesShortOfTeams().length > 0,
  );
  protected readonly visible = computed(
    () =>
      this.categories() !== null &&
      (this.missingCategories() || this.missingFields() || this.missingTeams()),
  );

  protected readonly parsedCategoryNames = computed(() => parseNames(this.categoryNames()));

  protected readonly canSubmit = computed(() => {
    if (this.saving()) {
      return false;
    }
    if (this.missingCategories() && this.parsedCategoryNames().length === 0) {
      return false;
    }
    if (this.missingFields()) {
      const count = Number(this.fieldCount());
      if (!Number.isInteger(count) || count < 1 || count > MAX_FIELDS) {
        return false;
      }
      if (!this.hasVenue() && !this.venueName().trim()) {
        return false;
      }
    }
    const teamCount = this.teamCountValue();
    if (teamCount === null) {
      return false;
    }
    // Only teams missing and no count: nothing to save, « Plus tard » closes.
    return this.missingCategories() || this.missingFields() || teamCount > 0;
  });

  constructor() {
    effect(() => {
      const organizationId = this.organizationId();
      const tournamentId = this.tournamentId();
      untracked(() => void this.load(organizationId, tournamentId));
    });
  }

  private async load(organizationId: string, tournamentId: string): Promise<void> {
    try {
      const [categories, venues, teams, registrations] = await Promise.all([
        this.tournamentsService.listCategories(organizationId, tournamentId),
        this.requireFields()
          ? this.tournamentsService.listVenues(organizationId, tournamentId)
          : Promise.resolve([] as Venue[]),
        this.teamsService.listTeams(organizationId, tournamentId),
        // Unknown (error) counts as open: no prefill.
        this.registrationsService.getSettings(organizationId, tournamentId).catch(() => null),
      ]);
      this.venues.set(venues);
      this.teams.set(teams);
      this.categories.set(categories);
      // Planned number of teams set at creation (the category's places):
      // prefilled when the categories lacking teams share one -- and only
      // while online registrations are closed, where those places are for
      // the teams to come, not placeholders to create.
      const planned = [
        ...new Set(
          categories
            .filter(
              (category) =>
                teams.filter((team) => team.categoryId === category.id).length <
                MIN_TEAMS_PER_CATEGORY,
            )
            .map((category) => category.maxTeams ?? null),
        ),
      ];
      if (
        registrations &&
        !registrations.open &&
        !this.teamCount() &&
        planned.length === 1 &&
        planned[0]
      ) {
        this.teamCount.set(String(planned[0]));
      }
      if (!this.visible()) {
        this.closed.emit(this.savedSomething);
      }
    } catch {
      // Best effort: the page's own empty states still say what is missing.
      this.closed.emit(this.savedSomething);
    }
  }

  /** Empty = no team to create (e.g. they register online); null = invalid. */
  private teamCountValue(): number | null {
    const raw = this.teamCount().trim();
    if (!raw) {
      return 0;
    }
    const count = Number(raw);
    return Number.isInteger(count) && count >= 0 && count <= MAX_TEAMS_PER_CATEGORY ? count : null;
  }

  protected async submit(): Promise<void> {
    if (!this.canSubmit()) {
      return;
    }
    const organizationId = this.organizationId();
    const tournamentId = this.tournamentId();
    this.saving.set(true);
    this.failed.set(false);
    let created = false;
    try {
      let categories = this.categories() ?? [];
      if (this.missingCategories()) {
        const added: Category[] = [];
        for (const name of this.parsedCategoryNames()) {
          added.push(
            await this.tournamentsService.createCategory(organizationId, tournamentId, name),
          );
          created = true;
        }
        categories = added;
      }

      if (this.missingFields()) {
        const venue =
          this.venues()[0] ??
          (await this.tournamentsService.createVenue(organizationId, tournamentId, {
            name: this.venueName().trim(),
          }));
        created = true;
        const count = Number(this.fieldCount());
        for (let n = 1; n <= count; n++) {
          await this.tournamentsService.createField(organizationId, tournamentId, venue.id, {
            name: this.transloco.translate('admin.prerequisites.fields.fieldName', { n }),
          });
        }
      }

      const perCategory = this.teamCountValue() ?? 0;
      if (perCategory > 0) {
        const teams = this.teams();
        let next = nextPlaceholderNumber(teams);
        for (const category of categories) {
          const existing = teams.filter((team) => team.categoryId === category.id).length;
          if (existing >= MIN_TEAMS_PER_CATEGORY) {
            continue;
          }
          for (let i = existing; i < perCategory; i++) {
            await this.teamsService.createTeam(organizationId, tournamentId, {
              name: `${PLACEHOLDER_TEAM_PREFIX} ${next++}`,
              categoryId: category.id,
            });
            created = true;
          }
        }
      }

      this.completed.emit();
    } catch {
      this.failed.set(true);
      if (created) {
        // Part of it was saved: ask again only for the rest.
        this.savedSomething = true;
        void this.load(organizationId, tournamentId);
      }
    } finally {
      this.saving.set(false);
    }
  }

  protected dismiss(): void {
    this.closed.emit(this.savedSomething);
  }

  protected categoryList(categories: Category[]): string {
    return categories.map((category) => category.name).join(', ');
  }
}

/** "U11, U13; Seniors" or one per line -> distinct trimmed names. */
export function parseNames(raw: string): string[] {
  const seen = new Set<string>();
  return raw
    .split(/[\n;,]/)
    .map((name) => name.trim())
    .filter((name) => {
      const key = name.toLowerCase();
      if (!name || seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
}

/** After the highest « Équipe N » already in the tournament: names stay unique. */
export function nextPlaceholderNumber(teams: readonly Pick<Team, 'name'>[]): number {
  const numbers = teams
    .map((team) => /^Équipe (\d+)$/.exec(team.name.trim())?.[1])
    .filter((n): n is string => !!n)
    .map(Number);
  return (numbers.length ? Math.max(...numbers) : 0) + 1;
}
