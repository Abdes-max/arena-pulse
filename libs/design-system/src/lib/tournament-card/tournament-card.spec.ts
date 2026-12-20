import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TournamentCard } from './tournament-card';

@Component({
  imports: [TournamentCard],
  template: `
    <ap-tournament-card
      [name]="'Coupe de printemps'"
      [sportName]="'Football'"
      [startDate]="startDate"
      [endDate]="endDate"
      [isOnline]="isOnline"
      [location]="location"
      [organizerName]="organizerName"
      [registrationLabel]="registrationLabel"
      [registrationFull]="registrationFull"
      [winners]="winners"
    />
  `,
})
class HostComponent {
  startDate: string | null = null;
  endDate: string | null = null;
  isOnline = false;
  location: string | null = null;
  organizerName: string | null = null;
  registrationLabel: string | null = null;
  registrationFull = false;
  winners: { teamName: string; logoUrl: string | null }[] = [];
}

function isoDay(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `${day}T00:00:00.000Z`;
}

describe('TournamentCard', () => {
  it.each([
    [7, 7, 'À venir'],
    [0, 0, 'En cours'],
    [-1, 1, 'En cours'],
    [-3, -2, 'Passé'],
  ])('labels a tournament from day %i to day %i as %s', (start, end, label) => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.startDate = isoDay(start);
    fixture.componentInstance.endDate = isoDay(end);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.ap-timing-pill').textContent.trim()).toBe(label);
  });

  it('shows a full registration band in red', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.registrationLabel = 'Complet (16/16)';
    fixture.componentInstance.registrationFull = true;
    fixture.detectChanges();

    const tag = fixture.nativeElement.querySelector('.ap-tournament-card__tag');
    expect(tag.textContent).toContain('Complet (16/16)');
    expect(tag.classList.contains('ap-tournament-card__tag--full')).toBe(true);
  });

  it('shows a single date when start and end are the same day', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.startDate = '2026-09-12T00:00:00.000Z';
    fixture.componentInstance.endDate = '2026-09-12T00:00:00.000Z';
    fixture.detectChanges();

    const dates = fixture.nativeElement.querySelector('.ap-tournament-card__dates').textContent;
    expect(dates).not.toContain('–');
  });

  it('shows a date range when start and end differ', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.startDate = '2026-09-12T00:00:00.000Z';
    fixture.componentInstance.endDate = '2026-09-14T00:00:00.000Z';
    fixture.detectChanges();

    const dates = fixture.nativeElement.querySelector('.ap-tournament-card__dates').textContent;
    expect(dates).toContain('–');
  });

  it('omits the dates line entirely when no startDate is known', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.ap-tournament-card__dates')).toBeNull();
  });

  it('shows "En ligne" instead of a location for an online tournament', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.isOnline = true;
    fixture.componentInstance.location = 'Gymnase municipal';
    fixture.detectChanges();

    const location = fixture.nativeElement.querySelector('.ap-tournament-card__location');
    expect(location.textContent.trim()).toBe('En ligne');
  });

  it('shows the physical location when not online', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.location = 'Gymnase municipal';
    fixture.detectChanges();

    const location = fixture.nativeElement.querySelector('.ap-tournament-card__location');
    expect(location.textContent.trim()).toBe('Gymnase municipal');
  });

  it('omits the location line when there is none and the tournament is not online', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.ap-tournament-card__location')).toBeNull();
  });

  it('shows the organizer name when provided', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.organizerName = 'Ada Tournaments';
    fixture.detectChanges();

    const organizer = fixture.nativeElement.querySelector('.ap-tournament-card__organizer');
    expect(organizer.textContent.trim()).toBe('Ada Tournaments');
  });

  it('omits the organizer line when none is provided', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.ap-tournament-card__organizer')).toBeNull();
  });

  it('shows the winner logo alone (« Vainqueur » for screen readers), or its name without one', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.winners = [{ teamName: 'Lions', logoUrl: '/logo.png' }];
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.ap-tournament-card__winners')?.getAttribute('aria-label')).toBe(
      'Vainqueur',
    );
    expect(el.querySelector('.ap-tournament-card__winner-logo')?.getAttribute('alt')).toBe('Lions');

    const noLogo = TestBed.createComponent(HostComponent);
    noLogo.componentInstance.winners = [
      { teamName: 'Lions', logoUrl: null },
      { teamName: 'Ours', logoUrl: null },
    ];
    noLogo.detectChanges();
    const names = Array.from(
      (noLogo.nativeElement as HTMLElement).querySelectorAll('.ap-tournament-card__winner-name'),
    ).map((n) => n.textContent?.trim());
    expect(names).toEqual(['Lions', 'Ours']);
    expect(
      (noLogo.nativeElement as HTMLElement)
        .querySelector('.ap-tournament-card__winners')
        ?.getAttribute('aria-label'),
    ).toBe('Vainqueurs');
  });
});
