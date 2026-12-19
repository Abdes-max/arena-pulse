import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  InvitationStatus,
  OrganizationRole,
  Prisma,
} from '../../generated/prisma/client';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { PasswordService } from '../auth/password.service';
import { TokenService } from '../auth/token.service';
import { DEFAULT_MAIL_LANGUAGE, MailLanguage } from '../mail/mail-language';
import { MailService } from '../mail/mail.service';
import { PermissionsService } from '../permissions/permissions.service';
import { PrismaService } from '../prisma/prisma.service';
import { AcceptInvitationDto } from './dto/accept-invitation.dto';
import { InviteMemberDto } from './dto/invite-member.dto';
import { TournamentGrantDto } from './dto/tournament-grant.dto';

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface AcceptedExistingMember {
  organization: { id: string; name: string; role: string };
}

// Explicit union (rather than letting TS infer it from the two `return`s
// below) so InvitationsController can narrow on `'refreshToken' in result`
// -- without this annotation, TS's inferred async return type doesn't
// narrow cleanly via `in` and `result.refreshToken` stays `string |
// undefined` even inside the guarded branch.
export interface AcceptedNewAccount extends AcceptedExistingMember {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
}

@Injectable()
export class InvitationsService {
  private readonly logger = new Logger(InvitationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
    private readonly passwordService: PasswordService,
    private readonly tokenService: TokenService,
    private readonly configService: ConfigService,
    private readonly permissionsService: PermissionsService,
  ) {}

