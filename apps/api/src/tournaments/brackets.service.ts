import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Category,
  CompetitionPhase,
  CompetitionPhaseType,
  KnockoutBracket,
  Prisma,
} from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  firstRoundPairing,
  isPowerOfTwo,
  isValidFirstRoundOrder,
} from './bracket-seeding.util';
import { CategoriesService } from './categories.service';
import {
  CrossGroupQualificationRulesService,
  QualificationSlot,
} from './cross-group-qualification-rules.service';
import { GenerateAllBracketMatchesDto } from './dto/generate-all-bracket-matches.dto';
import { GenerateBracketMatchesDto } from './dto/generate-bracket-matches.dto';
import { getLoserTeamId, getWinnerTeamId } from './match-outcome.util';
import {
  MATCH_INCLUDE,
  MatchWithRelations,
  toMatchSummary,
} from './match-summary.util';
import { ordinal } from './ordinal.util';
import {
  PlacementSubBracket,
  placementMatchLabel,
  placementSubBrackets,
  placementTargets,
  subBracketMatchCount,
} from './placement-bracket.util';
import { RealtimeService } from './realtime.service';
import { StandingsService } from './standings.service';
import { TournamentsService } from './tournaments.service';
import {
  BusyInterval,
  PlacedItem,
  Wave,
  chunkWaves,
  placeWaves,
} from './wave-scheduling.util';

export type BracketWithPhase = KnockoutBracket & {
  phase: CompetitionPhase & { category: Category };
};

/** One bracket's validated plan: its qualification slots, ready to build rounds from. */
export interface KnockoutPlan {
  bracket: BracketWithPhase;
  slots: QualificationSlot[];
}

/** A knockout match to create, with its bracket (several tiers share waves). */
export interface KnockoutWaveItem {
  bracket: BracketWithPhase;
  slotDef: SlotDef;
}

export interface SlotDef {
  round: number;
  bracketSlot: number;
  isThirdPlaceMatch: boolean;
  placementBase: number;
  homeTeamId: string | null;
  awayTeamId: string | null;
  homeSourceLabel: string | null;
  awaySourceLabel: string | null;
}

