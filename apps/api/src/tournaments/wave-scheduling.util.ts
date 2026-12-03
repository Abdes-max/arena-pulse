import { timeRangesOverlap } from './time-overlap.util';
import { RotationSlot, Pairing } from './rotation-scheduling.util';

/**
 * One "vague": matches played at the same time, one per field (the first
 * `items.length` fields of the list), followed by a break before the next
 * wave starts.
 */
export interface Wave<T> {
  items: T[];
  matchMinutes: number;
  breakMinutes: number;
}

/** A time range already taken on a field (another category's match, a manual slot...). */
export interface BusyInterval {
  fieldId: string;
  start: Date;
  end: Date;
}

export interface PlacedItem<T> {
  item: T;
  fieldId: string;
  start: Date;
  end: Date;
}

export interface WavePlacement<T> {
  placed: PlacedItem<T>[];
  /** End of the last placed match, or null when nothing was placed. */
  lastEnd: Date | null;
  /** Where the next wave would start (last wave's start + match + break). */
  next: Date;
}

const MINUTE_MS = 60_000;

/**
 * Places waves one after the other from `start`, each on the first fields of
 * `fieldIds`. A wave whose fields are not all free for its whole duration is
 * pushed after the latest overlapping busy range (plus its break), so two
 * categories -- or two divisions -- never share a field at the same time.
 * Waves never overlap each other either: a team can't be in two at once.
 */
export function placeWaves<T>(
  waves: readonly Wave<T>[],
  fieldIds: readonly string[],
  start: Date,
  busy: readonly BusyInterval[] = [],
  options: { balanceFields?: boolean } = {},
): WavePlacement<T> {
  if (fieldIds.length === 0) {
    throw new Error('At least one field is required');
  }
  const taken = [...busy];
  const placed: PlacedItem<T>[] = [];
  let cursor = start.getTime();
  let lastEnd: number | null = null;
  const balancer = options.balanceFields ? new FieldBalancer() : null;

  for (const wave of waves) {
    if (wave.items.length === 0) {
      continue;
    }
    if (wave.items.length > fieldIds.length) {
      throw new Error('A wave cannot hold more matches than fields');
    }
    const fields = fieldIds.slice(0, wave.items.length);
    const matchMs = wave.matchMinutes * MINUTE_MS;
    let at = cursor;
    for (;;) {
      const startAt = new Date(at);
      const endAt = new Date(at + matchMs);
      const clashes = taken.filter(
        (range) =>
          fields.includes(range.fieldId) &&
          timeRangesOverlap(startAt, endAt, range.start, range.end),
      );
      if (clashes.length === 0) {
        break;
      }
      const latestEnd = Math.max(
        ...clashes.map((range) => range.end.getTime()),
      );
      at = latestEnd + wave.breakMinutes * MINUTE_MS;
    }

    const assigned = balancer ? balancer.assign(wave.items, fields) : fields;
    wave.items.forEach((item, index) => {
      const slot = {
        item,
        fieldId: assigned[index],
        start: new Date(at),
        end: new Date(at + matchMs),
      };
      placed.push(slot);
      taken.push({ fieldId: slot.fieldId, start: slot.start, end: slot.end });
    });
    lastEnd = at + matchMs;
    cursor = at + matchMs + wave.breakMinutes * MINUTE_MS;
  }

  return {
    placed,
    lastEnd: lastEnd === null ? null : new Date(lastEnd),
    next: new Date(cursor),
  };
}

/** The teams of a wave item, when it carries them (pool fixture, seeded knockout slot). */
function teamsOf(item: unknown): string[] {
  const source =
    (item as { slotDef?: { homeTeamId?: unknown; awayTeamId?: unknown } })
      ?.slotDef ?? (item as { homeTeamId?: unknown; awayTeamId?: unknown });
  return [source?.homeTeamId, source?.awayTeamId].filter(
    (id): id is string => typeof id === 'string',
  );
}

/**
 * « Répartir les équipes sur tous les terrains »: within a wave, each match
 * takes the field its teams have played on least so far (then the field
 * used least overall), so a team doesn't stay on field 1 all day. The set
 * of fields a wave uses doesn't change, only who plays where.
 */
export class FieldBalancer {
  private readonly byTeam = new Map<string, Map<string, number>>();
  private readonly byField = new Map<string, number>();

