import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  OrganizationRole,
  Permission,
  TournamentAdministrator,
  TournamentAdministratorPermission,
  User,
} from '../../generated/prisma/client';
import { PermissionsService } from '../permissions/permissions.service';
import { PrismaService } from '../prisma/prisma.service';
import type { TournamentGrantDto } from '../organizations/dto/tournament-grant.dto';
import { AddTournamentAdministratorDto } from './dto/add-tournament-administrator.dto';
import { UpdateTournamentAdministratorPermissionsDto } from './dto/update-tournament-administrator-permissions.dto';
import { TournamentsService } from './tournaments.service';

type AdministratorWithRelations = TournamentAdministrator & {
  user: User;
  permissions: (TournamentAdministratorPermission & {
    permission: Permission;
  })[];
};

/**
 * What the caller may do in an organization's tournaments: `all` for an
 * ORG_ADMIN, otherwise the permission keys per tournament they administer
 * (a tournament missing from the map is not theirs at all).
 */
export type TournamentAccess =
  { all: true } | { all: false; byTournament: Map<string, string[]> };

const ADMINISTRATOR_INCLUDE = {
  user: true,
  permissions: { include: { permission: true } },
} as const;

@Injectable()
export class TournamentAdministratorsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tournamentsService: TournamentsService,
    private readonly permissionsService: PermissionsService,
  ) {}

  async list(organizationId: string, tournamentId: string) {
    await this.tournamentsService.assertTournamentExists(
      organizationId,
      tournamentId,
    );
    const administrators = await this.prisma.tournamentAdministrator.findMany({
      where: { tournamentId },
      include: ADMINISTRATOR_INCLUDE,
      orderBy: { createdAt: 'asc' },
    });
    return administrators.map((administrator) => this.toSummary(administrator));
  }

  async add(
    organizationId: string,
    tournamentId: string,
    dto: AddTournamentAdministratorDto,
  ) {
    await this.tournamentsService.assertTournamentIsEditable(
      organizationId,
      tournamentId,
    );

    const membership = await this.prisma.organizationMember.findFirst({
      where: {
        organizationId,
        user: { email: { equals: dto.email.trim(), mode: 'insensitive' } },
      },
    });
    if (!membership) {
      throw new NotFoundException(
        "Cette personne doit d'abord être membre de l'organisation.",
      );
    }

    const existing = await this.prisma.tournamentAdministrator.findUnique({
      where: {
        tournamentId_userId: { tournamentId, userId: membership.userId },
      },
    });
    if (existing) {
      throw new ConflictException(
        'Cette personne est déjà administratrice de ce tournoi.',
      );
    }

    const permissionIds = await this.permissionsService.resolveKeysToIds(
      dto.permissionKeys,
    );

    const administrator = await this.prisma.tournamentAdministrator.create({
      data: {
        tournamentId,
        userId: membership.userId,
        permissions: {
          create: permissionIds.map((permissionId) => ({ permissionId })),
        },
      },
      include: ADMINISTRATOR_INCLUDE,
    });
    return this.toSummary(administrator);
  }

  async updatePermissions(
    organizationId: string,
    tournamentId: string,
    administratorId: string,
    dto: UpdateTournamentAdministratorPermissionsDto,
  ) {
    await this.tournamentsService.assertTournamentIsEditable(
      organizationId,
      tournamentId,
    );
    await this.getOrThrow(tournamentId, administratorId);

    const permissionIds = await this.permissionsService.resolveKeysToIds(
      dto.permissionKeys,
    );

    await this.prisma.tournamentAdministratorPermission.deleteMany({
      where: { tournamentAdministratorId: administratorId },
    });
    await this.prisma.tournamentAdministratorPermission.createMany({
      data: permissionIds.map((permissionId) => ({
        tournamentAdministratorId: administratorId,
        permissionId,
      })),
    });

    const updated = await this.prisma.tournamentAdministrator.findUniqueOrThrow(
      {
        where: { id: administratorId },
        include: ADMINISTRATOR_INCLUDE,
      },
    );
    return this.toSummary(updated);
  }

  async remove(
    organizationId: string,
    tournamentId: string,
    administratorId: string,
  ): Promise<void> {
    await this.tournamentsService.assertTournamentIsEditable(
      organizationId,
      tournamentId,
    );
    await this.getOrThrow(tournamentId, administratorId);
    await this.prisma.tournamentAdministrator.delete({
      where: { id: administratorId },
    });
  }

  async accessFor(
    organizationId: string,
    userId: string,
  ): Promise<TournamentAccess> {
    const membership = await this.prisma.organizationMember.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
    });
    if (membership?.role === OrganizationRole.ORG_ADMIN) {
      return { all: true };
    }
    const administrators = await this.prisma.tournamentAdministrator.findMany({
      where: { userId, tournament: { organizationId } },
      include: { permissions: { include: { permission: true } } },
    });
    return {
      all: false,
      byTournament: new Map(
        administrators.map((administrator) => [
          administrator.tournamentId,
          administrator.permissions.map((grant) => grant.permission.key),
        ]),
      ),
    };
  }

  /** A collaborator's tournaments and permissions, for the Collaborateurs page. */
  async listForMember(
    organizationId: string,
    userId: string,
  ): Promise<TournamentGrantDto[]> {
    await this.getMemberOrThrow(organizationId, userId);
    const administrators = await this.prisma.tournamentAdministrator.findMany({
      where: { userId, tournament: { organizationId } },
      include: { permissions: { include: { permission: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return administrators.map((administrator) => ({
      tournamentId: administrator.tournamentId,
      permissionKeys: administrator.permissions.map(
        (grant) => grant.permission.key,
      ),
    }));
  }

  /**
   * Replaces all of a collaborator's tournament access at once: grants with
   * permissions are created or updated, every other tournament of the
   * organization is taken away.
   */
  async setForMember(
    organizationId: string,
    userId: string,
    grants: TournamentGrantDto[],
  ): Promise<TournamentGrantDto[]> {
    await this.getMemberOrThrow(organizationId, userId);
    const kept = grants.filter((grant) => grant.permissionKeys.length > 0);
    const tournamentIds = [...new Set(kept.map((grant) => grant.tournamentId))];
    const found = await this.prisma.tournament.count({
      where: { organizationId, id: { in: tournamentIds } },
    });
    if (found !== tournamentIds.length) {
      throw new NotFoundException('Tournoi introuvable.');
    }
    const resolved = await Promise.all(
      kept.map(async (grant) => ({
        tournamentId: grant.tournamentId,
        permissionIds: await this.permissionsService.resolveKeysToIds([
          ...new Set(grant.permissionKeys),
        ]),
      })),
    );

    await this.prisma.$transaction(async (tx) => {
      await tx.tournamentAdministrator.deleteMany({
        where: {
          userId,
          tournament: { organizationId },
          tournamentId: { notIn: tournamentIds },
        },
      });
      for (const grant of resolved) {
        const permissions = {
          create: grant.permissionIds.map((permissionId) => ({ permissionId })),
        };
        await tx.tournamentAdministrator.upsert({
          where: {
            tournamentId_userId: { tournamentId: grant.tournamentId, userId },
          },
          create: { tournamentId: grant.tournamentId, userId, permissions },
          update: { permissions: { deleteMany: {}, ...permissions } },
        });
      }
    });
    return this.listForMember(organizationId, userId);
  }

  private async getMemberOrThrow(organizationId: string, userId: string) {
    const membership = await this.prisma.organizationMember.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
    });
    if (!membership) {
      throw new NotFoundException('Membre introuvable.');
    }
    return membership;
  }

  private async getOrThrow(
    tournamentId: string,
    administratorId: string,
  ): Promise<TournamentAdministrator> {
    const administrator = await this.prisma.tournamentAdministrator.findUnique({
      where: { id: administratorId },
    });
    if (!administrator || administrator.tournamentId !== tournamentId) {
      throw new NotFoundException('Administrateur de tournoi introuvable.');
    }
    return administrator;
  }

  private toSummary(administrator: AdministratorWithRelations) {
    return {
      id: administrator.id,
      userId: administrator.userId,
      email: administrator.user.email,
      firstName: administrator.user.firstName,
      lastName: administrator.user.lastName,
      permissionKeys: administrator.permissions.map(
        (grant) => grant.permission.key,
      ),
    };
  }
}
