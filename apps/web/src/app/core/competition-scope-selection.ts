import { CompetitionScope } from 'shared-models';

export function parseCompetitionScopeSelection(
  scopes: CompetitionScope[],
  serializedKeys: string | null,
): string[] {
  if (serializedKeys === null) return [];
  const keys = new Set(serializedKeys.split(',').filter(Boolean));
  return scopes.filter((scope) => keys.has(scope.key)).map(({ key }) => key);
}

export function toggleCompetitionScopeSelection(
  scopes: CompetitionScope[],
  selectedKeys: string[],
  key: string,
): string[] {
  if (scopes.length < 2) return [];
  const scope = scopes.find((item) => item.key === key);
  if (!scope) return selectedKeys;
  if (selectedKeys.length === 0) return [key];
  const next = selectedKeys.includes(key)
    ? selectedKeys.filter((selectedKey) => selectedKey !== key)
    : [...selectedKeys, scope.key];
  return next;
}

export function resolveCompetitionScopeSelection(
  scopes: CompetitionScope[],
  selectedKeys: string[],
): CompetitionScope[] {
  return selectedKeys.length ? scopes.filter((scope) => selectedKeys.includes(scope.key)) : scopes;
}

export function filterByCompetitionScopes<
  T extends { categoryId: string; divisionId: string | null },
>(items: T[], scopes: CompetitionScope[]): T[] {
  const selectedKeys = new Set(scopes.map(({ key }) => key));
  return items.filter((item) =>
    selectedKeys.has(`${item.categoryId}|${item.divisionId ?? 'none'}`),
  );
}
