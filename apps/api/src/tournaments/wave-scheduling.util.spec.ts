import { generateRoundRobinFixtures } from './round-robin.util';
import { assignRotations } from './rotation-scheduling.util';
import { timeRangesOverlap } from './time-overlap.util';
import {
  BusyInterval,
  PlacedItem,
  chunkWaves,
  interleaveWaves,
  placeWaves,
  rotationsToWaves,
  teamsOf,
} from './wave-scheduling.util';

const at = (hhmm: string) => new Date(`2026-12-05T${hhmm}:00.000Z`);
const hhmm = (date: Date) => date.toISOString().slice(11, 16);
const fields = ['f1', 'f2', 'f3', 'f4'];

const expectNoFieldOverlap = (
  placed: PlacedItem<unknown>[],
  busy: BusyInterval[] = [],
) => {
  const all = [...placed, ...busy];
  for (const [i, a] of all.entries()) {
    for (const b of all.slice(i + 1)) {
      if (a.fieldId === b.fieldId) {
        expect(timeRangesOverlap(a.start, a.end, b.start, b.end)).toBe(false);
      }
    }
  }
};

describe('placeWaves', () => {
  it('plays waves one after the other on the first fields', () => {
    const { placed, lastEnd, next } = placeWaves(
      [
        { items: ['a', 'b'], matchMinutes: 10, breakMinutes: 5 },
        { items: ['c'], matchMinutes: 10, breakMinutes: 5 },
      ],
      fields,
      at('09:00'),
    );

    expect(placed.map((p) => [p.item, p.fieldId, hhmm(p.start)])).toEqual([
      ['a', 'f1', '09:00'],
      ['b', 'f2', '09:00'],
      ['c', 'f1', '09:15'],
    ]);
    expect(hhmm(lastEnd!)).toBe('09:25');
    expect(hhmm(next)).toBe('09:30');
  });

  it('pushes a wave after a busy slot on one of its fields', () => {
    const busy = [{ fieldId: 'f2', start: at('09:00'), end: at('09:20') }];
    const { placed } = placeWaves(
      [{ items: ['a', 'b'], matchMinutes: 10, breakMinutes: 5 }],
      fields,
      at('09:00'),
      busy,
    );

    expect(placed.map((p) => hhmm(p.start))).toEqual(['09:25', '09:25']);
    expectNoFieldOverlap(placed, busy);
  });

  it('keeps a wave in place when only other fields are busy', () => {
    const busy = [{ fieldId: 'f4', start: at('09:00'), end: at('10:00') }];
    const { placed } = placeWaves(
      [{ items: ['a', 'b'], matchMinutes: 10, breakMinutes: 5 }],
      fields,
      at('09:00'),
      busy,
    );

    expect(placed.map((p) => hhmm(p.start))).toEqual(['09:00', '09:00']);
  });

  it('two categories generated one after the other never share a field', () => {
    // U11 first, then U10 from the same start time: U10 waits for U11.
    const u11 = placeWaves(
      chunkWaves(['u11-1', 'u11-2', 'u11-3', 'u11-4'], 4, 12, 3),
      fields,
      at('09:00'),
    );
    const busy = u11.placed.map(({ fieldId, start, end }) => ({
      fieldId,
      start,
      end,
    }));
    const u10 = placeWaves(
      chunkWaves(['u10-1', 'u10-2'], 4, 10, 5),
      fields,
      at('09:00'),
      busy,
    );

    expect(u10.placed.map((p) => hhmm(p.start))).toEqual(['09:17', '09:17']);
    expectNoFieldOverlap([...u11.placed, ...u10.placed]);
  });

  it('rejects a wave larger than the field list', () => {
    expect(() =>
      placeWaves(
        [{ items: ['a', 'b'], matchMinutes: 10, breakMinutes: 0 }],
        ['f1'],
        at('09:00'),
      ),
    ).toThrow();
  });
});

