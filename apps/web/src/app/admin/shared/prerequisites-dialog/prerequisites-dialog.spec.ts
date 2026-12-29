import { TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { vi } from 'vitest';
import { RegistrationsService } from '../../core/registrations.service';
import { TeamsService } from '../../core/teams.service';
import { TournamentsService } from '../../core/tournaments.service';
import { nextPlaceholderNumber, parseNames, PrerequisitesDialog } from './prerequisites-dialog';

function wait(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function category(id: string, name = id) {
  return {
    id,
    name,
    position: 0,
    divisions: [],
    registrationFeeCents: null,
    registrationFeeCurrency: null,
  };
}

function team(id: string, categoryId: string, name = id) {
  return { id, categoryId, name };
}

async function setup(data: {
  categories: ReturnType<typeof category>[];
  venues: { id: string; name: string; fields: { id: string }[] }[];
  teams: ReturnType<typeof team>[];
  requireFields?: boolean;
  registrationsOpen?: boolean;
}) {
  let nextId = 1;
  const tournaments = {
    listCategories: vi.fn().mockResolvedValue(data.categories),
    listVenues: vi.fn().mockResolvedValue(data.venues),
    createCategory: vi.fn((_o: string, _t: string, name: string) =>
      Promise.resolve(category(`new-${nextId++}`, name)),
    ),
    createVenue: vi.fn().mockResolvedValue({ id: 'venue-new', name: 'Stade', fields: [] }),
    createField: vi.fn().mockResolvedValue({ id: 'field' }),
  };
  const teams = {
    listTeams: vi.fn().mockResolvedValue(data.teams),
    createTeam: vi.fn().mockResolvedValue({ id: 'team' }),
  };
  await TestBed.configureTestingModule({
    imports: [
      TranslocoTestingModule.forRoot({
        langs: { fr: {} },
        translocoConfig: { defaultLang: 'fr' },
        preloadLangs: true,
      }),
    ],
    providers: [
      { provide: TournamentsService, useValue: tournaments },
      { provide: TeamsService, useValue: teams },
      {
        provide: RegistrationsService,
        useValue: {
          getSettings: vi.fn().mockResolvedValue({ open: data.registrationsOpen ?? false }),
        },
      },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(PrerequisitesDialog);
  fixture.componentRef.setInput('organizationId', 'org');
  fixture.componentRef.setInput('tournamentId', 'tour');
  fixture.componentRef.setInput('requireFields', data.requireFields ?? true);
  const closed = vi.fn();
  const completed = vi.fn();
  fixture.componentInstance.closed.subscribe(closed);
  fixture.componentInstance.completed.subscribe(completed);
  fixture.detectChanges();
  await wait();
  fixture.detectChanges();
  // Protected members, driven directly like the template does.
  const dialog = fixture.componentInstance as unknown as {
    categoryNames: { set(v: string): void };
    venueName: { set(v: string): void };
    fieldCount: { set(v: string): void };
    teamCount: { set(v: string): void; (): string };
    canSubmit(): boolean;
    submit(): Promise<void>;
  };
  return { fixture, dialog, tournaments, teams, closed, completed };
}

describe('PrerequisitesDialog', () => {
  it('parses comma, semicolon or line separated names, without blanks or duplicates', () => {
    expect(parseNames(' U11, U13 ;\nSeniors,, u11 ')).toEqual(['U11', 'U13', 'Seniors']);
  });

  it('numbers new placeholder teams after the highest existing one', () => {
    expect(nextPlaceholderNumber([])).toBe(1);
    expect(nextPlaceholderNumber([{ name: 'Équipe 3' }, { name: 'FC Nantes' }])).toBe(4);
  });

  it('closes itself, unseen, when nothing is missing', async () => {
    const { fixture, closed } = await setup({
      categories: [category('c1')],
      venues: [{ id: 'v1', name: 'Stade', fields: [{ id: 'f1' }] }],
      teams: [team('t1', 'c1'), team('t2', 'c1')],
    });
    expect(closed).toHaveBeenCalledWith(false);
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).toBeNull();
  });

  it('does not ask for fields where they are not needed', async () => {
    const { closed, tournaments } = await setup({
      categories: [category('c1')],
      venues: [],
      teams: [team('t1', 'c1'), team('t2', 'c1')],
      requireFields: false,
    });
    expect(closed).toHaveBeenCalledWith(false);
    expect(tournaments.listVenues).not.toHaveBeenCalled();
  });

  it('creates the missing categories, venue, fields and teams', async () => {
    const { fixture, dialog, tournaments, teams, completed } = await setup({
      categories: [],
      venues: [],
      teams: [],
    });
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).not.toBeNull();
    expect(dialog.canSubmit()).toBe(false);

    dialog.categoryNames.set('U11, U13');
    dialog.venueName.set('Stade municipal');
    dialog.fieldCount.set('2');
    dialog.teamCount.set('3');
    expect(dialog.canSubmit()).toBe(true);
    await dialog.submit();

    expect(tournaments.createCategory.mock.calls.map((call) => call[2])).toEqual(['U11', 'U13']);
    expect(tournaments.createVenue).toHaveBeenCalledWith('org', 'tour', {
      name: 'Stade municipal',
    });
    expect(tournaments.createField).toHaveBeenCalledTimes(2);
    expect(teams.createTeam.mock.calls.map((call) => call[2])).toEqual([
      { name: 'Équipe 1', categoryId: 'new-1' },
      { name: 'Équipe 2', categoryId: 'new-1' },
      { name: 'Équipe 3', categoryId: 'new-1' },
      { name: 'Équipe 4', categoryId: 'new-2' },
      { name: 'Équipe 5', categoryId: 'new-2' },
      { name: 'Équipe 6', categoryId: 'new-2' },
    ]);
    expect(completed).toHaveBeenCalled();
  });

  it('adds fields to the existing venue and leaves teams alone when no count is given', async () => {
    const { dialog, tournaments, teams, completed } = await setup({
      categories: [category('c1')],
      venues: [{ id: 'v1', name: 'Stade', fields: [] }],
      teams: [team('t1', 'c1')],
    });
    dialog.fieldCount.set('1');
    await dialog.submit();
    expect(tournaments.createVenue).not.toHaveBeenCalled();
    expect(tournaments.createField).toHaveBeenCalledWith('org', 'tour', 'v1', expect.anything());
    expect(teams.createTeam).not.toHaveBeenCalled();
    expect(completed).toHaveBeenCalled();
  });

  it('tops a short category up to the count, not beyond', async () => {
    const { dialog, teams } = await setup({
      categories: [category('c1'), category('c2')],
      venues: [{ id: 'v1', name: 'Stade', fields: [{ id: 'f1' }] }],
      teams: [team('t1', 'c1', 'Équipe 1'), team('t2', 'c2'), team('t3', 'c2')],
    });
    // Only teams are missing: nothing to save until a count is given.
    expect(dialog.canSubmit()).toBe(false);
    dialog.teamCount.set('4');
    expect(dialog.canSubmit()).toBe(true);
    await dialog.submit();
    expect(teams.createTeam.mock.calls.map((call) => call[2])).toEqual([
      { name: 'Équipe 2', categoryId: 'c1' },
      { name: 'Équipe 3', categoryId: 'c1' },
      { name: 'Équipe 4', categoryId: 'c1' },
    ]);
  });

  it('prefills the planned number of teams, only while registrations are closed', async () => {
    const planned = { ...category('c1'), maxTeams: 16 };
    const base = {
      categories: [planned, { ...category('c2'), maxTeams: 16 }],
      venues: [{ id: 'v1', name: 'Stade', fields: [{ id: 'f1' }] }],
      teams: [],
    };
    const closedReg = await setup(base);
    expect(closedReg.dialog.teamCount()).toBe('16');
    TestBed.resetTestingModule();
    const openReg = await setup({ ...base, registrationsOpen: true });
    // Places for online registrations: no placeholder teams suggested.
    expect(openReg.dialog.teamCount()).toBe('');
  });
});
