// Same as apps/web/src/app/pages/tv/tv-rotations.ts -- keep in sync.
import { Match } from 'shared-models';

export interface Rotation {
  key: string;
  startTime: string;
  matches: Match[];
  competitionKey?: string;
  categoryName?: string;
  divisionName?: string | null;
  categoryHasDivisions?: boolean;
  isUnscheduled?: boolean;
}

const FINISHED = new Set(['COMPLETED', 'FORFEITED', 'CANCELLED']);

/** Groups scheduled matches by kickoff time -- one group per "série" every field plays together. */
export function groupRotations(
  matches: readonly Match[],
  competitionKeyForMatch?: (match: Match) => string | undefined,
): Rotation[] {
  const byStart = new Map<
    string,
    { start: number | null; competitionKey?: string; matches: Match[] }
  >();
  for (const match of matches) {
    const competitionKey = competitionKeyForMatch?.(match);
    if (!match.timeSlot) {
      if (competitionKeyForMatch) {
        const key = `${competitionKey ?? ''}|unscheduled`;
        const group = byStart.get(key) ?? { start: null, competitionKey, matches: [] };
        group.matches.push(match);
        byStart.set(key, group);
      }
      continue;
    }
    const start = new Date(match.timeSlot.startTime).getTime();
    const key = `${competitionKey ?? ''}|${start}`;
    const group = byStart.get(key) ?? { start, competitionKey, matches: [] };
    group.matches.push(match);
    byStart.set(key, group);
  }
  return [...byStart.values()]
    .sort(
      (a, b) =>
        (a.start ?? Number.MAX_SAFE_INTEGER) - (b.start ?? Number.MAX_SAFE_INTEGER) ||
        (a.competitionKey ?? '').localeCompare(b.competitionKey ?? ''),
    )
    .map(({ start, competitionKey, matches: group }) => ({
      key: `${competitionKey ?? ''}|${start === null ? 'unscheduled' : start}`,
      startTime: start === null ? '' : new Date(start).toISOString(),
      ...(competitionKeyForMatch ? { competitionKey } : {}),
      isUnscheduled: start === null,
      matches: [...group].sort((a, b) =>
        (a.timeSlot?.field.name ?? '').localeCompare(b.timeSlot?.field.name ?? '', undefined, {
          numeric: true,
        }),
      ),
    }));
}

/**
 * What the TV screen shows: the rotation being played (a live match in it,
 * or the latest one already kicked off that isn't finished) and the one
 * after it. Before the first kickoff there's no current one, only "next".
 */
export function pickCurrentAndNext(
  rotations: readonly Rotation[],
  now: Date,
): { current: Rotation | null; next: Rotation | null } {
  const isFinished = (rotation: Rotation) =>
    rotation.matches.every((match) => FINISHED.has(match.status));
  const scheduled = rotations.filter((rotation) => !rotation.isUnscheduled);

  let currentIndex = scheduled.findIndex((rotation) =>
    rotation.matches.some((match) => match.status === 'LIVE'),
  );
  if (currentIndex === -1) {
    for (let i = scheduled.length - 1; i >= 0; i--) {
      if (new Date(scheduled[i].startTime) <= now && !isFinished(scheduled[i])) {
        currentIndex = i;
        break;
      }
    }
  }
  if (currentIndex >= 0) {
    // Rotations aren't always entered in order -- skip any later one that
    // was already played instead of announcing it as "up next".
    const next = scheduled.slice(currentIndex + 1).find((rotation) => !isFinished(rotation));
    return { current: scheduled[currentIndex], next: next ?? null };
  }
  const nextIndex = scheduled.findIndex(
    (rotation) => new Date(rotation.startTime) > now && !isFinished(rotation),
  );
  return { current: null, next: nextIndex >= 0 ? scheduled[nextIndex] : null };
}
