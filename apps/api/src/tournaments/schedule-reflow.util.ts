export interface SlotTimes {
  id: string;
  fieldId: string;
  start: Date;
  end: Date;
}

export interface MovingSlot {
  /** null for a match that has no slot yet (one is created). */
  id: string | null;
  fieldId: string | null;
  start: Date | null;
  lengthMs: number;
}

/**
 * The pause between two matches on a field (rotation time): the most common
 * gap between consecutive slots of a field, counting only gaps shorter than a
 * match (a longer one is a break between two phases). 0 when slots touch.
 */
export function rotationGapMs(
  slotsByField: Map<string, SlotTimes[]>,
  lengthMs: number,
): number {
  const counts = new Map<number, number>();
  for (const slots of slotsByField.values()) {
    const sorted = [...slots].sort(
      (a, b) => a.start.getTime() - b.start.getTime(),
    );
    for (let i = 1; i < sorted.length; i++) {
      const gap = sorted[i].start.getTime() - sorted[i - 1].end.getTime();
      if (gap >= 0 && gap < lengthMs) {
        counts.set(gap, (counts.get(gap) ?? 0) + 1);
      }
    }
  }
  let best = 0;
  let bestCount = 0;
  for (const [gap, count] of counts) {
    if (count > bestCount || (count === bestCount && gap < best)) {
      best = gap;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Moves one slot to position `index` of a field's column and returns the new
 * times of every slot that changes, the moved one included (keyed by id,
 * `null` key for a slot still to create). The column it leaves closes the
 * gap (the following slots start earlier by its length plus the pause between
 * matches); the column it joins opens one (the following slots start later by
 * the same amount). Moving by length + pause keeps every field on the same
 * grid -- by the length alone, a field would drift by one pause per move and
 * its matches no longer start at the same time as the other fields'. Shifts
 * keep every other gap, like a break between two phases.
 */
export function reflowMove(
  slotsByField: Map<string, SlotTimes[]>,
  moving: MovingSlot,
  targetFieldId: string,
  index: number,
  fallbackStart: Date,
): Map<string | null, { fieldId: string; start: Date; end: Date }> {
  const L = moving.lengthMs;
  const step = L + rotationGapMs(slotsByField, L);
  const times = new Map<string, SlotTimes>();
  for (const slots of slotsByField.values()) {
    for (const slot of slots) {
      times.set(slot.id, { ...slot });
    }
  }
  const sorted = (fieldId: string) =>
    [...times.values()]
      .filter((slot) => slot.fieldId === fieldId && slot.id !== moving.id)
      .sort((a, b) => a.start.getTime() - b.start.getTime());

  // Leaving its column: what came after moves up.
  if (moving.id !== null && moving.fieldId !== null && moving.start !== null) {
    for (const slot of sorted(moving.fieldId)) {
      if (slot.start.getTime() >= moving.start.getTime()) {
        slot.start = new Date(slot.start.getTime() - step);
        slot.end = new Date(slot.end.getTime() - step);
      }
    }
  }

  // Joining the target column at `index`: what comes after moves down.
  const column = sorted(targetFieldId);
  const at = Math.max(0, Math.min(index, column.length));
  const start =
    column.length === 0
      ? (moving.start ?? fallbackStart)
      : at < column.length
        ? column[at].start
        : new Date(column[column.length - 1].end.getTime() + step - L);
  for (const slot of column.slice(at)) {
    slot.start = new Date(slot.start.getTime() + step);
    slot.end = new Date(slot.end.getTime() + step);
  }

  const result = new Map<
    string | null,
    { fieldId: string; start: Date; end: Date }
  >();
  for (const [id, slot] of times) {
    const original = [...slotsByField.values()]
      .flat()
      .find((s) => s.id === id)!;
    if (
      id !== moving.id &&
      (slot.start.getTime() !== original.start.getTime() ||
        slot.fieldId !== original.fieldId)
    ) {
      result.set(id, {
        fieldId: slot.fieldId,
        start: slot.start,
        end: slot.end,
      });
    }
  }
  result.set(moving.id, {
    fieldId: targetFieldId,
    start,
    end: new Date(start.getTime() + L),
  });
  return result;
}
