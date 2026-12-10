import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OrganizationRole } from '../../generated/prisma/client';
import { AuthService } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { isTestUser } from './test-data.util';
import { DeleteUserDto } from './dto/delete-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { SuperAdminAuditLogService } from './super-admin-audit-log.service';
import { SuperAdminOrganizationsService } from './super-admin-organizations.service';

@Injectable()
export class SuperAdminUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: SuperAdminAuditLogService,
    // Injected rather than duplicating deleteOrganizationCascade's
    // file-cleanup logic a second time -- see deleteUser below.
    private readonly organizationsService: SuperAdminOrganizationsService,
    // Sends the verification link after an email change.
    private readonly authService?: AuthService,
  ) {}

  async list() {
    const users = await this.prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      include: { memberships: { include: { organization: true } } },
    });
    return users.map((user) => ({
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      emailVerifiedAt: user.emailVerifiedAt,
      createdAt: user.createdAt,
      isTest: isTestUser(
        user.email,
        user.memberships.map((membership) => membership.organization),
      ),
      organizations: user.memberships.map((membership) => ({
        id: membership.organization.id,
        name: membership.organization.name,
        role: membership.role,
      })),
    }));
  }

  /**
   * Corrects a person's name and/or login email. A new email goes back to
   * "not verified" and gets a verification link, so login waits until the
   * owner of that address confirms it (or a super admin verifies it).
   */
  async updateUser(
    userId: string,
    dto: UpdateUserDto,
    superAdminId: string,
  ): Promise<{
    firstName: string;
    lastName: string;
    email: string;
    emailVerifiedAt: Date | null;
  }> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('Compte introuvable.');
    }
    const firstName = dto.firstName?.trim() ?? user.firstName;
    const lastName = dto.lastName?.trim() ?? user.lastName;
    const email = dto.email?.trim() ?? user.email;
    if (!firstName || !lastName || !email) {
      throw new BadRequestException(
        'Le prénom, le nom et l’e-mail sont requis.',
      );
    }
    const emailChanged = email.toLowerCase() !== user.email.toLowerCase();
    if (emailChanged) {
      const taken = await this.prisma.user.findFirst({
        where: {
          id: { not: userId },
          email: { equals: email, mode: 'insensitive' },
        },
        select: { id: true },
      });
      if (taken) {
        throw new ConflictException('Un autre compte utilise déjà cet e-mail.');
      }
    }

    const changes: string[] = [];
    if (firstName !== user.firstName) {
      changes.push(`prénom : ${user.firstName} → ${firstName}`);
    }
    if (lastName !== user.lastName) {
      changes.push(`nom : ${user.lastName} → ${lastName}`);
    }
    if (email !== user.email) {
      changes.push(`e-mail : ${user.email} → ${email}`);
    }
    if (changes.length === 0) {
      return {
        firstName,
        lastName,
        email,
        emailVerifiedAt: user.emailVerifiedAt,
      };
    }

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        firstName,
        lastName,
        email,
        ...(emailChanged && {
          emailVerifiedAt: null,
          emailVerificationTokenHash: null,
          emailVerificationExpiresAt: null,
        }),
      },
    });
    await this.auditLog.record({
      superAdminId,
      action: 'UPDATE_USER',
      targetType: 'User',
      targetId: userId,
      note: changes.join(' ; '),
    });
    if (emailChanged) {
      await this.authService?.resendVerificationEmail(email);
    }
    return {
      firstName: updated.firstName,
      lastName: updated.lastName,
      email: updated.email,
      emailVerifiedAt: updated.emailVerifiedAt,
    };
  }

  /** Bypasses the emailed link entirely -- for accounts that never received/clicked it and can't otherwise unblock themselves. */
  async verifyEmail(userId: string, superAdminId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('Compte introuvable.');
    }
    if (user.emailVerifiedAt) {
      throw new ConflictException('Cet email est déjà vérifié.');
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        emailVerifiedAt: new Date(),
        emailVerificationTokenHash: null,
        emailVerificationExpiresAt: null,
      },
    });
    await this.auditLog.record({
      superAdminId,
      action: 'VERIFY_USER_EMAIL',
      targetType: 'User',
      targetId: userId,
    });
  }

  /**
   * Super-admin-initiated equivalent of AuthService.deleteAccount -- same
   * sole-organization cascade / "last admin" guard, minus the password
   * check (the super-admin doesn't have the target's password; the typed
   * "SUPPRIMER" confirmation is the safety gate here instead).
   */
  async deleteUser(
    userId: string,
    superAdminId: string,
    dto: DeleteUserDto,
  ): Promise<void> {
    if (dto.confirmation.trim().toUpperCase() !== 'SUPPRIMER') {
      throw new BadRequestException(
        'Confirmation invalide : tapez SUPPRIMER pour confirmer.',
      );
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('Compte introuvable.');
    }
    const soleOrganizationIds =
      await this.assertCanDeleteUserAndGetSoleOrganizations(userId);
    for (const organizationId of soleOrganizationIds) {
      // Deletes its own row + files -- prisma.user.delete below would
      // orphan-cascade the membership anyway, but going through here first
      // keeps every organization deletion audited/logo-cleaned the same
      // way regardless of who triggered it.
      await this.organizationsService.deleteOrganizationCascade(
        organizationId,
        superAdminId,
      );
    }
    await this.prisma.user.delete({ where: { id: userId } });
    await this.auditLog.record({
      superAdminId,
      action: 'DELETE_USER',
      targetType: 'User',
      targetId: userId,
      note: user.email,
    });
  }

  /** Mirrors AuthService.assertCanDeleteAccountAndGetSoleOrganizations exactly, minus the password check it has no way to perform here. */
  private async assertCanDeleteUserAndGetSoleOrganizations(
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
          `Cette personne est la seule administratrice de « ${membership.organization.name} ». Promouvez un autre membre avant de supprimer ce compte.`,
        );
      }
    }
    return soleOrganizationIds;
  }
}
