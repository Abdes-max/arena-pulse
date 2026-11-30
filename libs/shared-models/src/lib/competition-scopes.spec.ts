import { buildCompetitionScopes } from './competition-scopes';

describe('buildCompetitionScopes', () => {
  it('creates one null-division scope per category when divisions are not separate', () => {
    expect(
      buildCompetitionScopes(
        [
          { id: 'cat-a', divisions: [{ id: 'div-a', name: 'A', colorHex: null, position: 0 }] },
          { id: 'cat-b', divisions: [] },
        ],
        false,
        new Set(['cat-a']),
      ),
    ).toEqual([
      { categoryId: 'cat-a', divisionId: null, key: 'cat-a|none' },
      { categoryId: 'cat-b', divisionId: null, key: 'cat-b|none' },
    ]);
  });

  it('creates one null-division scope when a separated category has no divisions', () => {
    expect(buildCompetitionScopes([{ id: 'cat-a', divisions: [] }], true, new Set())).toEqual([
      { categoryId: 'cat-a', divisionId: null, key: 'cat-a|none' },
    ]);
  });

  it('creates division scopes and only adds the null scope for categories with unassigned teams', () => {
    expect(
      buildCompetitionScopes(
        [
          {
            id: 'cat-a',
            divisions: [
              { id: 'div-a', name: 'A', colorHex: null, position: 0 },
              { id: 'div-b', name: 'B', colorHex: null, position: 1 },
            ],
          },
          {
            id: 'cat-b',
            divisions: [{ id: 'div-c', name: 'C', colorHex: null, position: 0 }],
          },
        ],
        true,
        new Set(['cat-a']),
      ),
    ).toEqual([
      { categoryId: 'cat-a', divisionId: 'div-a', key: 'cat-a|div-a' },
      { categoryId: 'cat-a', divisionId: 'div-b', key: 'cat-a|div-b' },
      { categoryId: 'cat-a', divisionId: null, key: 'cat-a|none' },
      { categoryId: 'cat-b', divisionId: 'div-c', key: 'cat-b|div-c' },
    ]);
  });
});