  assign<T>(items: readonly T[], fields: readonly string[]): string[] {
    const teams = items.map((item) => teamsOf(item));
    // Cost of a team playing again on a field: grows with how often it
    // already did, so repeats are spread rather than piled on one team.
    const cost = (index: number, fieldId: string) =>
      teams[index].reduce((sum, team) => {
        const played = this.byTeam.get(team)?.get(fieldId) ?? 0;
        return sum + played * played * 1000;
      }, 0) + (this.byField.get(fieldId) ?? 0);
    const result =
      fields.length <= 6
        ? this.bestPermutation(items.length, fields, cost)
        : this.greedy(items.length, fields, cost);
    result.forEach((fieldId, index) => {
      this.byField.set(fieldId, (this.byField.get(fieldId) ?? 0) + 1);
      for (const team of teams[index]) {
        const counts = this.byTeam.get(team) ?? new Map<string, number>();
        counts.set(fieldId, (counts.get(fieldId) ?? 0) + 1);
        this.byTeam.set(team, counts);
      }
    });
    return result;
  }

  /** Every way to seat the wave on its fields (at most 6! = 720). */
  private bestPermutation(
    count: number,
    fields: readonly string[],
    cost: (index: number, fieldId: string) => number,
  ): string[] {
    let best: string[] = [...fields].slice(0, count);
    let bestCost = Infinity;
    const walk = (chosen: string[], free: string[], total: number) => {
      if (total >= bestCost) return;
      if (chosen.length === count) {
        best = chosen;
        bestCost = total;
        return;
      }
      free.forEach((fieldId, index) => {
        walk(
          [...chosen, fieldId],
          free.filter((_, other) => other !== index),
          total + cost(chosen.length, fieldId),
        );
      });
    };
    walk([], [...fields], 0);
    return best;
  }

  private greedy(
    count: number,
    fields: readonly string[],
    cost: (index: number, fieldId: string) => number,
  ): string[] {
    const free = [...fields];
    const result: string[] = [];
    for (let index = 0; index < count; index++) {
      let best = 0;
      free.forEach((fieldId, candidate) => {
        if (cost(index, fieldId) < cost(index, free[best])) best = candidate;
      });
      result.push(free.splice(best, 1)[0]);
    }
    return result;
  }
}

/**
 * Merges several competitions' waves: in turn (U11, U10, U11, U10...) when
 * `alternate`, one competition after the other otherwise. A competition that
 * runs out of waves simply drops out of the turn.
 */
export function interleaveWaves<T>(
  lists: readonly (readonly T[])[],
  alternate: boolean,
): T[] {
  if (!alternate) {
    return lists.flat();
  }
  const merged: T[] = [];
  const longest = Math.max(0, ...lists.map((list) => list.length));
  for (let index = 0; index < longest; index++) {
    for (const list of lists) {
      if (index < list.length) {
        merged.push(list[index]);
      }
    }
  }
  return merged;
}

/** Groups assignRotations() output into waves (one per rotation, in field order). */
export function rotationsToWaves<T extends Pairing>(
  slots: readonly RotationSlot<T>[],
  matchMinutes: number,
  breakMinutes: number,
): Wave<T>[] {
  const byRotation = new Map<number, RotationSlot<T>[]>();
  for (const slot of slots) {
    const list = byRotation.get(slot.rotation) ?? [];
    list.push(slot);
    byRotation.set(slot.rotation, list);
  }
  return [...byRotation.keys()]
    .sort((a, b) => a - b)
    .map((rotation) => ({
      items: byRotation
        .get(rotation)!
        .sort((a, b) => a.fieldIndex - b.fieldIndex)
        .map((slot) => slot.fixture),
      matchMinutes,
      breakMinutes,
    }));
}

/** Splits a list of matches into waves of at most `size` (one per field). */
export function chunkWaves<T>(
  items: readonly T[],
  size: number,
  matchMinutes: number,
  breakMinutes: number,
): Wave<T>[] {
  if (size < 1) {
    throw new Error('size must be at least 1');
  }
  const waves: Wave<T>[] = [];
  for (let index = 0; index < items.length; index += size) {
    waves.push({
      items: items.slice(index, index + size),
      matchMinutes,
      breakMinutes,
    });
  }
  return waves;
}
