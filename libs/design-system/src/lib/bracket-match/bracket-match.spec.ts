import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BracketMatch } from './bracket-match';

@Component({
  imports: [BracketMatch],
  template: `
    <ap-bracket-match
      [homeTeam]="{ name: 'Vento FC' }"
      [awayTeam]="{ name: 'Atlas United' }"
      [homeScore]="homeScore"
      [awayScore]="awayScore"
      [homePenalty]="homePenalty"
      [awayPenalty]="awayPenalty"
      [forfeitedTeamName]="forfeitedTeamName"
    />
  `,
})
class HostComponent {
  homeScore: number | undefined;
  awayScore: number | undefined;
  homePenalty: number | null = null;
  awayPenalty: number | null = null;
  forfeitedTeamName: string | undefined;
}

describe('BracketMatch', () => {
  it('after a draw, the penalty shootout picks the winner and shows small', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.homeScore = 1;
    fixture.componentInstance.awayScore = 1;
    fixture.componentInstance.homePenalty = 2;
    fixture.componentInstance.awayPenalty = 3;
    fixture.detectChanges();

    const teams = fixture.nativeElement.querySelectorAll('.ap-bracket-match__team');
    expect(teams[0].classList.contains('ap-bracket-match__team--winner')).toBe(false);
    expect(teams[1].classList.contains('ap-bracket-match__team--winner')).toBe(true);
    const penalties = fixture.nativeElement.querySelectorAll('.ap-bracket-match__penalty');
    expect([...penalties].map((p: Element) => p.textContent?.trim())).toEqual(['(2)', '(3)']);
  });

  it('shows no score when the match has not been played', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelectorAll('.ap-bracket-match__score').length).toBe(0);
  });

  it('marks the higher-scoring team as the winner', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.homeScore = 3;
    fixture.componentInstance.awayScore = 1;
    fixture.detectChanges();

    const teams = fixture.nativeElement.querySelectorAll('.ap-bracket-match__team');
    expect(teams[0].classList.contains('ap-bracket-match__team--winner')).toBe(true);
    expect(teams[1].classList.contains('ap-bracket-match__team--winner')).toBe(false);
  });

  it('declares no winner on a draw', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.homeScore = 2;
    fixture.componentInstance.awayScore = 2;
    fixture.detectChanges();

    const winners = fixture.nativeElement.querySelectorAll('.ap-bracket-match__team--winner');
    expect(winners.length).toBe(0);
  });

  it('shows a forfeit notice when a team forfeited', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.forfeitedTeamName = 'Atlas United';
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Forfait');
    expect(text).toContain('Atlas United');
  });
});