  async invite(
    organizationId: string,
    invitedByUserId: string,
    dto: InviteMemberDto,
    lang: MailLanguage = DEFAULT_MAIL_LANGUAGE,
  ) {
    // Compared and stored lowercase: "Ali@…" and "ali@…" are one person.
    const email = dto.email.trim().toLowerCase();
    const existingMember = await this.prisma.organizationMember.findFirst({
      where: {
        organizationId,
        user: { email: { equals: email, mode: 'insensitive' } },
      },
    });
    if (existingMember) {
      throw new ConflictException(
        'Cette personne est déjà membre de cette organisation.',
      );
    }
    const existingPending = await this.prisma.invitation.findFirst({
      where: {
        organizationId,
        email: { equals: email, mode: 'insensitive' },
        status: InvitationStatus.PENDING,
      },
    });
    if (existingPending) {
      throw new ConflictException(
        'Une invitation est déjà en attente pour cet email.',
      );
    }

    const tournamentGrants =
      dto.role === OrganizationRole.ORG_MEMBER
        ? await this.validateGrants(organizationId, dto.tournamentGrants ?? [])
        : [];

    const organization = await this.prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
    });

    const token = randomBytes(32).toString('base64url');
    const invitation = await this.prisma.invitation.create({
      data: {
        organizationId,
        email,
        role: dto.role,
        tournamentGrants:
          tournamentGrants.length > 0
            ? (tournamentGrants as unknown as Prisma.InputJsonValue)
            : Prisma.DbNull,
        tokenHash: this.hashToken(token),
        invitedById: invitedByUserId,
        expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
      },
    });

    try {
      await this.mailService.sendInvitationEmail(
        email,
        organization.name,
        this.buildInviteUrl(token),
        lang,
      );
    } catch (error) {
      // The invitation itself is valid regardless of whether the email made
      // it out — failing the whole request here would leave a PENDING
      // invitation the admin can't see or retry (it already exists, so a
      // second attempt would just hit the duplicate-pending-invite check).
      this.logger.warn(
        `Failed to send invitation email to ${email}: ${(error as Error).message}`,
      );
    }

    return this.toSummary(invitation);
  }

  async listPending(organizationId: string) {
    const invitations = await this.prisma.invitation.findMany({
      where: { organizationId, status: InvitationStatus.PENDING },
      orderBy: { createdAt: 'desc' },
    });
    return invitations.map((invitation) => this.toSummary(invitation));
  }

  private toSummary(invitation: {
    id: string;
    email: string;
    role: OrganizationRole;
    status: InvitationStatus;
    expiresAt: Date;
    tournamentGrants: Prisma.JsonValue;
  }) {
    return {
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      status: invitation.status,
      expiresAt: invitation.expiresAt,
      tournamentGrants: this.readGrants(invitation.tournamentGrants),
    };
  }

  /**
   * Keeps only grants with at least one permission, on tournaments of this
   * organization (404 otherwise), with known permission keys (400 otherwise).
   */
  private async validateGrants(
    organizationId: string,
    grants: TournamentGrantDto[],
  ): Promise<TournamentGrantDto[]> {
    const kept = grants.filter((grant) => grant.permissionKeys.length > 0);
    if (kept.length === 0) {
      return [];
    }
    const tournamentIds = [...new Set(kept.map((grant) => grant.tournamentId))];
    const found = await this.prisma.tournament.count({
      where: { organizationId, id: { in: tournamentIds } },
    });
    if (found !== tournamentIds.length) {
      throw new NotFoundException('Tournoi introuvable.');
    }
    await this.permissionsService.resolveKeysToIds(
      kept.flatMap((grant) => grant.permissionKeys),
    );
    return kept.map((grant) => ({
      tournamentId: grant.tournamentId,
      permissionKeys: [...new Set(grant.permissionKeys)],
    }));
  }

  private readGrants(value: Prisma.JsonValue): TournamentGrantDto[] {
    return Array.isArray(value)
      ? (value as unknown as TournamentGrantDto[])
      : [];
  }

  /**
   * Applies an accepted invitation's tournament grants. Tournaments deleted
   * since the invitation was sent are skipped.
   */
  private async applyGrants(
    tx: Prisma.TransactionClient,
    organizationId: string,
    userId: string,
    value: Prisma.JsonValue,
  ): Promise<void> {
    const grants = this.readGrants(value);
    if (grants.length === 0) {
      return;
    }
    const tournaments = await tx.tournament.findMany({
      where: {
        organizationId,
        id: { in: grants.map((grant) => grant.tournamentId) },
      },
      select: { id: true },
    });
    const existing = new Set(tournaments.map((tournament) => tournament.id));
    const permissions = await tx.permission.findMany({
      where: { key: { in: grants.flatMap((grant) => grant.permissionKeys) } },
    });
    const permissionIdByKey = new Map(
      permissions.map((permission) => [permission.key, permission.id]),
    );
    for (const grant of grants) {
      if (!existing.has(grant.tournamentId)) {
        continue;
      }
      const permissionIds = grant.permissionKeys
        .map((key) => permissionIdByKey.get(key))
        .filter((id): id is string => id !== undefined);
      await tx.tournamentAdministrator.upsert({
        where: {
          tournamentId_userId: { tournamentId: grant.tournamentId, userId },
        },
        create: {
          tournamentId: grant.tournamentId,
          userId,
          permissions: {
            create: permissionIds.map((permissionId) => ({ permissionId })),
          },
        },
        update: {
          permissions: {
            deleteMany: {},
            create: permissionIds.map((permissionId) => ({ permissionId })),
          },
        },
      });
    }
  }

  async revoke(organizationId: string, invitationId: string): Promise<void> {
    const invitation = await this.prisma.invitation.findUnique({
      where: { id: invitationId },
    });
    if (!invitation || invitation.organizationId !== organizationId) {
      throw new NotFoundException('Invitation introuvable.');
    }
    await this.prisma.invitation.update({
      where: { id: invitationId },
      data: { status: InvitationStatus.REVOKED },
    });
  }

  async lookup(token: string) {
    const invitation = await this.findValidPendingByToken(token);
    const existingUser = await this.findUserByEmail(invitation.email);
    return {
      organizationName: invitation.organization.name,
      email: invitation.email,
      role: invitation.role,
      requiresNewAccount: !existingUser,
    };
  }

  async accept(
    token: string,
    currentUser: AuthenticatedUser | null,
    dto: AcceptInvitationDto,
  ): Promise<AcceptedExistingMember | AcceptedNewAccount> {
    const invitation = await this.findValidPendingByToken(token);
    const existingUser = await this.findUserByEmail(invitation.email);

    if (existingUser) {
      if (
        !currentUser ||
        currentUser.email.toLowerCase() !== invitation.email.toLowerCase()
      ) {
        throw new ForbiddenException(
          'Connectez-vous avec le compte invité pour accepter cette invitation.',
        );
      }
      await this.prisma.$transaction(async (tx) => {
        await tx.organizationMember.create({
          data: {
            organizationId: invitation.organizationId,
            userId: existingUser.id,
            role: invitation.role,
          },
        });
        await this.applyGrants(
          tx,
          invitation.organizationId,
          existingUser.id,
          invitation.tournamentGrants,
        );
        await tx.invitation.update({
          where: { id: invitation.id },
          data: { status: InvitationStatus.ACCEPTED, acceptedAt: new Date() },
        });
      });
      return {
        organization: {
          id: invitation.organizationId,
          name: invitation.organization.name,
          role: invitation.role,
        },
      };
    }

    if (!dto.password || !dto.firstName || !dto.lastName) {
      throw new BadRequestException(
        'Mot de passe, prénom et nom requis pour créer un compte.',
      );
    }

    const passwordHash = await this.passwordService.hash(dto.password);
    const { user } = await this.prisma.$transaction(async (tx) => {
      const createdUser = await tx.user.create({
        data: {
          email: invitation.email,
          passwordHash,
          firstName: dto.firstName!,
          lastName: dto.lastName!,
        },
      });
      await tx.organizationMember.create({
        data: {
          organizationId: invitation.organizationId,
          userId: createdUser.id,
          role: invitation.role,
        },
      });
      await this.applyGrants(
        tx,
        invitation.organizationId,
        createdUser.id,
        invitation.tournamentGrants,
      );
      await tx.invitation.update({
        where: { id: invitation.id },
        data: { status: InvitationStatus.ACCEPTED, acceptedAt: new Date() },
      });
      return { user: createdUser };
    });

    const issued = this.tokenService.issueRefreshToken();
    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: issued.tokenHash,
        familyId: user.id,
        expiresAt: issued.expiresAt,
      },
    });

    return {
      organization: {
        id: invitation.organizationId,
        name: invitation.organization.name,
        role: invitation.role,
      },
      accessToken: this.tokenService.signAccessToken({
        sub: user.id,
        email: user.email,
        type: 'organizer',
      }),
      expiresIn: this.tokenService.accessTokenExpiresInSeconds,
      refreshToken: issued.token,
      refreshTokenExpiresAt: issued.expiresAt,
    };
  }

  private async findValidPendingByToken(token: string) {
    const invitation = await this.prisma.invitation.findUnique({
      where: { tokenHash: this.hashToken(token) },
      include: { organization: true },
    });
    if (!invitation || invitation.status !== InvitationStatus.PENDING) {
      throw new NotFoundException('Invitation introuvable ou déjà utilisée.');
    }
    if (invitation.expiresAt < new Date()) {
      throw new NotFoundException('Invitation expirée.');
    }
    return invitation;
  }

  private findUserByEmail(email: string) {
    return this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
    });
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private buildInviteUrl(token: string): string {
    const adminWebUrl = this.configService.get<string>(
      'ADMIN_WEB_URL',
      'http://localhost:4300',
    );
    return `${adminWebUrl}/accept-invitation/${token}`;
  }
}
