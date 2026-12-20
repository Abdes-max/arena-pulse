import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatchCard, MatchCardVariant } from './match-card';

@Component({
  imports: [MatchCard],
  template: `
    <ap-match-card
      [variant]="variant"
      [homeTeam]="{ name: 'Vento FC' }"
      [awayTeam]="{ name: 'Atlas United' }"
      [homeScore]="homeScore"
      [awayScore]="awayScore"
      [homePenalty]="homePenalty"
      [awayPenalty]="awayPenalty"
      [kickoff]="kickoff"
      [competitionLabel]="'Poule A'"
      [highlightWinner]="highlightWinner"
    />
  `,
})
class HostComponent {
  variant: MatchCardVariant = 'compact';
  homeScore: number | undefined;
  awayScore: number | undefined;
  homePenalty: number | null = null;
  awayPenalty: number | null = null;
  kickoff: string | undefined;
  highlightWinner = false;
}

describe('MatchCard', () => {
  it('shows a kickoff time and no score for an upcoming match', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.variant = 'upcoming';
    fixture.componentInstance.kickoff = '15:30';
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent;
    expect(text).toContain('15:30');
    expect(fixture.nativeElement.querySelectorAll('.ap-match-card__score').length).toBe(0);
  });

  it('marks the higher-scoring team as the winner', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.variant = 'result';
    fixture.componentInstance.homeScore = 3;
    fixture.componentInstance.awayScore = 1;
    fixture.detectChanges();

    const teams = fixture.nativeElement.querySelectorAll('.ap-match-card__team');
    expect(teams[0].classList.contains('ap-match-card__team--winner')).toBe(true);
    expect(teams[1].classList.contains('ap-match-card__team--winner')).toBe(false);
  });

  it('after a draw, the penalty shootout picks the winner and shows small', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.variant = 'result';
    fixture.componentInstance.homeScore = 0;
    fixture.componentInstance.awayScore = 0;
    fixture.componentInstance.homePenalty = 2;
    fixture.componentInstance.awayPenalty = 0;
    fixture.detectChanges();

    const teams = fixture.nativeElement.querySelectorAll('.ap-match-card__team');
    expect(teams[0].classList.contains('ap-match-card__team--winner')).toBe(true);
    expect(teams[1].classList.contains('ap-match-card__team--winner')).toBe(false);
    const penalties = fixture.nativeElement.querySelectorAll('.ap-match-card__penalty');
    expect([...penalties].map((p: Element) => p.textContent?.trim())).toEqual(['(2)', '(0)']);
  });

  it('shows no shootout score when the match was not a draw', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.variant = 'result';
    fixture.componentInstance.homeScore = 1;
    fixture.componentInstance.awayScore = 2;
    fixture.componentInstance.homePenalty = 4;
    fixture.componentInstance.awayPenalty = 3;
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelectorAll('.ap-match-card__penalty').length).toBe(0);
    const teams = fixture.nativeElement.querySelectorAll('.ap-match-card__team');
    expect(teams[1].classList.contains('ap-match-card__team--winner')).toBe(true);
  });

  it('shows a green "Terminé" badge for a completed match', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.variant = 'result';
    fixture.componentInstance.homeScore = 2;
    fixture.componentInstance.awayScore = 1;
    fixture.detectChanges();

    const badge = fixture.nativeElement.querySelector('ap-badge[data-status="finished"]');
    expect(badge).not.toBeNull();
  });

  it('does not show the "Terminé" badge for a live match, even with a score entered', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.variant = 'live';
    fixture.componentInstance.homeScore = 2;
    fixture.componentInstance.awayScore = 1;
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('ap-badge[data-status="finished"]')).toBeNull();
  });

  it('declares no winner on a draw', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.homeScore = 2;
    fixture.componentInstance.awayScore = 2;
    fixture.detectChanges();

    const winners = fixture.nativeElement.querySelectorAll('.ap-match-card__team--winner');
    expect(winners.length).toBe(0);
  });

  it('reflects the variant as a host attribute so each context can be styled differently', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.variant = 'featured';
    fixture.detectChanges();

    const host = fixture.nativeElement.querySelector('ap-match-card');
    expect(host.getAttribute('data-variant')).toBe('featured');
  });

  it('has no highlight-winner attribute by default', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();

    const host = fixture.nativeElement.querySelector('ap-match-card');
    expect(host.hasAttribute('data-highlight-winner')).toBe(false);
  });

  it('reflects highlightWinner as a host attribute when enabled', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.highlightWinner = true;
    fixture.detectChanges();

    const host = fixture.nativeElement.querySelector('ap-match-card');
    expect(host.hasAttribute('data-highlight-winner')).toBe(true);
  });
});
