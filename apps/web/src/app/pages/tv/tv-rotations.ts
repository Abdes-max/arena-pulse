import { Match } from 'shared-models';

export interface Rotation {
  /** Stable identity for one competition at one kickoff time. */
  key: string;
  startTime: string;
  competitionKey?: string;
  isUnscheduled: boolean;
  matches: Match[];
}

const FINISHED = new Set(['COMPLETED', 'FORFEITED', 'CANCELLED']);

/** Groups scheduled matches by kickoff time -- one group per "série" every field plays together. */
export function groupRotations(
  matches: readonly Match[],
  competitionKey?: (match: Match) => string | undefined,
): Rotation[] {
  const byStart = new Map<
    string,
    { start: number | null; competitionKey?: string; matches: Match[] }
  >();
  for (const match of matches) {
    const scope = competitionKey?.(match);
    if (!match.timeSlot) {
      if (competitionKey) {
        const key = `${scope ?? ''}\u0000unscheduled`;
        const group = byStart.get(key) ?? { start: null, competitionKey: scope, matches: [] };
        group.matches.push(match);
        byStart.set(key, group);
      }
      continue;
    }
    const start = new Date(match.timeSlot.startTime).getTime();
    const key = `${scope ?? ''}\u0000${start}`;
    const group = byStart.get(key) ?? { start, competitionKey: scope, matches: [] };
    group.matches.push(match);
    byStart.set(key, group);
  }
  return [...byStart.entries()]
    .sort(([aKey, a], [bKey, b]) => {
      if (a.start === null && b.start !== null) return 1;
      if (a.start !== null && b.start === null) return -1;
      if (a.start !== null && b.start !== null && a.start !== b.start) {
        return a.start - b.start;
      }
      return (
        (a.competitionKey ?? '').localeCompare(b.competitionKey ?? '') || aKey.localeCompare(bKey)
      );
    })
    .map(([key, group]) => ({
      key,
      competitionKey: group.competitionKey,
      isUnscheduled: group.start === null,
      startTime: group.start === null ? '' : new Date(group.start).toISOString(),
      matches: [...group.matches].sort((a, b) =>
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
  rotations = rotations.filter((rotation) => !rotation.isUnscheduled);
  const isFinished = (rotation: Rotation) =>
    rotation.matches.every((match) => FINISHED.has(match.status));

  let currentIndex = rotations.findIndex((rotation) =>
    rotation.matches.some((match) => match.status === 'LIVE'),
  );
  if (currentIndex === -1) {
    for (let i = rotations.length - 1; i >= 0; i--) {
      if (new Date(rotations[i].startTime) <= now && !isFinished(rotations[i])) {
        currentIndex = i;
        break;
      }
    }
  }
  if (currentIndex >= 0) {
    // Rotations aren't always entered in order -- skip any later one that
    // was already played instead of announcing it as "up next".
    const next = rotations.slice(currentIndex + 1).find((rotation) => !isFinished(rotation));
    return { current: rotations[currentIndex], next: next ?? null };
  }
  const nextIndex = rotations.findIndex(
    (rotation) => new Date(rotation.startTime) > now && !isFinished(rotation),
  );
  return { current: null, next: nextIndex >= 0 ? rotations[nextIndex] : null };
}
