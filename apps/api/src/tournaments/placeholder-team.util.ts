/** Prefix used by the quick plateau flow for unclaimed team slots. */
export const PLACEHOLDER_TEAM_NAME_PREFIX = 'Équipe ';

/** Returns the slot number for a generated placeholder name, or null for a real team. */
export function placeholderTeamNumber(name: string): number | null {
  const match = /^Équipe (\d+)$/.exec(name.trim());
  return match ? Number(match[1]) : null;
}
