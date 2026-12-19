/**
 * The pause between two matches on a field (rotation time): the most common
 * gap between consecutive slots of a field, counting only gaps shorter than a
 * match (a longer one is a break between two phases). 0 when slots touch.
 * Same rule as the API's reflow (schedule-reflow.util.ts), so the time shown
 * while dragging a match is the time it gets once dropped.
 */
export function scheduleRotationGapMs(
  columns: Iterable<readonly { startTime: string; endTime: string }[]>,
  lengthMs: number,
): number {
  const counts = new Map<number, number>();
  for (const column of columns) {
    const sorted = column
      .map((slot) => ({
        start: new Date(slot.startTime).getTime(),
        end: new Date(slot.endTime).getTime(),
      }))
      .sort((a, b) => a.start - b.start);
    for (let i = 1; i < sorted.length; i++) {
      const gap = sorted[i].start - sorted[i - 1].end;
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