describe('interleaveWaves', () => {
  it('alternates competitions, dropping one when it runs out', () => {
    expect(
      interleaveWaves([['A1', 'A2', 'A3'], ['B1'], ['C1', 'C2']], true),
    ).toEqual(['A1', 'B1', 'C1', 'A2', 'C2', 'A3']);
  });

  it('plays competitions one after the other without alternation', () => {
    expect(interleaveWaves([['A1', 'A2'], ['B1']], false)).toEqual([
      'A1',
      'A2',
      'B1',
    ]);
  });
});

describe('U11 / U10 on 4 fields, alternated', () => {
  const pool = (prefix: string, size: number) =>
    generateRoundRobinFixtures(
      Array.from({ length: size }, (_, i) => `${prefix}${i + 1}`),
    );

  it('plays a U11 wave, then a U10 wave, and so on, with no clash', () => {
    // Two pools of 4 per category: 12 matches each, 3 waves of 4 on 4 fields.
    const u11 = rotationsToWaves(
      assignRotations(
        [...pool('u11a-', 4), ...pool('u11b-', 4)].sort(
          (a, b) => a.round - b.round,
        ),
        4,
      ),
      12,
      3,
    );
    const u10 = rotationsToWaves(
      assignRotations(
        [...pool('u10a-', 4), ...pool('u10b-', 4)].sort(
          (a, b) => a.round - b.round,
        ),
        4,
      ),
      10,
      5,
    );
    const waves = interleaveWaves([u11, u10], true);
    const { placed } = placeWaves(waves, fields, at('09:00'));

    // Waves alternate categories.
    const firstTeamOfEachWave = waves.map((wave) =>
      wave.items[0].homeTeamId.slice(0, 3),
    );
    expect(firstTeamOfEachWave).toEqual([
      'u11',
      'u10',
      'u11',
      'u10',
      'u11',
      'u10',
    ]);
    // Start times: 09:00 (U11 12+3), 09:15 (U10 10+5), 09:30, 09:45, 10:00, 10:15.
    const starts = [...new Set(placed.map((p) => hhmm(p.start)))];
    expect(starts).toEqual([
      '09:00',
      '09:15',
      '09:30',
      '09:45',
      '10:00',
      '10:15',
    ]);
    expect(placed).toHaveLength(24);
    expectNoFieldOverlap(placed);
    // No team plays two matches at once.
    for (const time of starts) {
      const teams = placed
        .filter((p) => hhmm(p.start) === time)
        .flatMap((p) => [p.item.homeTeamId, p.item.awayTeamId]);
      expect(new Set(teams).size).toBe(teams.length);
    }
  });
});

describe('chunkWaves', () => {
  it('splits matches into waves of at most the field count', () => {
    expect(
      chunkWaves([1, 2, 3, 4, 5], 2, 10, 0).map((wave) => wave.items),
    ).toEqual([[1, 2], [3, 4], [5]]);
  });
});

