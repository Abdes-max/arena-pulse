import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Optional,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrganizationRole } from '../../generated/prisma/client';
import { DEFAULT_MAIL_LANGUAGE, MailLanguage } from '../mail/mail-language';
import { MailService } from '../mail/mail.service';
import { SuperAdminNotificationService } from '../super-admin/notifications/super-admin-notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { DeleteAccountDto } from './dto/delete-account.dto';
import { UpdatePreferencesDto } from './dto/update-preferences.dto';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { PasswordService } from './password.service';
import { TokenService } from './token.service';

const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
// Much shorter than email verification's 24h -- this token grants account
// takeover if intercepted (a new password, not just "confirm an address"),
// so it stays valid only long enough for someone to open their inbox.
const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;

export interface UserSummary {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
}

export interface TokenPair {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwordService: PasswordService,
    private readonly tokenService: TokenService,
    private readonly mailService: MailService,
    private readonly configService: ConfigService,
    @Optional()
    private readonly superAdminNotifications?: SuperAdminNotificationService,
  ) {}

  async register(
    dto: RegisterDto,
    lang: MailLanguage = DEFAULT_MAIL_LANGUAGE,
  ): Promise<{
    status: 'PENDING_EMAIL_VERIFICATION';
    email: string;
  }> {
    const email = dto.email.toLowerCase();
    const existing = await this.findUserByEmail(email);
    if (existing) {
      throw new ConflictException('Un compte existe déjà avec cet email.');
    }

    const passwordHash = await this.passwordService.hash(dto.password);
    const verificationToken = randomBytes(32).toString('base64url');

    const { user, organization } = await this.prisma.$transaction(
      async (tx) => {
        const createdUser = await tx.user.create({
          data: {
            email,
            passwordHash,
            firstName: dto.firstName,
            lastName: dto.lastName,
            emailVerificationTokenHash: this.hashToken(verificationToken),
            emailVerificationExpiresAt: new Date(
              Date.now() + EMAIL_VERIFICATION_TTL_MS,
            ),
          },
        });
        // No organization name: a team manager's account (organizes nothing
        // yet -- POST /organizations creates one later).
        const organizationName = dto.organizationName?.trim();
        if (!organizationName) {
          return { user: createdUser, organization: null };
        }
        const createdOrganization = await tx.organization.create({
          data: { name: organizationName },
        });
        await tx.organizationMember.create({
          data: {
            organizationId: createdOrganization.id,
            userId: createdUser.id,
            role: OrganizationRole.ORG_ADMIN,
          },
        });
        return { user: createdUser, organization: createdOrganization };
      },
    );

    // Best-effort, non-blocking (same rationale as InvitationsService.
    // invite's mail try/catch): the account is already created regardless
    // of whether the email makes it out -- resendVerificationEmail() covers
    // the case where it doesn't.
    try {
      await this.mailService.sendEmailVerificationEmail(
        user.email,
        user.firstName,
        this.buildVerifyEmailUrl(verificationToken),
        lang,
      );
    } catch (error) {
      this.logger.warn(
        `Failed to send verification email to ${user.email}: ${(error as Error).message}`,
      );
    }
    if (organization) {
      try {
        await this.mailService.sendAccountCreatedEmail(
          user.email,
          user.firstName,
          organization.name,
          lang,
        );
      } catch (error) {
        this.logger.warn(
          `Failed to send account confirmation email to ${user.email}: ${(error as Error).message}`,
        );
      }

      void this.superAdminNotifications?.organizationCreated({
        organizationId: organization.id,
        organizationName: organization.name,
        adminName: `${user.firstName} ${user.lastName}`,
        adminEmail: user.email,
      });
    }

    // No session issued here -- register() no longer logs the account in.
    // The account only becomes usable once verifyEmail() confirms the
    // address, which is where issueTokenPair() actually happens.
    return { status: 'PENDING_EMAIL_VERIFICATION', email: user.email };
  }

  async login(dto: LoginDto): Promise<TokenPair & { user: UserSummary }> {
    const user = await this.findUserByEmail(dto.email);
    if (
      !user ||
      user.needsFirstPassword ||
      !(await this.passwordService.verify(user.passwordHash, dto.password))
    ) {
      throw new UnauthorizedException('Identifiants invalides.');
    }
    if (!user.emailVerifiedAt) {
      throw new ForbiddenException(
        'Vérifiez votre email avant de vous connecter.',
      );
    }

    const tokens = await this.issueTokenPair(user.id, user.email, randomUUID());
    return { ...tokens, user: this.toUserSummary(user) };
  }

  /** Consumes a verification token (single use, same pattern as InvitationsService's tokenHash) and logs the now-verified account in directly -- avoids an extra login round-trip right after confirming. */
  async verifyEmail(token: string): Promise<TokenPair & { user: UserSummary }> {
    const user = await this.prisma.user.findUnique({
      where: { emailVerificationTokenHash: this.hashToken(token) },
    });
    if (!user) {
      throw new NotFoundException(
        'Lien de vérification invalide ou déjà utilisé.',
      );
    }
    if (
      !user.emailVerificationExpiresAt ||
      user.emailVerificationExpiresAt < new Date()
    ) {
      throw new NotFoundException('Lien de vérification expiré.');
    }

    const verifiedUser = await this.prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerifiedAt: new Date(),
        emailVerificationTokenHash: null,
        emailVerificationExpiresAt: null,
      },
    });

    const tokens = await this.issueTokenPair(
      verifiedUser.id,
      verifiedUser.email,
      randomUUID(),
    );
    return { ...tokens, user: this.toUserSummary(verifiedUser) };
  }

  /**
   * Always responds the same way whether or not the account exists (avoids
   * leaking which emails are registered) -- same posture as most "forgot
   * password"-style endpoints. Silently no-ops for an already-verified
   * account instead of erroring, since re-requesting a link for a verified
   * account isn't a meaningful error state for the caller.
   */
  async resendVerificationEmail(
    email: string,
    lang: MailLanguage = DEFAULT_MAIL_LANGUAGE,
  ): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || user.emailVerifiedAt || user.needsFirstPassword) {
      return;
    }

    const verificationToken = randomBytes(32).toString('base64url');
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerificationTokenHash: this.hashToken(verificationToken),
        emailVerificationExpiresAt: new Date(
          Date.now() + EMAIL_VERIFICATION_TTL_MS,
        ),
      },
    });

    try {
      await this.mailService.sendEmailVerificationEmail(
        user.email,
        user.firstName,
        this.buildVerifyEmailUrl(verificationToken),
        lang,
      );
    } catch (error) {
      this.logger.warn(
        `Failed to send verification email to ${user.email}: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Same no-leak posture as resendVerificationEmail above: always resolves
   * identically whether or not the account exists, so a caller can never
   * use this to probe which emails are registered.
   */
  async requestPasswordReset(
    email: string,
    lang: MailLanguage = DEFAULT_MAIL_LANGUAGE,
  ): Promise<void> {
    const user = await this.findUserByEmail(email);
    if (!user) {
      return;
    }

    await this.sendPasswordLink(user, lang);
  }

  async sendFirstPasswordLink(email: string, resend: boolean): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (user?.needsFirstPassword) {
      await this.sendPasswordLink(user, DEFAULT_MAIL_LANGUAGE, resend);
    }
  }

  private async sendPasswordLink(
    user: {
      id: string;
      email: string;
      firstName: string;
      needsFirstPassword: boolean;
    },
    lang: MailLanguage,
    resend = true,
  ): Promise<void> {
    const resetToken = randomBytes(32).toString('base64url');
    const now = new Date();
    const data = {
      passwordResetTokenHash: this.hashToken(resetToken),
      passwordResetExpiresAt: new Date(now.getTime() + PASSWORD_RESET_TTL_MS),
    };
    if (user.needsFirstPassword) {
      const updated = await this.prisma.user.updateMany({
        where: {
          id: user.id,
          needsFirstPassword: true,
          ...(!resend
            ? {
                OR: [
                  { passwordResetExpiresAt: null },
                  { passwordResetExpiresAt: { lte: now } },
                ],
              }
            : {}),
        },
        data,
      });
      if (!updated.count) {
        return;
      }
    } else {
      await this.prisma.user.update({ where: { id: user.id }, data });
    }

    try {
      if (user.needsFirstPassword) {
        await this.mailService.sendInfoEmail(user.email, {
          subject: 'Activez votre compte TournArena',
          title: 'Confirmez votre adresse e-mail et créez votre mot de passe.',
          rows: [],
          link: {
            url: this.buildResetPasswordUrl(resetToken),
            label: 'Créer mon mot de passe',
          },
        });
        return;
      }
      await this.mailService.sendPasswordResetEmail(
        user.email,
        user.firstName,
        this.buildResetPasswordUrl(resetToken),
        lang,
      );
    } catch (error) {
      this.logger.warn(
        `Failed to send password reset email to ${user.email}: ${(error as Error).message}`,
      );
    }
  }

  private async findUserByEmail(email: string) {
    const exact = await this.prisma.user.findUnique({ where: { email } });
    if (exact || email === email.toLowerCase()) {
      return exact;
    }
    return this.prisma.user.findUnique({
      where: { email: email.toLowerCase() },
    });
  }

  /**
   * Consumes a reset token (single use, same hash-lookup pattern as
   * verifyEmail) and sets the new password. Every existing refresh token for
   * this account is revoked -- whoever had access to request this reset no
   * longer needs any session that predates it, and anyone who *shouldn't*
   * have had access (the scenario this flow exists to recover from) loses
   * theirs too. No session is issued here: the caller logs in fresh with the
   * new password, same posture as a plain password change.
   */
  async resetPassword(token: string, newPassword: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { passwordResetTokenHash: this.hashToken(token) },
    });
    if (!user) {
      throw new NotFoundException(
        'Lien de réinitialisation invalide ou déjà utilisé.',
      );
    }
    if (
      !user.passwordResetExpiresAt ||
      user.passwordResetExpiresAt < new Date()
    ) {
      throw new NotFoundException('Lien de réinitialisation expiré.');
    }

    const passwordHash = await this.passwordService.hash(newPassword);
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.updateMany({
        where: {
          id: user.id,
          passwordResetTokenHash: this.hashToken(token),
          passwordResetExpiresAt: { gt: new Date() },
        },
        data: {
          passwordHash,
          passwordResetTokenHash: null,
          passwordResetExpiresAt: null,
          ...(user.needsFirstPassword
            ? { needsFirstPassword: false, emailVerifiedAt: new Date() }
            : {}),
        },
      });
      if (!updated.count) {
        throw new NotFoundException('Lien expiré ou déjà utilisé.');
      }
      if (user.needsFirstPassword) {
        await tx.registration.updateMany({
          where: { userId: null, managerEmail: user.email },
          data: {
            userId: user.id,
            guestClaimTokenHash: null,
            guestClaimExpiresAt: null,
          },
        });
      }
      await tx.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    });
  }

  async refresh(presentedToken: string): Promise<TokenPair> {
    const tokenHash = this.tokenService.hashRefreshToken(presentedToken);
    const existing = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
    });

    if (!existing) {
      throw new UnauthorizedException('Session invalide.');
    }

    if (existing.revokedAt) {
      // A previously-rotated-out token is being replayed: treat as a theft
      // signal and revoke the whole rotation chain, forcing a fresh login.
      await this.prisma.refreshToken.updateMany({
        where: { familyId: existing.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException('Session invalide.');
    }

    if (existing.expiresAt < new Date()) {
      throw new UnauthorizedException('Session expirée.');
    }

    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: existing.userId },
    });
    const issued = this.tokenService.issueRefreshToken();

    await this.prisma.$transaction(async (tx) => {
      const newToken = await tx.refreshToken.create({
        data: {
          userId: user.id,
          tokenHash: issued.tokenHash,
          familyId: existing.familyId,
          expiresAt: issued.expiresAt,
        },
      });
      await tx.refreshToken.update({
        where: { id: existing.id },
        data: { revokedAt: new Date(), replacedByTokenId: newToken.id },
      });
    });

    return {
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

  async logout(presentedToken: string): Promise<void> {
    const tokenHash = this.tokenService.hashRefreshToken(presentedToken);
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { memberships: { include: { organization: true } } },
    });
    return {
      ...this.toUserSummary(user),
      adminUiMode: user.adminUiMode,
      organizations: user.memberships.map((membership) => ({
        id: membership.organization.id,
        name: membership.organization.name,
        role: membership.role,
      })),
    };
  }

  /** Admin web display preferences (simple/full mode) -- returns the refreshed profile. */
  async updatePreferences(userId: string, dto: UpdatePreferencesDto) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { adminUiMode: dto.adminUiMode },
    });
    return this.getProfile(userId);
  }

  /**
   * Self-service account deletion (feat/171). Password re-confirmation is
   * the only friction step -- the product has no 2FA, so this is the sole
   * guard against an accidental click on a session left open.
   *
   * Every organization this user is the *sole* member of is deleted outright
   * (Organization's `onDelete: Cascade` chain takes every tournament,
   * category, match, registration, team, player, referee, sponsor,
   * subscription and publication order down with it) -- with nobody left to
   * manage it, there's no "ongoing tournament" left to justify retaining
   * that data, unlike the multi-member case. For every other organization
   * this user belongs to, only their own membership row disappears
   * (`OrganizationMember`'s own `onDelete: Cascade` on the User row) and the
   * organization/its data is untouched, unless doing so would leave it with
   * members but no ORG_ADMIN -- that case is rejected up front instead,
   * mirroring OrganizationsService.assertNotLastAdmin. RefreshTokens and
   * TournamentAdministrator rows also cascade automatically from the User
   * delete; sent Invitations lose their "invited by" attribution
   * (`onDelete: SetNull`) rather than being deleted, so a pending invite
   * this account sent still works for its recipient.
   */
  async deleteAccount(userId: string, dto: DeleteAccountDto): Promise<void> {
    // Typed confirmation replaces password re-entry (feat/173) -- checked
    // server-side too, not just a disabled button client-side.
    if (dto.confirmation.trim().toUpperCase() !== 'SUPPRIMER') {
      throw new BadRequestException(
        'Confirmation invalide : tapez SUPPRIMER pour confirmer.',
      );
    }
    await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const soleOrganizationIds =
      await this.assertCanDeleteAccountAndGetSoleOrganizations(userId);
    try {
      await this.prisma.$transaction(async (tx) => {
        // Match rows must be deleted explicitly, up front, rather than left
        // to Organization's own cascading delete below (found 2026-09,
        // first time this ever ran against a real account with real
        // tournament data -- every prior test used a throwaway account with
        // no matches). Root cause, reproduced locally against a freshly
        // migrated DB with plain Prisma/Postgres, no app code involved: a
        // Match is reachable from a Group two different ways once teams
        // exist -- Group -[Cascade]-> Match directly, and
        // Team -[Cascade from Tournament/Category]-> then
        // Match.homeTeamId/awayTeamId -[SetNull]-> Team. When Postgres
        // processes the Team-side SET NULL update on a Match row whose
        // Group has already been cascade-deleted via the other path, it
        // re-validates that row's *other* FK (groupId) against a Group
        // that's already gone and raises Match_groupId_fkey, even though
        // groupId itself was never touched by that statement -- a known
        // multi-path-cascade ordering limitation, not something the schema
        // (already fully onDelete: Cascade end-to-end) can fix. Deleting
        // every Match up front removes both conflicting paths before
        // Organization's cascade ever reaches Team or Group, sidestepping
        // the ordering issue entirely -- same "children before parents,
        // explicit order" approach test/utils/reset-database.ts already
        // relies on for the same reason.
        await tx.match.deleteMany({
          where: {
            OR: [
              {
                group: {
                  phase: {
                    category: {
                      tournament: {
                        organizationId: { in: soleOrganizationIds },
                      },
                    },
                  },
                },
              },
              {
                knockoutBracket: {
                  phase: {
                    category: {
                      tournament: {
                        organizationId: { in: soleOrganizationIds },
                      },
                    },
                  },
                },
              },
            ],
          },
        });
        for (const organizationId of soleOrganizationIds) {
          await tx.organization.delete({ where: { id: organizationId } });
        }
        await tx.user.delete({ where: { id: userId } });
      });
    } catch (error) {
      this.logger.error(
        `deleteAccount failed for user ${userId}: ${(error as Error).message}`,
        (error as Error).stack,
      );
      throw new InternalServerErrorException(
        'Une erreur est survenue lors de la suppression du compte.',
      );
    }
  }

  private async assertCanDeleteAccountAndGetSoleOrganizations(
    userId: string,
  ): Promise<string[]> {
    const memberships = await this.prisma.organizationMember.findMany({
      where: { userId },
      include: { organization: { include: { members: true } } },
    });
    const soleOrganizationIds: string[] = [];
    for (const membership of memberships) {
      const others = membership.organization.members.filter(
        (member) => member.userId !== userId,
      );
      if (others.length === 0) {
        soleOrganizationIds.push(membership.organizationId);
        continue;
      }
      const hasOtherAdmin = others.some(
        (member) => member.role === OrganizationRole.ORG_ADMIN,
      );
      if (!hasOtherAdmin) {
        throw new ConflictException(
          `Vous êtes la seule personne administratrice de « ${membership.organization.name} ». Promouvez un autre membre avant de supprimer votre compte.`,
        );
      }
    }
    return soleOrganizationIds;
  }

  private async issueTokenPair(
    userId: string,
    email: string,
    familyId: string,
  ): Promise<TokenPair> {
    const issued = this.tokenService.issueRefreshToken();
    await this.prisma.refreshToken.create({
      data: {
        userId,
        tokenHash: issued.tokenHash,
        familyId,
        expiresAt: issued.expiresAt,
      },
    });
    return {
      accessToken: this.tokenService.signAccessToken({
        sub: userId,
        email,
        type: 'organizer',
      }),
      expiresIn: this.tokenService.accessTokenExpiresInSeconds,
      refreshToken: issued.token,
      refreshTokenExpiresAt: issued.expiresAt,
    };
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private buildVerifyEmailUrl(token: string): string {
    const adminWebUrl = this.configService.get<string>(
      'ADMIN_WEB_URL',
      'http://localhost:4300',
    );
    return `${adminWebUrl}/verify-email/${token}`;
  }

  // Always the *web* app, same reasoning as buildVerifyEmailUrl above --
  // apps/mobile has no deep-linking set up to catch this link back into the
  // native app (see register.page.ts's own comment on the mobile side), so
  // the reset form itself only ever exists on web.
  private buildResetPasswordUrl(token: string): string {
    const adminWebUrl = this.configService.get<string>(
      'ADMIN_WEB_URL',
      'http://localhost:4300',
    );
    return `${adminWebUrl}/reset-password/${token}`;
  }

  private toUserSummary(user: {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
  }): UserSummary {
    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
    };
  }
}
