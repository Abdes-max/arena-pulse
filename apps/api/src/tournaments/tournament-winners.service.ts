import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { getWinnerTeamId } from './match-outcome.util';
import { StandingsService } from './standings.service';

export interface TournamentWinner {
  teamName: string;
  logoUrl: string | null;
}

/**
 * Winners shown on the public tournament cards (« Vainqueur » + logo), as
 * soon as there is one -- same champion rule as the Wrapped recap
 * (wrapped.service.ts), per competition:
 * - with a knockout phase: the winner of the main bracket's final (the
 *   first non-seed knockout phase, by position, of each category and
 *   division -- a consolante never crowns anyone);
 * - pools only, a single pool: its first once every match is played (and
 *   not part of an unresolved tie). Several pools with no knockout phase
 *   have no natural winner: nothing is guessed.
 */
@Injectable()
export class TournamentWinnersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly standingsService: StandingsService,
  ) {}

  async winnersFor(
    tournamentIds: string[],
  ): Promise<Map<string, TournamentWinner[]>> {
    const winners = new Map<string, TournamentWinner[]>();
    if (tournamentIds.length === 0) {
      return winners;
    }
    const tournaments = await this.prisma.tournament.findMany({
      where: { id: { in: tournamentIds } },
      select: {
        id: true,
        organizationId: true,
        categories: {
          orderBy: { position: 'asc' },
          select: {
            phases: {
              where: { isSeedPhase: false },
              orderBy: { position: 'asc' },
              select: {
                type: true,
                divisionId: true,
                knockoutBracket: { select: { id: true, size: true } },
                groups: { select: { id: true } },
              },
            },
          },
        },
      },
    });

    // One entry per competition, in display order (category, then division).
    type Slot =
      | { tournamentId: string; bracketId: string; finalRound: number }
      | {
          tournamentId: string;
          organizationId: string;
          groupId: string;
        };
    const slots: Slot[] = [];
    for (const tournament of tournaments) {
      for (const category of tournament.categories) {
        const knockouts = category.phases.filter(
          (phase) => phase.type === 'KNOCKOUT' && phase.knockoutBracket,
        );
        if (knockouts.length > 0) {
          const seen = new Set<string>();
          for (const phase of knockouts) {
            const division = phase.divisionId ?? '';
            if (seen.has(division)) continue;
            seen.add(division);
            slots.push({
              tournamentId: tournament.id,
              bracketId: phase.knockoutBracket!.id,
              finalRound: Math.log2(phase.knockoutBracket!.size),
            });
          }
          continue;
        }
        const pools = category.phases.filter(
          (phase) => phase.type === 'GROUP_STAGE',
        );
        if (pools.length === 1 && pools[0].groups.length === 1) {
          slots.push({
            tournamentId: tournament.id,
            organizationId: tournament.organizationId,
            groupId: pools[0].groups[0].id,
          });
        }
      }
    }

    const bracketIds = slots.flatMap((slot) =>
      'bracketId' in slot ? [slot.bracketId] : [],
    );
    const finals =
      bracketIds.length > 0
        ? await this.prisma.match.findMany({
            where: { knockoutBracketId: { in: bracketIds }, placementBase: 1 },
            select: {
              knockoutBracketId: true,
              round: true,
              homeTeamId: true,
              awayTeamId: true,
              forfeitedTeamId: true,
              status: true,
              homeTeam: { select: { name: true, logoUrl: true } },
              awayTeam: { select: { name: true, logoUrl: true } },
              score: {
                select: {
                  homeScore: true,
                  awayScore: true,
                  homePenaltyScore: true,
                  awayPenaltyScore: true,
                  isValidated: true,
                },
              },
            },
          })
        : [];

    for (const slot of slots) {
      let winner: TournamentWinner | null = null;
      if ('bracketId' in slot) {
        const final = finals.find(
          (match) =>
            match.knockoutBracketId === slot.bracketId &&
            match.round === slot.finalRound,
        );
        const winnerId = final ? getWinnerTeamId(final) : null;
        const team =
          final && winnerId
            ? winnerId === final.homeTeamId
              ? final.homeTeam
              : final.awayTeam
            : null;
        winner = team ? { teamName: team.name, logoUrl: team.logoUrl } : null;
      } else {
        winner = await this.poolWinner(slot);
      }
      if (winner) {
        winners.set(slot.tournamentId, [
          ...(winners.get(slot.tournamentId) ?? []),
          winner,
        ]);
      }
    }
    return winners;
  }

  private async poolWinner(slot: {
    tournamentId: string;
    organizationId: string;
    groupId: string;
  }): Promise<TournamentWinner | null> {
    const { rows, isComplete, unresolvedTies } =
      await this.standingsService.getStandings(
        slot.organizationId,
        slot.tournamentId,
        slot.groupId,
      );
    const first = rows.find((row) => row.position === 1);
    if (
      !isComplete ||
      !first ||
      unresolvedTies.some((tie) =>
        tie.teams.some((team) => team.id === first.teamId),
      )
    ) {
      return null;
    }
    const team = await this.prisma.team.findUnique({
      where: { id: first.teamId },
      select: { name: true, logoUrl: true },
    });
    return team ? { teamName: team.name, logoUrl: team.logoUrl } : null;
  }
}
