import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CompetitionPhase,
  Group,
  KnockoutBracket,
} from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CategoriesService } from './categories.service';
import { CreatePhaseDto } from './dto/create-phase.dto';
import { UpdatePhaseDto } from './dto/update-phase.dto';
import { TournamentsService } from './tournaments.service';

type PhaseWithRelations = CompetitionPhase & {
  groups: Group[];
  knockoutBracket: KnockoutBracket | null;
};

@Injectable()
export class PhasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tournamentsService: TournamentsService,
    private readonly categoriesService: CategoriesService,
  ) {}

  async create(
    organizationId: string,
    tournamentId: string,
    categoryId: string,
    dto: CreatePhaseDto,
  ) {
    const tournament = await this.tournamentsService.assertTournamentIsEditable(
      organizationId,
      tournamentId,
    );
    await this.categoriesService.assertCategoryExists(tournamentId, categoryId);
    const divisionId = dto.divisionId ?? null;
    if (!tournament.divisionsAsSeparateCompetitions && divisionId) {
      throw new ConflictException(
        'Les divisions ne sont pas activées pour cette compétition.',
      );
    }
    if (divisionId) {
      const division = await this.prisma.division.findUnique({
        where: { id: divisionId },
      });
      if (!division || division.categoryId !== categoryId) {
        throw new NotFoundException(
          'Division introuvable dans cette catégorie.',
        );
      }
    }
    await this.assertNameAvailable(categoryId, dto.name, divisionId);

    const phase = await this.prisma.competitionPhase.create({
      data: {
        categoryId,
        divisionId: tournament.divisionsAsSeparateCompetitions
          ? divisionId
          : null,
        name: dto.name,
        type: dto.type,
        position: dto.position ?? 0,
        ...(dto.matchDurationMinutes !== undefined && {
          matchDurationMinutes: dto.matchDurationMinutes,
        }),
        ...(dto.breakDurationMinutes !== undefined && {
          breakDurationMinutes: dto.breakDurationMinutes,
        }),
        ...(dto.refereesPerMatch !== undefined && {
          refereesPerMatch: dto.refereesPerMatch,
        }),
        ...(dto.doubleRoundRobin !== undefined && {
          doubleRoundRobin: dto.doubleRoundRobin,
        }),
      },
    });
    return this.toSummary({ ...phase, groups: [], knockoutBracket: null });
  }

  async list(
    organizationId: string,
    tournamentId: string,
    categoryId: string,
    divisionId?: string,
  ) {
    await this.tournamentsService.assertTournamentExists(
      organizationId,
      tournamentId,
    );
    await this.categoriesService.assertCategoryExists(tournamentId, categoryId);
    const phases = await this.prisma.competitionPhase.findMany({
      where: {
        categoryId,
        ...(divisionId !== undefined && {
          divisionId: divisionId === 'none' ? null : divisionId,
        }),
      },
      include: {
        groups: { orderBy: { position: 'asc' } },
        knockoutBracket: true,
      },
      // GROUP_STAGE always before KNOCKOUT (enum declaration order), then
      // creation order within each -- organizers expect to see pools before
      // the bracket they feed into, regardless of the order they were added in.
      orderBy: [{ type: 'asc' }, { position: 'asc' }],
    });
    const feeding = await this.feedingPhaseIds(phases.map((phase) => phase.id));
    return phases.map((phase) => this.toSummary(phase, feeding.has(phase.id)));
  }

  async update(
    organizationId: string,
    tournamentId: string,
    phaseId: string,
    dto: UpdatePhaseDto,
  ) {
    await this.tournamentsService.assertTournamentIsEditable(
      organizationId,
      tournamentId,
    );
    const phase = await this.getOrThrowForTournament(tournamentId, phaseId);
    if (dto.name && dto.name !== phase.name) {
      await this.assertNameAvailable(
        phase.categoryId,
        dto.name,
        phase.divisionId,
        phaseId,
      );
    }

    const updated = await this.prisma.competitionPhase.update({
      where: { id: phaseId },
      data: {
        name: dto.name,
        position: dto.position,
        matchDurationMinutes: dto.matchDurationMinutes,
        breakDurationMinutes: dto.breakDurationMinutes,
        refereesPerMatch: dto.refereesPerMatch,
        doubleRoundRobin: dto.doubleRoundRobin,
        setsToWin: dto.setsToWin,
      },
      include: {
        groups: { orderBy: { position: 'asc' } },
        knockoutBracket: true,
      },
    });
    const feeding = await this.feedingPhaseIds([updated.id]);
    return this.toSummary(updated, feeding.has(updated.id));
  }

  async remove(
    organizationId: string,
    tournamentId: string,
    phaseId: string,
  ): Promise<void> {
    await this.tournamentsService.assertTournamentIsEditable(
      organizationId,
      tournamentId,
    );
    await this.getOrThrowForTournament(tournamentId, phaseId);

    // Deleting the phase cascades to its groups/knockout bracket and, from
    // there, to every match (onDelete: Cascade) -- but Match.timeSlot uses
    // onDelete: SetNull (a TimeSlot's lifecycle belongs to its Field, not
    // any one match), so the calendar slots those matches occupied would
    // otherwise survive, empty and unreferenced, on the field's calendar
    // forever (indistinguishable in the UI from a real still-open slot,
    // just permanently unusable). Same cleanup ScheduleGenerationService's
    // own reset() already does before regenerating a phase's schedule --
    // matches themselves need no explicit delete call here, the phase's own
    // cascade already handles that once this runs first.
    const timeSlotIds = (
      await this.prisma.match.findMany({
        where: {
          OR: [{ group: { phaseId } }, { knockoutBracket: { phaseId } }],
        },
        select: { timeSlotId: true },
      })
    )
      .map((match) => match.timeSlotId)
      .filter((id): id is string => id !== null);

    await this.prisma.$transaction([
      this.prisma.timeSlot.deleteMany({ where: { id: { in: timeSlotIds } } }),
      this.prisma.competitionPhase.delete({ where: { id: phaseId } }),
    ]);
  }

  /** Used by GroupsService/KnockoutBracketsService/QualificationRulesService to validate a phaseId belongs to the tournament in the URL. */
  async assertPhaseExists(
    tournamentId: string,
    phaseId: string,
  ): Promise<CompetitionPhase> {
    return this.getOrThrowForTournament(tournamentId, phaseId);
  }

  private async getOrThrowForTournament(
    tournamentId: string,
    phaseId: string,
  ): Promise<PhaseWithRelations> {
    const phase = await this.prisma.competitionPhase.findUnique({
      where: { id: phaseId },
      include: {
        category: true,
        groups: { orderBy: { position: 'asc' } },
        knockoutBracket: true,
      },
    });
    if (!phase || phase.category.tournamentId !== tournamentId) {
      throw new NotFoundException('Phase introuvable.');
    }
    return phase;
  }

  private async assertNameAvailable(
    categoryId: string,
    name: string,
    divisionId: string | null,
    excludingPhaseId?: string,
  ): Promise<void> {
    const existing = await this.prisma.competitionPhase.findFirst({
      where: {
        categoryId,
        divisionId,
        name,
        ...(excludingPhaseId ? { id: { not: excludingPhaseId } } : {}),
      },
    });
    if (existing) {
      throw new ConflictException(
        'Une phase porte déjà ce nom pour cette catégorie.',
      );
    }
  }

  /** Real pool phases that qualify teams into another phase: those whose scores the organizer validates. */
  private async feedingPhaseIds(phaseIds: string[]): Promise<Set<string>> {
    const [direct, crossGroup] = await Promise.all([
      this.prisma.qualificationRule.findMany({
        where: { group: { phaseId: { in: phaseIds } } },
        select: { group: { select: { phaseId: true } } },
      }),
      this.prisma.crossGroupQualificationRule.findMany({
        where: { phaseId: { in: phaseIds } },
        select: { phaseId: true },
      }),
    ]);
    return new Set([
      ...direct.map((rule) => rule.group.phaseId),
      ...crossGroup.map((rule) => rule.phaseId),
    ]);
  }

  private toSummary(phase: PhaseWithRelations, feedsKnockout = false) {
    return {
      id: phase.id,
      divisionId: phase.divisionId,
      name: phase.name,
      type: phase.type,
      position: phase.position,
      matchDurationMinutes: phase.matchDurationMinutes,
      breakDurationMinutes: phase.breakDurationMinutes,
      refereesPerMatch: phase.refereesPerMatch,
      doubleRoundRobin: phase.doubleRoundRobin,
      setsToWin: phase.setsToWin,
      isSeedPhase: phase.isSeedPhase,
      feedsKnockout: feedsKnockout && !phase.isSeedPhase,
      scoresValidatedAt: phase.scoresValidatedAt,
      groups: phase.groups.map((group) => ({
        id: group.id,
        name: group.name,
        position: group.position,
      })),
      knockoutBracket: phase.knockoutBracket
        ? {
            id: phase.knockoutBracket.id,
            name: phase.knockoutBracket.name,
            size: phase.knockoutBracket.size,
            hasRankingMatch: phase.knockoutBracket.hasRankingMatch,
            fullPlacement: phase.knockoutBracket.fullPlacement,
          }
        : null,
    };
  }
}
