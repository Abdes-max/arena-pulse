import { Prisma } from '../../generated/prisma/client';

export type PublicTimeFilter = 'upcoming' | 'ongoing' | 'past';

/**
 * "À venir" / "En cours" / "Passés" filter of the public directory. A
 * tournament is over once its last day (endDate, else startDate) is before
 * today; it is under way from its start day until then; still to come
 * before its start day -- undated ones stay "à venir". Same reading as the
 * cards' pill (ap-timing-pill). Written with explicit positive conditions on
 * every side: a NOT over nullable dates would drop the rows whose
 * comparison is NULL.
 */
export function publicTimeWhere(
  time: PublicTimeFilter,
  now: Date = new Date(),
): Prisma.TournamentWhereInput {
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  const tomorrowStart = new Date(todayStart);
  tomorrowStart.setDate(tomorrowStart.getDate() + 1);
  if (time === 'past') {
    return {
      OR: [
        { endDate: { lt: todayStart } },
        { endDate: null, startDate: { lt: todayStart } },
      ],
    };
  }
  if (time === 'ongoing') {
    return {
      startDate: { lt: tomorrowStart },
      OR: [
        { endDate: { gte: todayStart } },
        { endDate: null, startDate: { gte: todayStart } },
      ],
    };
  }
  return {
    OR: [
      { startDate: { gte: tomorrowStart } },
      { startDate: null, endDate: { gte: todayStart } },
      { startDate: null, endDate: null },
    ],
  };
}

/**
 * Order of the public lists (directory, search, « En ce moment »): the
 * tournaments still to come or under way first, the soonest start first
 * (undated ones after them), then the finished ones, the most recent first.
 * Same "finished" reading as publicTimeWhere('past').
 */
export function comparePublicChronological(
  a: { startDate: Date | null; endDate: Date | null },
  b: { startDate: Date | null; endDate: Date | null },
  now: Date = new Date(),
): number {
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  const isPast = (t: { startDate: Date | null; endDate: Date | null }) => {
    const last = t.endDate ?? t.startDate;
    return !!last && last < todayStart;
  };
  const pastA = isPast(a);
  const pastB = isPast(b);
  if (pastA !== pastB) {
    return pastA ? 1 : -1;
  }
  const startA = (a.startDate ?? a.endDate)?.getTime() ?? null;
  const startB = (b.startDate ?? b.endDate)?.getTime() ?? null;
  if (startA === null || startB === null) {
    return startA === startB ? 0 : startA === null ? 1 : -1;
  }
  return pastA ? startB - startA : startA - startB;
}