describe('placeWaves with balanceFields', () => {
  const start = new Date('2026-06-01T09:00:00Z');
  // Round robin of 6 teams on 3 fields (circle method): team T0 always
  // opens the wave, so without balancing it stays on field 1 all day.
  const teams = ['T0', 'T1', 'T2', 'T3', 'T4', 'T5'];
  const waves = [0, 1, 2, 3, 4].map((round) => {
    const others = teams.slice(1);
    const rotated = others.map((_, i) => others[(i + round) % others.length]);
    const line = ['T0', ...rotated];
    return {
      items: [0, 1, 2].map((i) => ({
        homeTeamId: line[i],
        awayTeamId: line[5 - i],
      })),
      matchMinutes: 10,
      breakMinutes: 0,
    };
  });
  const fields = ['f1', 'f2', 'f3'];
  type Placed = ReturnType<
    typeof placeWaves<(typeof waves)[0]['items'][0]>
  >['placed'];
  const worstRepeat = (placed: Placed) => {
    const counts = new Map<string, number>();
    for (const p of placed) {
      for (const team of [p.item.homeTeamId, p.item.awayTeamId]) {
        const key = `${team}@${p.fieldId}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return Math.max(...counts.values());
  };

  it('spreads each team over the fields, same times as without', () => {
    const plain = placeWaves(waves, fields, start).placed;
    const balanced = placeWaves(waves, fields, start, [], {
      balanceFields: true,
    }).placed;
    expect(worstRepeat(plain)).toBe(5);
    expect(worstRepeat(balanced)).toBeLessThanOrEqual(2);
    expect(balanced.map((p) => p.start.getTime())).toEqual(
      plain.map((p) => p.start.getTime()),
    );
  });
});

describe('placeWaves with balanceFields -- two levels, pools of 5, 4 fields', () => {
  // Round robin of 5 (circle method with a bye): 5 rounds of 2 matches.
  const roundRobin5 = (prefix: string) => {
    const teams = [0, 1, 2, 3, 4, -1].map((i) =>
      i < 0 ? null : `${prefix}${i}`,
    );
    return [0, 1, 2, 3, 4].map((round) => {
      const line = [
        teams[0],
        ...teams.slice(1).map((_, i, rest) => rest[(i + round) % 5]),
      ];
      return [0, 1, 2]
        .map((i) => [line[i], line[5 - i]])
        .filter(
          (pair): pair is [string, string] =>
            pair[0] !== null && pair[1] !== null,
        )
        .map(([homeTeamId, awayTeamId]) => ({ homeTeamId, awayTeamId }));
    });
  };
  // Niveau 1 then Niveau 2 in turn, each wave both pools of the level.
  const levels = ['N1', 'N2'].map((level) => {
    const a = roundRobin5(`${level}A`);
    const b = roundRobin5(`${level}B`);
    return a.map((round, i) => [...round, ...b[i]]);
  });
  const waves = [0, 1, 2, 3, 4].flatMap((round) =>
    levels.map((level) => ({
      items: level[round],
      matchMinutes: 15,
      breakMinutes: 5,
    })),
  );

  it('puts every team at most twice on a field, almost all on all four', () => {
    const placed = placeWaves(waves, ['f1', 'f2', 'f3', 'f4'], new Date(), [], {
      balanceFields: true,
    }).placed;
    const byTeam = new Map<string, Map<string, number>>();
    for (const p of placed) {
      for (const team of [p.item.homeTeamId, p.item.awayTeamId]) {
        const fields = byTeam.get(team) ?? new Map<string, number>();
        fields.set(p.fieldId, (fields.get(p.fieldId) ?? 0) + 1);
        byTeam.set(team, fields);
      }
    }
    const worst = Math.max(
      ...[...byTeam.values()].flatMap((f) => [...f.values()]),
    );
    const onAllFour = [...byTeam.values()].filter((f) => f.size === 4).length;
    expect(worst).toBeLessThanOrEqual(2);
    // A pool of 5 can't seat everyone once per field (10 matches = 20
    // places, an even number per field): at most one team per pool repeats.
    expect(onAllFour).toBeGreaterThanOrEqual(16);
    // A team on two fields only gets ones apart (f1 + f3), not side by side.
    const order = ['f1', 'f2', 'f3', 'f4'];
    for (const fields of byTeam.values()) {
      if (fields.size !== 2) continue;
      const used = order.filter((field) => fields.has(field));
      const [first, second] = used.map((field) => order.indexOf(field));
      const sideBySide = second - first === 1;
      expect(sideBySide).toBe(false);
    }
  });
});

describe('teamsOf', () => {
  it('finds the teams through the generation wrappers', () => {
    const fixture = { homeTeamId: 'a', awayTeamId: 'b' };
    expect(teamsOf(fixture)).toEqual(['a', 'b']);
    expect(teamsOf({ kind: 'pool', fixture })).toEqual(['a', 'b']);
    expect(
      teamsOf({
        kind: 'knockout',
        item: { slotDef: { homeTeamId: 'c', awayTeamId: null } },
      }),
    ).toEqual(['c']);
    expect(teamsOf({ kind: 'knockout', item: { slotDef: {} } })).toEqual([]);
  });
});
