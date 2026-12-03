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
  options: {
    balanceFields?: boolean;
    /**
     * The fields in numbering order (« Terrain 1, 2, 3 » / « A, B, C »):
     * a team on only some of them gets ones apart rather than side by side
     * (1 and 3, not 1 and 2). Defaults to `fieldIds`.
     */
    fieldOrder?: readonly string[];
  } = {},
): WavePlacement<T> {
  if (fieldIds.length === 0) {
    throw new Error('At least one field is required');
  }
  const taken = [...busy];
  const placed: PlacedItem<T>[] = [];
  let cursor = start.getTime();
  let lastEnd: number | null = null;
  const balancer = options.balanceFields ? new FieldBalancer() : null;
  /** Each wave's slots, for the whole-day pass below. */
  const waveSlots: PlacedItem<T>[][] = [];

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
    const slots: PlacedItem<T>[] = [];
    waveSlots.push(slots);
    wave.items.forEach((item, index) => {
      const slot = {
        item,
        fieldId: assigned[index],
        start: new Date(at),
        end: new Date(at + matchMs),
      };
      placed.push(slot);
      slots.push(slot);
      taken.push({ fieldId: slot.fieldId, start: slot.start, end: slot.end });
    });
    lastEnd = at + matchMs;
    cursor = at + matchMs + wave.breakMinutes * MINUTE_MS;
  }

  if (balancer) {
    rebalanceWholeDay(waveSlots, options.fieldOrder ?? fieldIds);
  }

  return {
    placed,
    lastEnd: lastEnd === null ? null : new Date(lastEnd),
    next: new Date(cursor),
  };
}

