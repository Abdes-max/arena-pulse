/** Where a tournament stands against today: shown as À venir / En cours / Passé. */
export type TournamentTiming = 'upcoming' | 'ongoing' | 'past';

/**
 * From its dates, against the viewer's local day: before the start day →
 * upcoming; after its end → past, the end being endDate, else the last
 * scheduled match (as the public lists' « Passés » filter,
 * isTournamentPastPublic), else the start day itself (one-day event);
 * ongoing otherwise. Null without any date. Shared by ap-tournament-card,
 * ap-tournament-marquee, the tournament headers and the organizer lists.
 */
export function tournamentTiming(
  startDate: string | null | undefined,
  endDate: string | null | undefined,
  lastMatchDate?: string | null,
  now: Date = new Date(),
): TournamentTiming | null {
  if (!startDate && !endDate && !lastMatchDate) {
    return null;
  }
  const today = localDay(now);
  if (startDate && today < startDate.slice(0, 10)) {
    return 'upcoming';
  }
  const end = endDate ?? lastMatchDate ?? startDate;
  return end && today > localDay(new Date(end), end) ? 'past' : 'ongoing';
}

// YYYY-MM-DD of the local day. A date-only value (stored as UTC midnight)
// keeps its own calendar day rather than shifting with the time zone.
function localDay(date: Date, raw?: string): string {
  if (raw && raw.slice(10) === 'T00:00:00.000Z') {
    return raw.slice(0, 10);
  }
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;
}
