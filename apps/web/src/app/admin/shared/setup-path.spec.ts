import { describe, expect, it } from 'vitest';
import { nextSetupPathStep, setupPathSteps } from './tournament-submenu';

const stats = (categoriesCount: number, teamsCount: number, total: number, scheduled: number) => ({
  categoriesCount,
  teamsCount,
  matches: { total, scheduled },
});

describe('setup path', () => {
  it('ticks each step from the tournament stats', () => {
    const steps = setupPathSteps('t1', stats(2, 1, 0, 0), false);
    expect(steps.map((step) => [step.key, step.done])).toEqual([
      ['infos', true],
      ['teams', false],
      ['structure', false],
      ['schedule', false],
      ['publish', false],
    ]);
    expect(setupPathSteps('t1', stats(2, 8, 12, 12), true).every((step) => step.done)).toBe(true);
  });

  it('leads to the next step to do after the current page', () => {
    const steps = setupPathSteps('t1', stats(1, 0, 0, 0), false);
    // On Équipes (not done yet): onwards to the format, not the page itself.
    expect(nextSetupPathStep(steps, '/admin/tournaments/t1/teams')?.key).toBe('structure');
    // On Infos: the teams.
    expect(nextSetupPathStep(steps, '/admin/tournaments/t1')?.key).toBe('teams');
    // Elsewhere (Scores): the first step to do.
    expect(nextSetupPathStep(steps, '/admin/tournaments/t1/scores?x=1')?.key).toBe('teams');
  });

  it('goes back to a missed step from the last page, nothing once all is done', () => {
    const steps = setupPathSteps('t1', stats(1, 1, 4, 4), false);
    expect(nextSetupPathStep(steps, '/admin/tournaments/t1/review')?.key).toBe('teams');
    const done = setupPathSteps('t1', stats(1, 4, 4, 4), true);
    expect(nextSetupPathStep(done, '/admin/tournaments/t1')).toBeNull();
  });
});
