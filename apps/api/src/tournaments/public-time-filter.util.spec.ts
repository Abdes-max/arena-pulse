import { publicTimeWhere } from './public-time-filter.util';

describe('publicTimeWhere', () => {
  const now = new Date('2026-11-10T15:30:00');
  const todayStart = new Date('2026-11-10T00:00:00');

  it('past: the last day (end, else start) is before today', () => {
    expect(publicTimeWhere('past', now)).toEqual({
      OR: [
        { endDate: { lt: todayStart } },
        { endDate: null, startDate: { lt: todayStart } },
      ],
    });
  });

  const tomorrowStart = new Date('2026-11-11T00:00:00');

  it('ongoing: started (today or before) and not over yet', () => {
    expect(publicTimeWhere('ongoing', now)).toEqual({
      startDate: { lt: tomorrowStart },
      OR: [
        { endDate: { gte: todayStart } },
        { endDate: null, startDate: { gte: todayStart } },
      ],
    });
  });

  it('upcoming: starts after today, or has no start date and is not over', () => {
    expect(publicTimeWhere('upcoming', now)).toEqual({
      OR: [
        { startDate: { gte: tomorrowStart } },
        { startDate: null, endDate: { gte: todayStart } },
        { startDate: null, endDate: null },
      ],
    });
  });
});
