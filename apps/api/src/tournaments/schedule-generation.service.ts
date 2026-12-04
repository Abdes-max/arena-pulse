import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import {
  CompetitionPhaseType,
  Match,
  MatchStatus,
  Prisma,
} from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  BracketWithPhase,
  BracketsService,
  KnockoutPlan,
  KnockoutWaveItem,
} from './brackets.service';
import { GenerateFullScheduleDto } from './dto/generate-full-schedule.dto';
import { GenerateScheduleDto } from './dto/generate-schedule.dto';
import { ResetFullScheduleDto } from './dto/reset-full-schedule.dto';
import { ShiftFullScheduleDto } from './dto/shift-full-schedule.dto';
import { ShiftScheduleDto } from './dto/shift-schedule.dto';
import { MATCH_INCLUDE, toMatchSummary } from './match-summary.util';
import { PhasesService } from './phases.service';
import { assignRotations } from './rotation-scheduling.util';
import { generateRoundRobinFixtures } from './round-robin.util';
import { timeRangesOverlap } from './time-overlap.util';
import { TournamentsService } from './tournaments.service';
import {
  BusyInterval,
  Wave,
  interleaveWaves,
  placeWaves,
  rotationsToWaves,
} from './wave-scheduling.util';

interface FlatFixture {
  groupId: string;
  round: number;
  homeTeamId: string;
  awayTeamId: string;
}

/** A pool match to place, with what its referees are picked from. */
interface PoolWaveItem extends FlatFixture {
  categoryId: string;
  refereesPerMatch: number;
}

/** What one wave of the full calendar holds: pool matches or knockout matches. */
type FullWaveItem =
  | { kind: 'pool'; fixture: PoolWaveItem }
  | { kind: 'knockout'; item: KnockoutWaveItem };

/**
 * Field ids in numbering order (« Terrain 1, 2, 3 » / « A, B, C »), for
 * « faire tourner les équipes »: neighbours there count as side by side.
 */
function numberingOrder(
  fields: { id: string; venueId: string; position: number; name: string }[],
): string[] {
  return [...fields]
    .sort(
      (a, b) =>
        a.venueId.localeCompare(b.venueId) ||
        a.position - b.position ||
        a.name.localeCompare(b.name, 'fr', { numeric: true }),
    )
    .map((field) => field.id);
}

/** Default break between the last pool match and the first knockout match. */
const DEFAULT_BREAK_BETWEEN_PHASES_MINUTES = 15;

type RefereePoolEntry =
  | { refereeId: string; refereeingTeamId?: never }
  | { refereeId?: never; refereeingTeamId: string };

