import {
  comparePublicChronological,
  publicTimeWhere,
} from './public-time-filter.util';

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

describe('comparePublicChronological', () => {
  const now = new Date('2026-12-21T10:00:00');
  const t = (
    name: string,
    start: string | null,
    end: string | null = null,
  ) => ({
    name,
    startDate: start ? new Date(start) : null,
    endDate: end ? new Date(end) : null,
  });

  it('puts the ones to come or under way first (soonest first), then the past ones (most recent first)', () => {
    const list = [
      t('padel', '2026-10-31', '2026-11-01'),
      t('valreas', '2026-12-27'),
      t('u8', '2026-12-19'),
      t('today', '2026-12-21'),
      t('undated', null),
      t('noel', '2026-12-20'),
      t('amical', '2026-12-26'),
      t('u10', '2026-11-14'),
      t('weekend', '2026-12-20', '2026-12-22'),
    ];
    const order = [...list]
      .sort((a, b) => comparePublicChronological(a, b, now))
      .map((x) => x.name);
    expect(order).toEqual([
      'weekend',
      'today',
      'amical',
      'valreas',
      'undated',
      'noel',
      'u8',
      'u10',
      'padel',
    ]);
  });
});