@Injectable()
export class BracketsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tournamentsService: TournamentsService,
    private readonly categoriesService: CategoriesService,
    private readonly standingsService: StandingsService,
    private readonly realtimeService: RealtimeService,
    private readonly crossGroupQualificationRulesService: CrossGroupQualificationRulesService,
  ) {}

  async generateMatches(
    organizationId: string,
    tournamentId: string,
    bracketId: string,
    dto: GenerateBracketMatchesDto = {},
  ) {
    await this.tournamentsService.assertTournamentIsEditable(
      organizationId,
      tournamentId,
    );
    const bracket = await this.getOrThrowForTournament(tournamentId, bracketId);

    const existingCount = await this.prisma.match.count({
      where: { knockoutBracketId: bracketId },
    });
    if (existingCount > 0) {
      throw new ConflictException(
        'Les matchs de ce tableau ont déjà été générés.',
      );
    }
    if (!isPowerOfTwo(bracket.size)) {
      throw new BadRequestException(
        `La génération ne prend en charge que des tailles de tableau en puissance de deux (2, 4, 8, 16…) ; taille actuelle : ${bracket.size}.`,
      );
    }

    const slots = await this.resolveQualificationSlots(
      organizationId,
      tournamentId,
      bracket.phaseId,
    );
    if (slots.length !== bracket.size) {
      throw new BadRequestException(
        `Ce tableau doit compter ${bracket.size} équipes qualifiées au total, mais ${slots.length} sont définies par les règles de qualification -- vérifiez la configuration.`,
      );
    }

    const matchDurationMinutes =
      dto.matchDurationMinutes ?? bracket.phase.matchDurationMinutes;
    const breakDurationMinutes =
      dto.breakDurationMinutes ?? bracket.phase.breakDurationMinutes;

    let placed: PlacedItem<KnockoutWaveItem>[] | null = null;
    const plan: KnockoutPlan = { bracket, slots };
    if (dto.fieldIds?.length) {
      if (!dto.startDateTime) {
        throw new BadRequestException(
          'Une date de début est requise pour planifier ce tableau sur des terrains.',
        );
      }
      await this.assertFieldsBelongToTournament(tournamentId, dto.fieldIds);
      placed = placeWaves(
        this.knockoutWaves([plan], dto.fieldIds.length, {
          matchDurationMinutes,
          breakDurationMinutes,
        }),
        dto.fieldIds,
        new Date(dto.startDateTime),
        await this.busyIntervals(dto.fieldIds),
      ).placed;
    }

    const created = await this.prisma.$transaction((tx) =>
      this.createPlannedMatches(
        tx,
        placed ??
          this.knockoutStages([plan])
            .flat()
            .map((item) => ({
              item,
              fieldId: null,
              start: null,
              end: null,
            })),
      ),
    );
    return created.map((match) => toMatchSummary(match));
  }

  /**
   * Generates every knockout tier's matches for a category in one shot --
   * required once qualification splits into multiple tiers (e.g. Ligue des
   * Champions / Europa League from the same pool phase): they must be
   * scheduled together on shared fields, not one at a time. The start time
   * isn't picked by hand -- it's the pool phase's last scheduled match plus
   * a configurable break, computed here so the organizer only enters the
   * break once, on the Calendrier page.
   */
  async generateAllMatches(
    organizationId: string,
    tournamentId: string,
    categoryId: string,
    dto: GenerateAllBracketMatchesDto,
  ) {
    await this.tournamentsService.assertTournamentIsEditable(
      organizationId,
      tournamentId,
    );
    await this.categoriesService.assertCategoryExists(tournamentId, categoryId);

    const knockoutPhases = await this.prisma.competitionPhase.findMany({
      where: {
        categoryId,
        type: CompetitionPhaseType.KNOCKOUT,
        ...(dto.divisionId !== undefined ? { divisionId: dto.divisionId } : {}),
      },
      include: { knockoutBracket: true, category: true },
      orderBy: { position: 'asc' },
    });
    if (knockoutPhases.length === 0) {
      throw new BadRequestException(
        'Cette catégorie n’a aucune phase à élimination directe.',
      );
    }
    const missingBracket = knockoutPhases.find(
      (phase) => !phase.knockoutBracket,
    );
    if (missingBracket) {
      throw new BadRequestException(
        `La phase "${missingBracket.name}" n’a pas encore de tableau.`,
      );
    }
    const brackets: BracketWithPhase[] = knockoutPhases.map((phase) => ({
      ...phase.knockoutBracket!,
      phase,
    }));

    await this.assertFieldsBelongToTournament(tournamentId, dto.fieldIds);

    const poolPhase = await this.prisma.competitionPhase.findFirst({
      where: {
        categoryId,
        type: CompetitionPhaseType.GROUP_STAGE,
        ...(dto.divisionId !== undefined ? { divisionId: dto.divisionId } : {}),
      },
    });

    // A real pool phase feeds the knockout start time (last scheduled pool
    // match's end + a configurable break). A category with no pool phase at
    // all, or only the fictitious seed phase a KNOCKOUT_ONLY structure
    // preset creates (CompetitionPhase.isSeedPhase -- it never has scheduled
    // matches, by design), has nothing to compute from: the organizer picks
    // the start time directly instead.
    let startDateTime: Date;
    if (poolPhase && !poolPhase.isSeedPhase) {
      const lastPoolMatch = await this.prisma.match.findFirst({
        where: { group: { phaseId: poolPhase.id }, timeSlotId: { not: null } },
        include: { timeSlot: true },
        orderBy: { timeSlot: { endTime: 'desc' } },
      });
      if (!lastPoolMatch?.timeSlot) {
        throw new BadRequestException(
          'Générez d’abord le calendrier des poules avant celui de l’élimination directe.',
        );
      }
      startDateTime = new Date(
        lastPoolMatch.timeSlot.endTime.getTime() +
          (dto.breakAfterPoolsMinutes ?? 0) * 60_000,
      );
    } else {
      if (!dto.startDateTime) {
        throw new BadRequestException(
          'Une date de début est requise (cette catégorie n’a pas de phase de poules à partir de laquelle la calculer).',
        );
      }
      startDateTime = new Date(dto.startDateTime);
    }

    const bracketPlans = await this.planKnockout(
      organizationId,
      tournamentId,
      brackets,
    );

    // Waves of matches, round by round: every tier's quarterfinals, then
    // every tier's semifinals... -- a round never starts before the previous
    // one is over, and slots other categories hold on these fields are kept.
    const { placed } = placeWaves(
      this.knockoutWaves(bracketPlans, dto.fieldIds.length, {
        matchDurationMinutes: dto.matchDurationMinutes,
        breakDurationMinutes: dto.breakDurationMinutes,
      }),
      dto.fieldIds,
      startDateTime,
      await this.busyIntervals(dto.fieldIds),
    );
    const created = await this.prisma.$transaction((tx) =>
      this.createPlannedMatches(tx, placed),
    );
    return created.map((match) => toMatchSummary(match));
  }

  /**
   * Validates every bracket up front, cumulating every failure instead of
   * stopping at the first -- the organizer sees the full picture in one pass
   * rather than fixing tiers one error at a time. `ignoreExisting`: the
   * caller deletes the brackets' current matches itself (full regeneration).
   */
  async planKnockout(
    organizationId: string,
    tournamentId: string,
    brackets: BracketWithPhase[],
    { ignoreExisting = false }: { ignoreExisting?: boolean } = {},
  ): Promise<KnockoutPlan[]> {
    const errors: string[] = [];
    const bracketPlans: KnockoutPlan[] = [];
    for (const bracket of brackets) {
      if (!ignoreExisting) {
        const existingCount = await this.prisma.match.count({
          where: { knockoutBracketId: bracket.id },
        });
        if (existingCount > 0) {
          errors.push(`"${bracket.name}" a déjà des matchs générés.`);
          continue;
        }
      }
      if (!isPowerOfTwo(bracket.size)) {
        errors.push(
          `"${bracket.name}" : la taille ${bracket.size} n'est pas une puissance de 2.`,
        );
        continue;
      }
      const slots = await this.resolveQualificationSlots(
        organizationId,
        tournamentId,
        bracket.phaseId,
      );
      if (slots.length !== bracket.size) {
        errors.push(
          `"${bracket.name}" doit compter ${bracket.size} équipes qualifiées au total, mais ${slots.length} sont définies par les règles de qualification.`,
        );
        continue;
      }
      bracketPlans.push({ bracket, slots });
    }
    if (errors.length > 0) {
      throw new BadRequestException(errors.join(' '));
    }
    return bracketPlans;
  }

  /**
   * Every match of these brackets, grouped by distance from the final:
   * all tiers' first stage, then the next... A smaller bracket joins once
   * the shared distance reaches its own first round.
   */
  knockoutStages(plans: KnockoutPlan[]): KnockoutWaveItem[][] {
    if (plans.length === 0) {
      return [];
    }
    const maxTotalRounds = Math.max(
      ...plans.map(({ bracket }) => Math.log2(bracket.size)),
    );
    const stages: KnockoutWaveItem[][] = [];
    for (let fromEnd = maxTotalRounds - 1; fromEnd >= 0; fromEnd--) {
      const stage: KnockoutWaveItem[] = [];
      for (const { bracket, slots } of plans) {
        const totalRounds = Math.log2(bracket.size);
        const round = totalRounds - fromEnd;
        if (round < 1 || round > totalRounds) {
          continue;
        }
        for (const slotDef of this.buildRoundSlotDefs(bracket, slots, round)) {
          stage.push({ bracket, slotDef });
        }
      }
      stages.push(stage);
    }
    return stages;
  }

  /**
   * The brackets' matches as waves on `fieldCount` fields, stage after
   * stage (a wave holds one tier's matches, each tier keeping its own match
   * and break durations unless overridden).
   */
  knockoutWaves(
    plans: KnockoutPlan[],
    fieldCount: number,
    overrides: {
      matchDurationMinutes?: number;
      breakDurationMinutes?: number;
    } = {},
  ): Wave<KnockoutWaveItem>[] {
    return this.knockoutStages(plans).flatMap((stage) => {
      const byBracket = new Map<string, KnockoutWaveItem[]>();
      for (const item of stage) {
        const list = byBracket.get(item.bracket.id) ?? [];
        list.push(item);
        byBracket.set(item.bracket.id, list);
      }
      return [...byBracket.values()].flatMap((items) =>
        chunkWaves(
          items,
          fieldCount,
          overrides.matchDurationMinutes ??
            items[0].bracket.phase.matchDurationMinutes,
          overrides.breakDurationMinutes ??
            items[0].bracket.phase.breakDurationMinutes,
        ),
      );
    });
  }

  /**
   * Builds the slot definitions for one round of one bracket -- round 1
   * seeded with real opponents where known, placeholder-labeled slots
   * otherwise; later rounds always placeholder-labeled ("Vainqueur ...",
   * "Perdant ..." for placement matches: the 3rd-place match, or every
   * placement sub-bracket when the bracket decides all places). Pure (no DB
   * access) so it can be called per-round, letting the caller interleave
   * rounds across several brackets instead of finishing one bracket before
   * starting the next.
   */
  private buildRoundSlotDefs(
    bracket: BracketWithPhase,
    slots: QualificationSlot[],
    round: number,
  ): SlotDef[] {
    if (round === 1) {
      const order = firstRoundPairing(bracket);
      return Array.from({ length: order.length / 2 }, (_, slot) => {
        const home = slots[order[slot * 2] - 1];
        const away = slots[order[slot * 2 + 1] - 1];
        return {
          round: 1,
          bracketSlot: slot,
          isThirdPlaceMatch: false,
          placementBase: 1,
          homeTeamId: home.teamId,
          awayTeamId: away.teamId,
          homeSourceLabel: home.teamId ? null : home.label,
          awaySourceLabel: away.teamId ? null : away.label,
        };
      });
    }

    const subBrackets = this.subBrackets(bracket);
    const slotDefs: SlotDef[] = [];
    for (const sub of subBrackets) {
      const count = subBracketMatchCount(sub, round);
      if (count === 0) {
        continue;
      }
      // Fed by its own winners, or -- on its first round -- by the losers
      // of the sub-bracket right above.
      const source =
        sub.startRound === round
          ? subBrackets.find(
              (candidate) =>
                placementTargets(subBrackets, candidate.base, round - 1)
                  .loserBase === sub.base,
            )
          : sub;
      if (!source) {
        continue;
      }
      const prefix = sub.startRound === round ? 'Perdant' : 'Vainqueur';
      const sourceLabel = placementMatchLabel(source, round - 1);
      for (let slot = 0; slot < count; slot++) {
        slotDefs.push({
          round,
          bracketSlot: slot,
          isThirdPlaceMatch: sub.base === 3,
          placementBase: sub.base,
          homeTeamId: null,
          awayTeamId: null,
          homeSourceLabel: `${prefix} ${sourceLabel} ${2 * slot + 1}`,
          awaySourceLabel: `${prefix} ${sourceLabel} ${2 * slot + 2}`,
        });
      }
    }
    return slotDefs;
  }

  private subBrackets(
    bracket: Pick<
      KnockoutBracket,
      'size' | 'hasRankingMatch' | 'fullPlacement'
    >,
  ): PlacementSubBracket[] {
    return placementSubBrackets(bracket.size, bracket);
  }

  /**
   * Writes knockout matches, each with its time slot when it was placed
   * (fieldId set) -- through `tx`, so a whole generation is atomic.
   */
  async createPlannedMatches(
    tx: Prisma.TransactionClient,
    entries: {
      item: KnockoutWaveItem;
      fieldId: string | null;
      start: Date | null;
      end: Date | null;
    }[],
  ): Promise<MatchWithRelations[]> {
    const matches: MatchWithRelations[] = [];
    for (const { item, fieldId, start, end } of entries) {
      const { bracket, slotDef } = item;
      let timeSlotId: string | undefined;
      if (fieldId && start && end) {
        const timeSlot = await tx.timeSlot.create({
          data: { fieldId, startTime: start, endTime: end },
        });
        timeSlotId = timeSlot.id;
      }
      const match = await tx.match.create({
        data: {
          knockoutBracketId: bracket.id,
          round: slotDef.round,
          bracketSlot: slotDef.bracketSlot,
          isThirdPlaceMatch: slotDef.isThirdPlaceMatch,
          placementBase: slotDef.placementBase,
          homeTeamId: slotDef.homeTeamId,
          awayTeamId: slotDef.awayTeamId,
          homeSourceLabel: slotDef.homeSourceLabel,
          awaySourceLabel: slotDef.awaySourceLabel,
          ...(timeSlotId && { timeSlotId }),
        },
        include: MATCH_INCLUDE,
      });
      matches.push(match);
    }
    return matches;
  }

  /** Time ranges already taken on these fields (other categories, manual slots). */
  private async busyIntervals(fieldIds: string[]): Promise<BusyInterval[]> {
    const slots = await this.prisma.timeSlot.findMany({
      where: { fieldId: { in: fieldIds } },
      select: { fieldId: true, startTime: true, endTime: true },
    });
    return slots.map((slot) => ({
      fieldId: slot.fieldId,
      start: slot.startTime,
      end: slot.endTime,
    }));
  }

  async listMatches(
    organizationId: string,
    tournamentId: string,
    bracketId: string,
  ) {
    await this.tournamentsService.assertTournamentExists(
      organizationId,
      tournamentId,
    );
    await this.getOrThrowForTournament(tournamentId, bracketId);
    const matches = await this.prisma.match.findMany({
      where: { knockoutBracketId: bracketId },
      include: MATCH_INCLUDE,
      orderBy: [{ round: 'asc' }, { bracketSlot: 'asc' }],
    });
    return matches.map((match) => toMatchSummary(match));
  }

  /**
   * Called after a knockout match's score is validated or it's forfeited.
   * Once every match of a sub-bracket in this round has a decided winner,
   * sends its winners to its next round and its losers to the placement
   * sub-bracket below (the 3rd-place match, or places 5-8... when the bracket
   * decides every place) -- a no-op while the round isn't finished, on the
   * final round, or when the target matches already have their teams (safe
   * to call more than once per match).
   */
  async tryAdvanceRound(bracketId: string, round: number): Promise<void> {
    const bracket = await this.prisma.knockoutBracket.findUnique({
      where: { id: bracketId },
      include: { phase: { include: { category: true } } },
    });
    if (!bracket) {
      return;
    }
    const totalRounds = Math.log2(bracket.size);
    if (!Number.isInteger(totalRounds) || round >= totalRounds) {
      return;
    }

    const [roundMatches, nextRoundMatches] = await Promise.all([
      this.prisma.match.findMany({
        where: { knockoutBracketId: bracketId, round },
        include: { score: true },
        orderBy: { bracketSlot: 'asc' },
      }),
      // generateMatches creates every round up front as null-team
      // placeholders -- "already advanced" means the target already has a
      // team, not that it exists.
      this.prisma.match.findMany({
        where: { knockoutBracketId: bracketId, round: round + 1 },
        orderBy: { bracketSlot: 'asc' },
      }),
    ]);
    const subBrackets = this.subBrackets(bracket);
    const updated: string[] = [];

    for (const sub of subBrackets) {
      const subMatches = roundMatches.filter(
        (match) => match.placementBase === sub.base,
      );
      if (subMatches.length === 0) {
        continue;
      }
      const outcomes = subMatches.map((match) => ({
        match,
        winnerTeamId: getWinnerTeamId(match),
      }));
      if (outcomes.some((outcome) => outcome.winnerTeamId === null)) {
        continue;
      }
      const { winnerBase, loserBase } = placementTargets(
        subBrackets,
        sub.base,
        round,
      );
      for (let i = 0; i + 1 < outcomes.length; i += 2) {
        const home = outcomes[i];
        const away = outcomes[i + 1];
        const slot = Math.floor((home.match.bracketSlot ?? i) / 2);
        const targets: [number | null, string | null, string | null][] = [
          [winnerBase, home.winnerTeamId, away.winnerTeamId],
          [loserBase, getLoserTeamId(home.match), getLoserTeamId(away.match)],
        ];
        for (const [base, homeTeamId, awayTeamId] of targets) {
          if (base === null) {
            continue;
          }
          const target = nextRoundMatches.find(
            (m) => m.placementBase === base && m.bracketSlot === slot,
          );
          if (
            !target ||
            target.homeTeamId !== null ||
            target.awayTeamId !== null
          ) {
            continue;
          }
          await this.prisma.match.update({
            where: { id: target.id },
            data: {
              homeTeamId,
              awayTeamId,
              homeSourceLabel: null,
              awaySourceLabel: null,
            },
          });
          updated.push(target.id);
        }
      }
    }
    for (const matchId of updated) {
      this.realtimeService.emit({
        tournamentId: bracket.phase.category.tournamentId,
        type: 'match-updated',
        matchId,
      });
    }
  }

  /**
   * The first-round editor of the Structure page: every qualifier label, the
   * pairing in force (organizer's own, or the standard seeding), and whether it
   * can still change (not once a match of this bracket has a result).
   */
  async getFirstRound(
    organizationId: string,
    tournamentId: string,
    bracketId: string,
  ) {
    await this.tournamentsService.assertTournamentExists(
      organizationId,
      tournamentId,
    );
    const bracket = await this.getOrThrowForTournament(tournamentId, bracketId);
    const slots = await this.resolveQualificationSlots(
      organizationId,
      tournamentId,
      bracket.phaseId,
    );
    return {
      bracketId,
      size: bracket.size,
      qualifiers: slots.map((slot) => slot.label),
      order: firstRoundPairing(bracket).map((seed) => seed - 1),
      custom: isValidFirstRoundOrder(bracket.firstRoundOrder, bracket.size),
      locked: (await this.countBracketProgress(bracketId)) > 0,
    };
  }

  /**
   * Saves the organizer's first-round pairing (null = back to the standard
   * seeding) and applies it to the round-1 matches already generated: their
   * "1er Poule A" labels, or their teams once the pools are validated.
   */
  async setFirstRound(
    organizationId: string,
    tournamentId: string,
    bracketId: string,
    order: number[] | null,
  ) {
    await this.tournamentsService.assertTournamentIsEditable(
      organizationId,
      tournamentId,
    );
    const bracket = await this.getOrThrowForTournament(tournamentId, bracketId);
    if (order !== null && !isValidFirstRoundOrder(order, bracket.size)) {
      throw new BadRequestException(
        `Chaque qualifié doit apparaître une seule fois dans les ${bracket.size / 2} matchs.`,
      );
    }
    if ((await this.countBracketProgress(bracketId)) > 0) {
      throw new ConflictException({
        message:
          'Des matchs de ce tableau ont déjà un score : les affiches ne peuvent plus changer.',
        code: 'BRACKET_IN_PROGRESS',
      });
    }
    const updated = await this.prisma.knockoutBracket.update({
      where: { id: bracketId },
      data: { firstRoundOrder: order === null ? Prisma.DbNull : order },
      include: { phase: { include: { category: true } } },
    });

    const slots = await this.resolveQualificationSlots(
      organizationId,
      tournamentId,
      updated.phaseId,
    );
    if (slots.length === updated.size) {
      const defs = this.buildRoundSlotDefs(updated, slots, 1);
      const roundOne = await this.prisma.match.findMany({
        where: {
          knockoutBracketId: bracketId,
          round: 1,
          placementBase: 1,
        },
        select: { id: true, bracketSlot: true },
      });
      for (const match of roundOne) {
        const def = defs.find(
          (candidate) => candidate.bracketSlot === match.bracketSlot,
        );
        if (!def) {
          continue;
        }
        await this.prisma.match.update({
          where: { id: match.id },
          data: {
            homeTeamId: def.homeTeamId,
            awayTeamId: def.awayTeamId,
            homeSourceLabel: def.homeSourceLabel,
            awaySourceLabel: def.awaySourceLabel,
          },
        });
        this.realtimeService.emit({
          tournamentId,
          type: 'match-updated',
          matchId: match.id,
        });
      }
    }
    return this.getFirstRound(organizationId, tournamentId, bracketId);
  }

  /** Matches of this bracket that already have a score or a result. */
  private countBracketProgress(bracketId: string): Promise<number> {
    return this.prisma.match.count({
      where: {
        knockoutBracketId: bracketId,
        OR: [{ score: { isNot: null } }, { status: { not: 'SCHEDULED' } }],
      },
    });
  }

  /**
   * Puts a bracket back to "teams to be determined": every match loses its
   * teams, score and forfeit, and gets its "1er Poule A" / "Vainqueur ..."
   * placeholder labels back. Used when the pool scores feeding it are
   * reopened. Returns the ids of the matches it reset.
   */
  async resetBracketToPlaceholders(
    organizationId: string,
    tournamentId: string,
    bracketId: string,
  ): Promise<string[]> {
    const bracket = await this.prisma.knockoutBracket.findUnique({
      where: { id: bracketId },
      include: { phase: { include: { category: true } } },
    });
    if (!bracket) {
      return [];
    }
    const matches = await this.prisma.match.findMany({
      where: { knockoutBracketId: bracketId },
      select: {
        id: true,
        round: true,
        bracketSlot: true,
        placementBase: true,
      },
    });

    const totalRounds = Math.log2(bracket.size);
    const slots = await this.resolveQualificationSlots(
      organizationId,
      tournamentId,
      bracket.phaseId,
    );
    // Labels only when the rules describe the whole bracket; otherwise the
    // matches just lose their teams.
    const defs: SlotDef[] =
      Number.isInteger(totalRounds) && slots.length === bracket.size
        ? Array.from({ length: totalRounds }, (_, index) =>
            this.buildRoundSlotDefs(
              bracket,
              slots.map((slot) => ({ ...slot, teamId: null })),
              index + 1,
            ),
          ).flat()
        : [];

    await this.prisma.$transaction([
      this.prisma.matchScore.deleteMany({
        where: { match: { knockoutBracketId: bracketId } },
      }),
      ...matches.map((match) => {
        const def = defs.find(
          (candidate) =>
            candidate.round === match.round &&
            candidate.bracketSlot === match.bracketSlot &&
            candidate.placementBase === match.placementBase,
        );
        return this.prisma.match.update({
          where: { id: match.id },
          data: {
            status: 'SCHEDULED',
            forfeitedTeamId: null,
            homeTeamId: null,
            awayTeamId: null,
            ...(def && {
              homeSourceLabel: def.homeSourceLabel,
              awaySourceLabel: def.awaySourceLabel,
            }),
          },
        });
      }),
    ]);
    return matches.map((match) => match.id);
  }

  /**
   * Called after a pool match's score is validated or it's forfeited.
   * Mirrors tryAdvanceRound, but for round 1: once a pool becomes complete,
   * checks every knockout phase it feeds (directly via QualificationRule or
   * through a CrossGroupQualificationRule) for round-1 matches still
   * waiting on a placeholder, and fills them in for real once *every*
   * feeding pool is complete -- a no-op otherwise, and safe to call more
   * than once (already-resolved matches are simply skipped).
   */
  async tryResolveFirstRound(
    organizationId: string,
    tournamentId: string,
    groupId: string,
  ): Promise<void> {
    const group = await this.prisma.group.findUnique({
      where: { id: groupId },
      select: { phaseId: true },
    });
    if (!group) {
      return;
    }
    const { isComplete } = await this.standingsService.getStandings(
      organizationId,
      tournamentId,
      groupId,
    );
    if (!isComplete) {
      return;
    }

    const [directTargets, crossGroupTargets] = await Promise.all([
      this.prisma.qualificationRule.findMany({
        where: { group: { phaseId: group.phaseId } },
        select: { targetPhaseId: true },
        distinct: ['targetPhaseId'],
      }),
      this.prisma.crossGroupQualificationRule.findMany({
        where: { phaseId: group.phaseId },
        select: { targetPhaseId: true },
        distinct: ['targetPhaseId'],
      }),
    ]);
    const targetPhaseIds = [
      ...new Set([
        ...directTargets.map((rule) => rule.targetPhaseId),
        ...crossGroupTargets.map((rule) => rule.targetPhaseId),
      ]),
    ];

    for (const targetPhaseId of targetPhaseIds) {
      const bracket = await this.prisma.knockoutBracket.findUnique({
        where: { phaseId: targetPhaseId },
        include: { phase: { include: { category: true } } },
      });
      if (!bracket) {
        continue;
      }
      const pendingMatches = await this.prisma.match.findMany({
        where: {
          knockoutBracketId: bracket.id,
          round: 1,
          placementBase: 1,
          OR: [{ homeTeamId: null }, { awayTeamId: null }],
        },
        orderBy: { bracketSlot: 'asc' },
      });
      if (pendingMatches.length === 0) {
        continue;
      }

      const slots = await this.resolveQualificationSlots(
        organizationId,
        tournamentId,
        targetPhaseId,
      );
      if (
        slots.length !== bracket.size ||
        slots.some((slot) => slot.teamId === null)
      ) {
        continue;
      }

      const order = firstRoundPairing(bracket);
      for (const match of pendingMatches) {
        const slotIndex = match.bracketSlot ?? 0;
        const home = slots[order[slotIndex * 2] - 1];
        const away = slots[order[slotIndex * 2 + 1] - 1];
        await this.prisma.match.update({
          where: { id: match.id },
          data: {
            homeTeamId: home.teamId,
            awayTeamId: away.teamId,
            homeSourceLabel: null,
            awaySourceLabel: null,
          },
        });
        this.realtimeService.emit({
          tournamentId: bracket.phase.category.tournamentId,
          type: 'match-updated',
          matchId: match.id,
        });
      }
    }
  }

  /**
   * Enumerates every bracket slot a target phase's qualification rules
   * define, in a fixed canonical order matching `seedOrder`'s indexing --
   * `label` is always computable from the rules alone (e.g. "1er Poule A"),
   * `teamId` is only populated once the slot's source pool(s) are complete
   * (StandingsService.isComplete). A slot never appears with the wrong
   * team: until every pool feeding it is done, `teamId` stays null and only
   * `label` is shown.
   */
  private async resolveQualificationSlots(
    organizationId: string,
    tournamentId: string,
    targetPhaseId: string,
  ): Promise<QualificationSlot[]> {
    const rules = await this.prisma.qualificationRule.findMany({
      where: { targetPhaseId },
      include: {
        group: {
          select: {
            name: true,
            phase: { select: { isSeedPhase: true, scoresValidatedAt: true } },
          },
        },
      },
    });

    const standingsByGroupId = new Map<
      string,
      Awaited<ReturnType<StandingsService['getStandings']>>
    >();
    for (const rule of rules) {
      if (!standingsByGroupId.has(rule.groupId)) {
        standingsByGroupId.set(
          rule.groupId,
          await this.standingsService.getStandings(
            organizationId,
            tournamentId,
            rule.groupId,
          ),
        );
      }
    }

    const directSlots: {
      position: number;
      groupName: string;
      teamId: string | null;
    }[] = [];
    for (const rule of rules) {
      const { rows, isComplete, unresolvedTies } = standingsByGroupId.get(
        rule.groupId,
      )!;
      // A position inside a still-unresolved tie (StandingsController's
      // tie-break-choice endpoint) keeps its team withheld too, even though
      // the pool itself is complete -- exactly *which* team currently sits
      // there is a coin flip (the alphabetical fallback) until the
      // organizer picks.
      const tiedPositions = new Set(
        unresolvedTies.flatMap((tie) =>
          tie.teams
            .map((team) => rows.find((row) => row.teamId === team.id)?.position)
            .filter((position): position is number => position !== undefined),
        ),
      );
      for (
        let position = rule.fromPosition;
        position <= rule.toPosition;
        position++
      ) {
        const teamId =
          isComplete && !tiedPositions.has(position)
            ? (rows.find((row) => row.position === position)?.teamId ?? null)
            : null;
        directSlots.push({ position, groupName: rule.group.name, teamId });
      }
    }
    directSlots.sort(
      (a, b) =>
        a.position - b.position || a.groupName.localeCompare(b.groupName),
    );
    const directQualificationSlots: QualificationSlot[] = directSlots.map(
      (slot) => ({
        teamId: slot.teamId,
        label: `${ordinal(slot.position)} ${slot.groupName}`,
      }),
    );

    // Best-of-position cross-group qualifiers (e.g. "8 best 3rd places") join
    // after every direct per-group qualifier, in their own inter-pool rank
    // order -- they're a distinct tier on top of, not interleaved with, the
    // regular position-range qualifiers above.
    const crossGroupSlots =
      await this.crossGroupQualificationRulesService.resolveSlots(
        organizationId,
        tournamentId,
        targetPhaseId,
      );

    const slots = [...directQualificationSlots, ...crossGroupSlots];
    // The teams are only revealed once the organizer has validated the pool
    // scores feeding this phase (PhaseScoresService); until then only the
    // labels ("1er Poule A") show, so a draw is never frozen from scores that
    // can still change.
    return (await this.sourcePoolsValidated(rules, targetPhaseId))
      ? slots
      : slots.map((slot) => ({ ...slot, teamId: null }));
  }

  /** True when every real pool phase feeding `targetPhaseId` has its scores validated (the fictitious seed phase of a no-pool format never needs it). */
  private async sourcePoolsValidated(
    directRules: {
      group: {
        phase: { isSeedPhase: boolean; scoresValidatedAt: Date | null };
      };
    }[],
    targetPhaseId: string,
  ): Promise<boolean> {
    const crossGroupRules =
      await this.prisma.crossGroupQualificationRule.findMany({
        where: { targetPhaseId },
        select: {
          phase: { select: { isSeedPhase: true, scoresValidatedAt: true } },
        },
      });
    return [
      ...directRules.map((rule) => rule.group.phase),
      ...crossGroupRules.map((rule) => rule.phase),
    ].every((phase) => phase.isSeedPhase || phase.scoresValidatedAt !== null);
  }

  private async assertFieldsBelongToTournament(
    tournamentId: string,
    fieldIds: string[],
  ): Promise<void> {
    const fields = await this.prisma.field.findMany({
      where: { id: { in: fieldIds }, venue: { tournamentId } },
    });
    if (fields.length !== new Set(fieldIds).size) {
      throw new BadRequestException(
        "Un ou plusieurs terrains n'appartiennent pas à ce tournoi.",
      );
    }
  }

  private async getOrThrowForTournament(
    tournamentId: string,
    bracketId: string,
  ): Promise<BracketWithPhase> {
    const bracket = await this.prisma.knockoutBracket.findUnique({
      where: { id: bracketId },
      include: { phase: { include: { category: true } } },
    });
    if (!bracket || bracket.phase.category.tournamentId !== tournamentId) {
      throw new NotFoundException('Tableau introuvable.');
    }
    return bracket;
  }
}