@Injectable()
export class ScheduleGenerationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tournamentsService: TournamentsService,
    private readonly phasesService: PhasesService,
    private readonly bracketsService: BracketsService,
  ) {}

  async generate(
    organizationId: string,
    tournamentId: string,
    phaseId: string,
    dto: GenerateScheduleDto,
  ) {
    const tournament = await this.tournamentsService.assertTournamentIsEditable(
      organizationId,
      tournamentId,
    );
    const phase = await this.phasesService.assertPhaseExists(
      tournamentId,
      phaseId,
    );
    if (phase.type !== CompetitionPhaseType.GROUP_STAGE) {
      throw new BadRequestException(
        'Le calendrier ne peut être généré que pour une phase de poules.',
      );
    }
    // Generating again replaces the previous calendar (in the same
    // transaction as the new one, below) as long as nothing has been played
    // yet -- once a match has left SCHEDULED its score/status would be lost,
    // so that case still has to go through an explicit reset.
    const existingMatches = await this.prisma.match.findMany({
      where: { group: { phaseId } },
      select: { id: true, timeSlotId: true, status: true },
    });
    if (
      existingMatches.some((match) => match.status !== MatchStatus.SCHEDULED)
    ) {
      throw new ConflictException(
        'Des matchs de cette phase ont déjà commencé. Videz le calendrier avant d’en générer un nouveau.',
      );
    }
    const fieldOrder = numberingOrder(
      await this.assertFieldsBelongToTournament(tournamentId, dto.fieldIds),
    );

    const matchDurationMinutes =
      dto.matchDurationMinutes ?? phase.matchDurationMinutes;
    const breakDurationMinutes =
      dto.breakDurationMinutes ?? phase.breakDurationMinutes;
    const refereesPerMatch = dto.refereesPerMatch ?? phase.refereesPerMatch;
    if (
      dto.matchDurationMinutes !== undefined ||
      dto.breakDurationMinutes !== undefined ||
      dto.refereesPerMatch !== undefined
    ) {
      await this.prisma.competitionPhase.update({
        where: { id: phaseId },
        data: { matchDurationMinutes, breakDurationMinutes, refereesPerMatch },
      });
    }

    const groups = await this.prisma.group.findMany({
      where: { phaseId },
      orderBy: { position: 'asc' },
      include: { teams: { orderBy: { position: 'asc' } } },
    });

    const fixtures: FlatFixture[] = groups.flatMap((group) => {
      const singleLeg = generateRoundRobinFixtures(
        group.teams.map((team) => team.id),
      );
      const legs = phase.doubleRoundRobin
        ? [...singleLeg, ...this.returnLeg(singleLeg)]
        : singleLeg;
      return legs.map((fixture) => ({ ...fixture, groupId: group.id }));
    });
    fixtures.sort((a, b) => a.round - b.round);

    if (fixtures.length === 0) {
      return [];
    }

    const refereePool = await this.buildRefereePool(
      tournamentId,
      phase.categoryId,
      tournament.teamsCanReferee,
    );

    // Waves of matches (one per field), placed after any slot another
    // category or division already holds on these fields -- this phase's own
    // previous calendar excepted, since it is replaced below.
    const ownSlotIds = existingMatches
      .map((match) => match.timeSlotId)
      .filter((id): id is string => id !== null);
    const busy = await this.busyIntervals(dto.fieldIds, ownSlotIds);
    const waves = rotationsToWaves(
      assignRotations(fixtures, dto.fieldIds.length),
      matchDurationMinutes,
      breakDurationMinutes,
    );
    const { placed } = placeWaves(
      waves,
      dto.fieldIds,
      new Date(dto.startDateTime),
      busy,
      { balanceFields: dto.balanceFields, fieldOrder },
    );

    const createdMatches = await this.prisma.$transaction(async (tx) => {
      if (existingMatches.length > 0) {
        const existingIds = existingMatches.map((match) => match.id);
        await tx.matchOfficial.deleteMany({
          where: { matchId: { in: existingIds } },
        });
        await tx.match.deleteMany({ where: { id: { in: existingIds } } });
        await tx.timeSlot.deleteMany({
          where: {
            id: {
              in: existingMatches
                .map((match) => match.timeSlotId)
                .filter((id): id is string => id !== null),
            },
          },
        });
      }

      const created: Match[] = [];
      for (const [index, slot] of placed.entries()) {
        const { item: fixture, fieldId, start: startTime, end: endTime } = slot;

        const timeSlot = await tx.timeSlot.create({
          data: { fieldId, startTime, endTime },
        });
        const match = await tx.match.create({
          data: {
            groupId: fixture.groupId,
            homeTeamId: fixture.homeTeamId,
            awayTeamId: fixture.awayTeamId,
            timeSlotId: timeSlot.id,
            round: fixture.round,
          },
        });

        const officials = this.pickOfficials(
          refereePool,
          fixture,
          refereesPerMatch,
          index,
        );
        for (const official of officials) {
          await tx.matchOfficial.create({
            data: { matchId: match.id, ...official },
          });
        }

        created.push(match);
      }
      return created;
    });

    const matches = await this.prisma.match.findMany({
      where: { id: { in: createdMatches.map((match) => match.id) } },
      include: MATCH_INCLUDE,
      orderBy: [{ round: 'asc' }],
    });
    return matches.map((match) => toMatchSummary(match));
  }

  /**
   * The whole tournament's calendar in one go: the pools of every category
   * and division, then their knockout stages after a break -- each part
   * alternating categories wave by wave (U11 on every field, then U10, then
   * U11...) unless `alternate` is false. Replaces the existing calendar,
   * played matches included, once the organizer confirmed (`overwrite`);
   * without it, an existing calendar answers 409 SCHEDULE_EXISTS with the
   * match counts so the app can ask first. `competitions` picks which
   * categories/divisions take part and in what order (all, by default).
   */
  async generateAll(
    organizationId: string,
    tournamentId: string,
    dto: GenerateFullScheduleDto,
  ) {
    const tournament = await this.tournamentsService.assertTournamentIsEditable(
      organizationId,
      tournamentId,
    );
    const fieldOrder = numberingOrder(
      await this.assertFieldsBelongToTournament(tournamentId, dto.fieldIds),
    );

    const phases = await this.prisma.competitionPhase.findMany({
      where: { category: { tournamentId } },
      include: {
        category: true,
        division: true,
        knockoutBracket: true,
        groups: {
          orderBy: { position: 'asc' },
          include: { teams: { orderBy: { position: 'asc' } } },
        },
      },
      orderBy: [{ category: { position: 'asc' } }, { position: 'asc' }],
    });

    // One "competition" per category, or per category and division when
    // divisions play separately (each division then has its own phases),
    // keyed "categoryId|divisionId" ("categoryId|" without division).
    // Default turn order: category position, then creation (categories often
    // all keep position 0), then division position.
    const competitions = new Map<
      string,
      { order: [number, number, number]; phases: typeof phases }
    >();
    for (const phase of phases) {
      const key = `${phase.categoryId}|${phase.divisionId ?? ''}`;
      const entry = competitions.get(key) ?? {
        order: [
          phase.category.position,
          phase.category.createdAt?.getTime() ?? 0,
          phase.division?.position ?? Number.MAX_SAFE_INTEGER,
        ] as [number, number, number],
        phases: [],
      };
      entry.phases.push(phase);
      competitions.set(key, entry);
    }
    let ordered = [...competitions.values()].sort(
      (a, b) =>
        a.order[0] - b.order[0] ||
        a.order[1] - b.order[1] ||
        a.order[2] - b.order[2],
    );
    // The organizer's own order -- and choice: only these competitions are
    // (re)generated, the others' slots are kept and avoided.
    if (dto.competitions?.length) {
      const keys = [...new Set(dto.competitions)];
      // A category (or "no division" scope) of this tournament with no
      // structure yet has nothing to schedule: skipped. A category from
      // elsewhere is refused.
      await this.assertCategoriesInTournament(tournamentId, keys);
      ordered = keys
        .filter((key) => competitions.has(key))
        .map((key) => competitions.get(key)!);
    }
    const phaseIds = ordered.flatMap((competition) =>
      competition.phases.map((phase) => phase.id),
    );

    const existing = await this.prisma.match.findMany({
      where: {
        OR: [
          { group: { phaseId: { in: phaseIds } } },
          { knockoutBracket: { phaseId: { in: phaseIds } } },
        ],
      },
      select: { id: true, timeSlotId: true, status: true },
    });
    const played = existing.filter(
      (match) => match.status !== MatchStatus.SCHEDULED,
    ).length;
    if (existing.length > 0 && !dto.overwrite) {
      throw new ConflictException({
        code: 'SCHEDULE_EXISTS',
        matches: existing.length,
        played,
        message:
          played > 0
            ? `Un calendrier existe déjà (${existing.length} matchs, dont ${played} commencés ou joués : leurs scores seront effacés).`
            : `Un calendrier existe déjà (${existing.length} matchs).`,
      });
    }

    if (
      dto.matchDurationMinutes !== undefined ||
      dto.breakDurationMinutes !== undefined ||
      dto.refereesPerMatch !== undefined
    ) {
      const overrides = {
        ...(dto.matchDurationMinutes !== undefined && {
          matchDurationMinutes: dto.matchDurationMinutes,
        }),
        ...(dto.breakDurationMinutes !== undefined && {
          breakDurationMinutes: dto.breakDurationMinutes,
        }),
        ...(dto.refereesPerMatch !== undefined && {
          refereesPerMatch: dto.refereesPerMatch,
        }),
      };
      await this.prisma.competitionPhase.updateMany({
        where: { id: { in: phaseIds } },
        data: overrides,
      });
      for (const competition of ordered) {
        for (const phase of competition.phases) {
          Object.assign(phase, overrides);
        }
      }
    }

    const fieldCount = dto.fieldIds.length;
    const firstPart: Wave<FullWaveItem>[][] = [];
    const secondPart: Wave<FullWaveItem>[][] = [];
    for (const competition of ordered) {
      const poolPhases = competition.phases.filter(
        (phase) =>
          phase.type === CompetitionPhaseType.GROUP_STAGE && !phase.isSeedPhase,
      );
      const poolWaves: Wave<FullWaveItem>[] = poolPhases.flatMap((phase) => {
        const fixtures: PoolWaveItem[] = phase.groups.flatMap((group) => {
          const singleLeg = generateRoundRobinFixtures(
            group.teams.map((team) => team.id),
          );
          const legs = phase.doubleRoundRobin
            ? [...singleLeg, ...this.returnLeg(singleLeg)]
            : singleLeg;
          return legs.map((fixture) => ({
            ...fixture,
            groupId: group.id,
            categoryId: phase.categoryId,
            refereesPerMatch: phase.refereesPerMatch,
          }));
        });
        fixtures.sort((a, b) => a.round - b.round);
        return rotationsToWaves(
          assignRotations(fixtures, fieldCount),
          phase.matchDurationMinutes,
          phase.breakDurationMinutes,
        ).map((wave) => ({
          ...wave,
          items: wave.items.map((fixture): FullWaveItem => ({
            kind: 'pool',
            fixture,
          })),
        }));
      });

      const brackets: BracketWithPhase[] = competition.phases
        .filter(
          (phase) =>
            phase.type === CompetitionPhaseType.KNOCKOUT &&
            phase.knockoutBracket,
        )
        .map((phase) => ({ ...phase.knockoutBracket!, phase }));
      let plans: KnockoutPlan[] = await this.bracketsService.planKnockout(
        organizationId,
        tournamentId,
        brackets,
        { ignoreExisting: true },
      );
      // The pools start over: every qualifier is "1er Poule A" again until
      // they are played, whatever the replaced calendar had decided.
      if (poolPhases.length > 0) {
        plans = plans.map((plan) => ({
          ...plan,
          slots: plan.slots.map((slot) => ({ ...slot, teamId: null })),
        }));
      }
      const knockoutWaves: Wave<FullWaveItem>[] = this.bracketsService
        .knockoutWaves(plans, fieldCount)
        .map((wave) => ({
          ...wave,
          items: wave.items.map((item): FullWaveItem => ({
            kind: 'knockout',
            item,
          })),
        }));

      // A knockout-only competition has nothing to wait for: it plays along
      // with the pools of the others.
      if (poolWaves.length > 0) {
        firstPart.push(poolWaves);
        secondPart.push(knockoutWaves);
      } else {
        firstPart.push(knockoutWaves);
      }
    }

    const alternate = dto.alternate ?? true;
    const busy = await this.busyIntervals(
      dto.fieldIds,
      existing
        .map((match) => match.timeSlotId)
        .filter((id): id is string => id !== null),
    );
    const pools = placeWaves(
      interleaveWaves(firstPart, alternate),
      dto.fieldIds,
      new Date(dto.startDateTime),
      busy,
      { balanceFields: dto.balanceFields, fieldOrder },
    );
    if (pools.placed.length === 0 && secondPart.every((list) => !list.length)) {
      throw new BadRequestException(
        'Aucun match à planifier : générez d’abord la structure des catégories.',
      );
    }
    const knockoutStart = pools.lastEnd
      ? new Date(
          pools.lastEnd.getTime() +
            (dto.breakBetweenPhasesMinutes ??
              DEFAULT_BREAK_BETWEEN_PHASES_MINUTES) *
              60_000,
        )
      : new Date(dto.startDateTime);
    const knockouts = placeWaves(
      interleaveWaves(secondPart, alternate),
      dto.fieldIds,
      knockoutStart,
      [
        ...busy,
        ...pools.placed.map(({ fieldId, start, end }) => ({
          fieldId,
          start,
          end,
        })),
      ],
      { balanceFields: dto.balanceFields, fieldOrder },
    );
    const placed = [...pools.placed, ...knockouts.placed];

    const refereePools = new Map<string, RefereePoolEntry[]>();
    for (const { item } of placed) {
      if (item.kind === 'pool' && !refereePools.has(item.fixture.categoryId)) {
        refereePools.set(
          item.fixture.categoryId,
          await this.buildRefereePool(
            tournamentId,
            item.fixture.categoryId,
            tournament.teamsCanReferee,
          ),
        );
      }
    }

    await this.prisma.$transaction(
      async (tx) => {
        if (existing.length > 0) {
          const ids = existing.map((match) => match.id);
          await tx.matchOfficial.deleteMany({
            where: { matchId: { in: ids } },
          });
          await tx.match.deleteMany({ where: { id: { in: ids } } });
          await tx.timeSlot.deleteMany({
            where: {
              id: {
                in: existing
                  .map((match) => match.timeSlotId)
                  .filter((id): id is string => id !== null),
              },
            },
          });
          // Scores are gone: the pools are no longer "validated".
          await tx.competitionPhase.updateMany({
            where: { id: { in: phaseIds } },
            data: { scoresValidatedAt: null },
          });
        }

        const poolIndex = new Map<string, number>();
        for (const { item, fieldId, start, end } of placed) {
          if (item.kind === 'knockout') {
            await this.bracketsService.createPlannedMatches(tx, [
              { item: item.item, fieldId, start, end },
            ]);
            continue;
          }
          const { fixture } = item;
          const timeSlot = await tx.timeSlot.create({
            data: { fieldId, startTime: start, endTime: end },
          });
          const match = await tx.match.create({
            data: {
              groupId: fixture.groupId,
              homeTeamId: fixture.homeTeamId,
              awayTeamId: fixture.awayTeamId,
              timeSlotId: timeSlot.id,
              round: fixture.round,
            },
          });
          const index = poolIndex.get(fixture.categoryId) ?? 0;
          poolIndex.set(fixture.categoryId, index + 1);
          for (const official of this.pickOfficials(
            refereePools.get(fixture.categoryId) ?? [],
            fixture,
            fixture.refereesPerMatch,
            index,
          )) {
            await tx.matchOfficial.create({
              data: { matchId: match.id, ...official },
            });
          }
        }
      },
      { timeout: 120_000 },
    );

    return {
      matches: placed.length,
      poolMatches: pools.placed.length,
      knockoutMatches: knockouts.placed.length,
      startTime: placed[0]?.start ?? null,
      knockoutStartTime: knockouts.placed[0]?.start ?? null,
      endTime: knockouts.lastEnd ?? pools.lastEnd,
    };
  }

  /**
   * Empties the calendar of the whole tournament, or of the given
   * competitions ("categoryId|divisionId"): pools and knockouts, their time
   * slots and referees -- scores included, so the app asks first. Returns
   * how many matches were removed.
   */
  async resetAll(
    organizationId: string,
    tournamentId: string,
    dto: ResetFullScheduleDto,
  ): Promise<{ removed: number }> {
    await this.tournamentsService.assertTournamentIsEditable(
      organizationId,
      tournamentId,
    );
    const phases = await this.prisma.competitionPhase.findMany({
      where: { category: { tournamentId } },
      select: { id: true, categoryId: true, divisionId: true },
    });
    let selected = phases;
    if (dto.competitions?.length) {
      const keys = new Set(dto.competitions);
      await this.assertCategoriesInTournament(tournamentId, [...keys]);
      selected = phases.filter((phase) =>
        keys.has(`${phase.categoryId}|${phase.divisionId ?? ''}`),
      );
    }
    const phaseIds = selected.map((phase) => phase.id);
    const matches = await this.prisma.match.findMany({
      where: {
        OR: [
          { group: { phaseId: { in: phaseIds } } },
          { knockoutBracket: { phaseId: { in: phaseIds } } },
        ],
      },
      select: { id: true, timeSlotId: true },
    });
    const ids = matches.map((match) => match.id);
    await this.prisma.$transaction([
      this.prisma.matchOfficial.deleteMany({ where: { matchId: { in: ids } } }),
      this.prisma.match.deleteMany({ where: { id: { in: ids } } }),
      this.prisma.timeSlot.deleteMany({
        where: {
          id: {
            in: matches
              .map((match) => match.timeSlotId)
              .filter((id): id is string => id !== null),
          },
        },
      }),
      this.prisma.competitionPhase.updateMany({
        where: { id: { in: phaseIds } },
        data: { scoresValidatedAt: null },
      }),
    ]);
    return { removed: ids.length };
  }

  /**
   * « On a 10 minutes de retard » for the whole tournament: every
   * not-yet-played match of every category moves by the same amount, so
   * alternated categories keep their order.
   */
  async shiftAll(
    organizationId: string,
    tournamentId: string,
    dto: ShiftFullScheduleDto,
  ): Promise<{ moved: number }> {
    await this.tournamentsService.assertTournamentIsEditable(
      organizationId,
      tournamentId,
    );
    const phase: Prisma.CompetitionPhaseWhereInput = {
      category: { tournamentId },
    };
    // knockoutsOnly: the break between the pools and the knockouts.
    const moved = await this.moveScheduled(
      dto.knockoutsOnly
        ? { knockoutBracket: { phase } }
        : { OR: [{ group: { phase } }, { knockoutBracket: { phase } }] },
      dto.minutes,
      dto.knockoutsOnly
        ? 'Aucune phase finale à venir à décaler.'
        : 'Aucun match à venir à décaler dans ce tournoi.',
    );
    return { moved };
  }

  async reset(
    organizationId: string,
    tournamentId: string,
    phaseId: string,
  ): Promise<void> {
    await this.tournamentsService.assertTournamentIsEditable(
      organizationId,
      tournamentId,
    );
    await this.phasesService.assertPhaseExists(tournamentId, phaseId);

    // Same reasoning as list() below -- a phase's matches live on its
    // groups (GROUP_STAGE) or directly on its knockout bracket (KNOCKOUT),
    // never both, so clearing only by `group` silently left a knockout
    // bracket's matches in place.
    const phaseMatchFilter = {
      OR: [{ group: { phaseId } }, { knockoutBracket: { phaseId } }],
    };
    const matches = await this.prisma.match.findMany({
      where: phaseMatchFilter,
      select: { id: true, timeSlotId: true },
    });
    const timeSlotIds = matches
      .map((match) => match.timeSlotId)
      .filter((id): id is string => id !== null);

    await this.prisma.$transaction([
      this.prisma.matchOfficial.deleteMany({
        where: { matchId: { in: matches.map((match) => match.id) } },
      }),
      this.prisma.match.deleteMany({ where: phaseMatchFilter }),
      this.prisma.timeSlot.deleteMany({ where: { id: { in: timeSlotIds } } }),
    ]);
  }

  /**
   * Moves every not-yet-played match of the phase by the same number of
   * minutes (the "on a 10 minutes de retard" button), keeping their relative
   * order and fields. Rejected if a moved slot would overlap a slot this
   * shift doesn't move on the same field.
   */
  async shift(
    organizationId: string,
    tournamentId: string,
    phaseId: string,
    dto: ShiftScheduleDto,
  ) {
    await this.tournamentsService.assertTournamentIsEditable(
      organizationId,
      tournamentId,
    );
    await this.phasesService.assertPhaseExists(tournamentId, phaseId);

    await this.moveScheduled(
      { OR: [{ group: { phaseId } }, { knockoutBracket: { phaseId } }] },
      dto.minutes,
      'Aucun match à venir à décaler dans cette phase.',
    );
    return this.list(organizationId, tournamentId, phaseId);
  }

  /**
   * Moves every not-yet-played match matching `where` by `minutes`,
   * keeping their order and fields; rejected if a moved slot would overlap
   * a slot this move doesn't touch on the same field. Returns how many moved.
   */
  private async moveScheduled(
    where: Prisma.MatchWhereInput,
    minutes: number,
    emptyMessage: string,
  ): Promise<number> {
    const matches = await this.prisma.match.findMany({
      where: {
        ...where,
        status: MatchStatus.SCHEDULED,
        timeSlotId: { not: null },
      },
      include: { timeSlot: true },
    });
    const slots = matches
      .map((match) => match.timeSlot)
      .filter((slot): slot is NonNullable<typeof slot> => slot !== null);
    if (slots.length === 0) {
      throw new BadRequestException(emptyMessage);
    }

    const offsetMs = minutes * 60_000;
    const moved = slots.map((slot) => ({
      id: slot.id,
      fieldId: slot.fieldId,
      startTime: new Date(slot.startTime.getTime() + offsetMs),
      endTime: new Date(slot.endTime.getTime() + offsetMs),
    }));

    const others = await this.prisma.timeSlot.findMany({
      where: {
        fieldId: { in: [...new Set(moved.map((slot) => slot.fieldId))] },
        id: { notIn: moved.map((slot) => slot.id) },
      },
    });
    const clash = moved.some((slot) =>
      others.some(
        (other) =>
          other.fieldId === slot.fieldId &&
          timeRangesOverlap(
            slot.startTime,
            slot.endTime,
            other.startTime,
            other.endTime,
          ),
      ),
    );
    if (clash) {
      throw new ConflictException(
        'Ce décalage ferait chevaucher un autre créneau sur un terrain.',
      );
    }

    await this.prisma.$transaction(
      moved.map((slot) =>
        this.prisma.timeSlot.update({
          where: { id: slot.id },
          data: { startTime: slot.startTime, endTime: slot.endTime },
        }),
      ),
    );
    return moved.length;
  }

  async list(organizationId: string, tournamentId: string, phaseId: string) {
    await this.tournamentsService.assertTournamentExists(
      organizationId,
      tournamentId,
    );
    await this.phasesService.assertPhaseExists(tournamentId, phaseId);

    // A match belongs to this phase either via its group (GROUP_STAGE) or
    // directly via a knockout bracket (KNOCKOUT) -- a phase's matches are
    // never split across both, but querying only `group` silently returned
    // nothing at all for a KNOCKOUT phase, hiding real, already-generated
    // bracket matches from the Scores page.
    const matches = await this.prisma.match.findMany({
      where: { OR: [{ group: { phaseId } }, { knockoutBracket: { phaseId } }] },
      include: MATCH_INCLUDE,
      // `round` orders a bracket's rounds sensibly (semis before the final);
      // `timeSlot` is the tiebreaker within a round-robin round.
      orderBy: [{ round: 'asc' }, { timeSlot: { startTime: 'asc' } }],
    });
    return matches.map((match) => toMatchSummary(match));
  }

  /** The reverse half of a double round-robin: same pairings, home/away swapped, rounds continuing after the first leg's. */
  private returnLeg(
    singleLeg: ReturnType<typeof generateRoundRobinFixtures>,
  ): ReturnType<typeof generateRoundRobinFixtures> {
    if (singleLeg.length === 0) {
      return [];
    }
    const maxRound = Math.max(...singleLeg.map((fixture) => fixture.round));
    return singleLeg.map((fixture) => ({
      round: fixture.round + maxRound,
      homeTeamId: fixture.awayTeamId,
      awayTeamId: fixture.homeTeamId,
    }));
  }

  /** Every "categoryId|divisionId" key names a category of this tournament. */
  private async assertCategoriesInTournament(
    tournamentId: string,
    keys: string[],
  ): Promise<void> {
    const categoryIds = [...new Set(keys.map((key) => key.split('|')[0]))];
    const found = await this.prisma.category.count({
      where: { id: { in: categoryIds }, tournamentId },
    });
    if (found !== categoryIds.length) {
      throw new BadRequestException(
        'Une catégorie ou un niveau demandé n’existe pas dans ce tournoi.',
      );
    }
  }

  /**
   * Time ranges already taken on these fields (other categories' or
   * divisions' matches, manual slots), except the slots in `excludeSlotIds`
   * -- the calendar being replaced.
   */
  async busyIntervals(
    fieldIds: string[],
    excludeSlotIds: string[] = [],
  ): Promise<BusyInterval[]> {
    const slots = await this.prisma.timeSlot.findMany({
      where: {
        fieldId: { in: fieldIds },
        ...(excludeSlotIds.length > 0 && { id: { notIn: excludeSlotIds } }),
      },
      select: { fieldId: true, startTime: true, endTime: true },
    });
    return slots.map((slot) => ({
      fieldId: slot.fieldId,
      start: slot.startTime,
      end: slot.endTime,
    }));
  }

  private async assertFieldsBelongToTournament(
    tournamentId: string,
    fieldIds: string[],
  ) {
    const fields = await this.prisma.field.findMany({
      where: { id: { in: fieldIds }, venue: { tournamentId } },
    });
    if (fields.length !== new Set(fieldIds).size) {
      throw new BadRequestException(
        "Un ou plusieurs terrains n'appartiennent pas à ce tournoi.",
      );
    }
    return fields;
  }

  /** Referees are tournament-wide; team-officials (when enabled) are restricted to the phase's own category. */
  private async buildRefereePool(
    tournamentId: string,
    categoryId: string,
    teamsCanReferee: boolean,
  ): Promise<RefereePoolEntry[]> {
    const referees = await this.prisma.referee.findMany({
      where: { tournamentId },
      orderBy: { lastName: 'asc' },
    });
    const pool: RefereePoolEntry[] = referees.map((referee) => ({
      refereeId: referee.id,
    }));

    if (teamsCanReferee) {
      const teams = await this.prisma.team.findMany({
        where: { tournamentId, categoryId },
        select: { id: true },
        orderBy: { position: 'asc' },
      });
      pool.push(...teams.map((team) => ({ refereeingTeamId: team.id })));
    }
    return pool;
  }

  private pickOfficials(
    pool: RefereePoolEntry[],
    fixture: FlatFixture,
    refereesPerMatch: number,
    matchIndex: number,
  ): RefereePoolEntry[] {
    const eligible = pool.filter(
      (entry) =>
        entry.refereeingTeamId === undefined ||
        (entry.refereeingTeamId !== fixture.homeTeamId &&
          entry.refereeingTeamId !== fixture.awayTeamId),
    );
    if (eligible.length === 0) {
      return [];
    }

    const picks: RefereePoolEntry[] = [];
    for (let i = 0; i < Math.min(refereesPerMatch, eligible.length); i++) {
      picks.push(eligible[(matchIndex + i) % eligible.length]);
    }
    return picks;
  }
}
