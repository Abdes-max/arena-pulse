import type { Category, CompetitionScope } from './models';

/** Builds the available organizer competitions in category/division order. */
export function buildCompetitionScopes(
  categories: Pick<Category, 'id' | 'divisions'>[],
  divisionsAsSeparateCompetitions: boolean,
  categoryIdsWithUnassignedTeams: ReadonlySet<string>,
): CompetitionScope[] {
  const scopes: CompetitionScope[] = [];

  for (const category of categories) {
    const addScope = (divisionId: string | null) =>
      scopes.push({
        categoryId: category.id,
        divisionId,
        key: `${category.id}|${divisionId ?? 'none'}`,
      });

    if (!divisionsAsSeparateCompetitions || category.divisions.length === 0) {
      addScope(null);
      continue;
    }

    for (const division of category.divisions) addScope(division.id);
    if (categoryIdsWithUnassignedTeams.has(category.id)) addScope(null);
  }

  return scopes;
}