/** The teams of a wave item, when it carries them (pool fixture, seeded knockout slot). */
export function teamsOf(item: unknown): string[] {
  // Wave items come bare (a fixture) or wrapped: the full-tournament
  // generation's { kind, fixture } / { kind, item: { slotDef } }, a knockout
  // { slotDef }. Looks through those wrappers for homeTeamId / awayTeamId.
  let source: unknown = item;
  for (
    let depth = 0;
    depth < 4 && source && typeof source === 'object';
    depth++
  ) {
    const record = source as Record<string, unknown>;
    if ('homeTeamId' in record || 'awayTeamId' in record) {
      return [record['homeTeamId'], record['awayTeamId']].filter(
        (id): id is string => typeof id === 'string',
      );
    }
    source = record['fixture'] ?? record['slotDef'] ?? record['item'];
  }
  return [];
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

/**
 * Second pass of « faire tourner les équipes »: the first one decides wave by
 * wave without seeing the rest of the day, so a team playing late can end
 * up twice on the same field. Each wave is reseated knowing every other
 * wave, until nothing improves. Times and the fields each wave uses stay
 * the same; taken ranges are per field and time, so a swap within a wave
 * never creates a clash. Busy ranges from elsewhere are unaffected: the
 * wave's set of fields was already checked as free.
 */
function rebalanceWholeDay<T>(
  waves: PlacedItem<T>[][],
  fieldOrder: readonly string[],
): void {
  const layout = () => waves.map((wave) => wave.map((slot) => slot.fieldId));
  const apply = (fields: string[][]) =>
    waves.forEach((wave, w) =>
      wave.forEach((slot, i) => (slot.fieldId = fields[w][i])),
    );
  const neighbours = new Set(
    fieldOrder.slice(1).map((fieldId, i) => `${fieldOrder[i]}\u0000${fieldId}`),
  );
  // Whole-day score: n² per team and field, plus the side-by-side fields of
  // the teams not on every field (see ADJACENT_FIELDS_WEIGHT).
  const score = () => {
    const byTeam = new Map<string, Map<string, number>>();
    for (const wave of waves)
      for (const slot of wave)
        for (const team of teamsOf(slot.item)) {
          const fields = byTeam.get(team) ?? new Map<string, number>();
          fields.set(slot.fieldId, (fields.get(slot.fieldId) ?? 0) + 1);
          byTeam.set(team, fields);
        }
    let total = 0;
    for (const fields of byTeam.values()) {
      for (const n of fields.values()) total += n * n;
      if (fields.size < fieldOrder.length) {
        for (const pair of neighbours) {
          const [left, right] = pair.split('\u0000');
          if (fields.has(left) && fields.has(right))
            total += ADJACENT_FIELDS_WEIGHT;
        }
      }
    }
    return total;
  };

  localSearch(waves, fieldOrder);
  let best = layout();
  let bestScore = score();
  // Local search alone sticks to the first wave-by-wave choice (pool A on
  // fields 1-2, pool B on 3-4): reshuffle a few waves, search again, keep
  // the best day. A fixed seed: the same input gives the same calendar.
  let seed = 0x2545f491;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const shuffled = waves.filter((wave) => wave.length > 1);
  // As many tries as a small tournament can afford: each search walks up to
  // every seating of every wave (6 fields: 720), so a big day gets few.
  const factorial = (n: number): number => (n <= 1 ? 1 : n * factorial(n - 1));
  const work = shuffled.reduce(
    (sum, wave) => sum + factorial(Math.min(wave.length, 6)),
    0,
  );
  const kicks = Math.min(200, Math.floor(200_000 / Math.max(work, 1)));
  for (let kick = 0; kick < kicks && shuffled.length > 0; kick++) {
    apply(best);
    for (let k = 0; k < 3; k++) {
      const wave = shuffled[Math.floor(random() * shuffled.length)];
      const fields = wave.map((slot) => slot.fieldId);
      for (let i = fields.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [fields[i], fields[j]] = [fields[j], fields[i]];
      }
      wave.forEach((slot, i) => (slot.fieldId = fields[i]));
    }
    localSearch(waves, fieldOrder);
    const value = score();
    if (value < bestScore - 1e-9) {
      bestScore = value;
      best = layout();
    }
  }
  apply(best);
}

/**
 * Weight of two side-by-side fields for a team that doesn't play on every
 * field: far below one extra match on a same field, so spreading always
 * comes first, and between equally spread layouts the one with the team's
 * fields apart wins. A team on every field has neighbours whatever happens.
 */
const ADJACENT_FIELDS_WEIGHT = 0.01;

/** Reseats each wave, knowing every other one, until nothing improves. */
function localSearch<T>(
  waves: PlacedItem<T>[][],
  fieldOrder: readonly string[],
): void {
  // Neighbours in numbering order: Terrain 2's are 1 and 3.
  const neighbours = new Map<string, string[]>(
    fieldOrder.map((fieldId, index) => [
      fieldId,
      [fieldOrder[index - 1], fieldOrder[index + 1]].filter(
        (other): other is string => other !== undefined,
      ),
    ]),
  );
  const counts = new Map<string, number>();
  const key = (team: string, fieldId: string) => `${team}\u0000${fieldId}`;
  const add = (slot: PlacedItem<T>, fieldId: string, delta: number) => {
    for (const team of teamsOf(slot.item)) {
      const k = key(team, fieldId);
      counts.set(k, (counts.get(k) ?? 0) + delta);
    }
  };
  for (const wave of waves) for (const slot of wave) add(slot, slot.fieldId, 1);

  // Side-by-side pairs among a team's fields, 0 when it plays on all of them.
  const sideBySide = (team: string, extra?: string) => {
    const used = fieldOrder.filter(
      (fieldId) =>
        fieldId === extra || (counts.get(key(team, fieldId)) ?? 0) > 0,
    );
    if (used.length === fieldOrder.length) return 0;
    const set = new Set(used);
    return used.filter((fieldId) =>
      (neighbours.get(fieldId) ?? []).some(
        (other) => other > fieldId && set.has(other),
      ),
    ).length;
  };
  // Cost of a team playing once more on a field it already played n times
  // (n² in all), plus the side-by-side fields it gains or loses.
  const cost = (slot: PlacedItem<T>, fieldId: string) =>
    teamsOf(slot.item).reduce((sum, team) => {
      const n = counts.get(key(team, fieldId)) ?? 0;
      const besides = n > 0 ? 0 : sideBySide(team, fieldId) - sideBySide(team);
      return sum + 2 * n + 1 + ADJACENT_FIELDS_WEIGHT * besides;
    }, 0);

  for (let pass = 0; pass < 20; pass++) {
    let improved = false;
    for (const wave of waves) {
      if (wave.length < 2 || wave.length > 6) continue;
      for (const slot of wave) add(slot, slot.fieldId, -1);
      const fields = wave.map((slot) => slot.fieldId);
      const current = wave.reduce(
        (sum, slot) => sum + cost(slot, slot.fieldId),
        0,
      );
      let best = fields;
      let bestCost = current;
      const walk = (chosen: string[], free: string[], total: number) => {
        if (total >= bestCost) return;
        if (chosen.length === wave.length) {
          best = chosen;
          bestCost = total;
          return;
        }
        free.forEach((fieldId, index) =>
          walk(
            [...chosen, fieldId],
            free.filter((_, other) => other !== index),
            total + cost(wave[chosen.length], fieldId),
          ),
        );
      };
      walk([], fields, 0);
      if (bestCost < current) {
        improved = true;
        wave.forEach((slot, index) => (slot.fieldId = best[index]));
      }
      for (const slot of wave) add(slot, slot.fieldId, 1);
    }
    if (!improved) break;
  }
}
