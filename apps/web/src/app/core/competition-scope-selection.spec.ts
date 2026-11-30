import { CompetitionScope } from 'shared-models';
import { describe, expect, it } from 'vitest';
import {
  filterByCompetitionScopes,
  parseCompetitionScopeSelection,
  resolveCompetitionScopeSelection,
  toggleCompetitionScopeSelection,
} from './competition-scope-selection';

const scopes: CompetitionScope[] = [
  { categoryId: 'a', divisionId: null, key: 'a|none' },
  { categoryId: 'b', divisionId: null, key: 'b|none' },
];

describe('competition scope selection', () => {
  it('treats no serialized selection as all scopes', () => {
    expect(parseCompetitionScopeSelection(scopes, null)).toEqual([]);
  });

  it('restores multiple scopes from a serialized selection', () => {
    expect(parseCompetitionScopeSelection(scopes, 'b|none,a|none')).toEqual(['a|none', 'b|none']);
  });

  it('treats an invalid serialized selection as all scopes', () => {
    expect(parseCompetitionScopeSelection(scopes, 'unknown')).toEqual([]);
  });

  it('selects only the clicked scope when starting from all', () => {
    expect(toggleCompetitionScopeSelection(scopes, [], 'a|none')).toEqual(['a|none']);
  });

  it('returns to all scopes when the last selected scope is cleared', () => {
    expect(toggleCompetitionScopeSelection(scopes, ['a|none'], 'a|none')).toEqual([]);
  });

  it('allows multiple scopes and preserves other selected scopes when toggled', () => {
    expect(toggleCompetitionScopeSelection(scopes, ['a|none'], 'b|none')).toEqual([
      'a|none',
      'b|none',
    ]);
  });

  it('resolves an empty selection to every available scope', () => {
    expect(resolveCompetitionScopeSelection(scopes, [])).toEqual(scopes);
  });

  it('resolves selected keys to only their matching scopes', () => {
    expect(resolveCompetitionScopeSelection(scopes, ['b|none'])).toEqual([scopes[1]]);
  });

  it('filters teams to the selected category and division scopes', () => {
    const teams = [
      { id: '1', categoryId: 'a', divisionId: null },
      { id: '2', categoryId: 'b', divisionId: null },
      { id: '3', categoryId: 'c', divisionId: null },
    ];
    expect(filterByCompetitionScopes(teams, [scopes[0], scopes[1]]).map(({ id }) => id)).toEqual([
      '1',
      '2',
    ]);
  });
});
