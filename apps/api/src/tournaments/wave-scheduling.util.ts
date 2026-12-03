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
): WavePlacement<T> {
  if (fieldIds.length === 0) {
    throw new Error('At least one field is required');
  }
  const taken = [...busy];
  const placed: PlacedItem<T>[] = [];
  let cursor = start.getTime();
  let lastEnd: number | null = null;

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

    wave.items.forEach((item, index) => {
      const slot = {
        item,
        fieldId: fields[index],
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
