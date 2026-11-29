import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { PasswordService } from '../auth/password.service';
import { CreateRegistrationDto } from './dto/create-registration.dto';
import { RegistrationsService } from './registrations.service';
import { Prisma } from '../../generated/prisma/client';

@Injectable()
export class GuestRegistrationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GuestRegistrationService.name);
  private cleanupTimer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly registrations: RegistrationsService,
    private readonly passwords: PasswordService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.cleanupExpired();
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpired();
    }, 60 * 60_000);
    this.cleanupTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
  }

  private async cleanupExpired(): Promise<void> {
    try {
      await this.prisma.pendingGuestRegistration.deleteMany({
        where: { expiresAt: { lt: new Date() } },
      });
    } catch (error) {
      this.logger.warn(
        `Failed to clean expired guest requests: ${(error as Error).message}`,
      );
    }
  }

  async request(
    slug: string,
    categoryId: string,
    dto: CreateRegistrationDto,
  ): Promise<{ status: string }> {
    const email = dto.managerEmail.trim().toLowerCase();
    const info = await this.registrations.getRegistrationInfo(slug);
    if (
      !info.open ||
      !info.categories.some((category) => category.id === categoryId)
    ) {
      throw new BadRequestException(
        'Les inscriptions ne sont pas ouvertes dans cette catégorie.',
      );
    }
    if (
      info.participantType === 'INDIVIDUAL'
        ? dto.players?.length !== 1
        : !dto.teamName?.trim()
    ) {
      throw new BadRequestException(
        'Le nom de l’équipe ou du joueur est obligatoire.',
      );
    }
    if (
      info.clubDirectoryOnly &&
      info.participantType !== 'INDIVIDUAL' &&
      !dto.externalClubId
    ) {
      throw new BadRequestException('Choisissez un club de l’annuaire.');
    }
    if (
      await this.prisma.user.findFirst({
        where: { email: { equals: email, mode: 'insensitive' } },
      })
    ) {
      throw new ConflictException(
        'Un compte existe déjà avec cet email. Connectez-vous pour vous pré-inscrire.',
      );
    }
    // The form DTO already validates email, phone, team/player and team count.
    // Keep only one live request per address and event to avoid email flooding.
    const recent = await this.prisma.pendingGuestRegistration.findFirst({
      where: {
        email,
        slug,
        expiresAt: { gt: new Date() },
        createdAt: { gt: new Date(Date.now() - 60_000) },
      },
    });
    if (recent) return { status: 'PENDING_EMAIL_VERIFICATION' };
    const token = randomBytes(32).toString('base64url');
    await this.prisma.pendingGuestRegistration.create({
      data: {
        tokenHash: createHash('sha256').update(token).digest('hex'),
        email,
        slug,
        categoryId,
        payload: JSON.parse(
          JSON.stringify({ ...dto, managerEmail: email }),
        ) as Prisma.InputJsonValue,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });
    const webUrl = this.config
      .get<string>('ADMIN_WEB_URL', 'http://localhost:4200')
      .replace(/\/$/, '');
    try {
      await this.mail.sendInfoEmail(email, {
        subject: 'Confirmez votre pré-inscription',
        title:
          'Validez votre adresse email pour transmettre votre pré-inscription.',
        rows: [
          {
            label: 'Équipe',
            value: dto.teamName ?? 'Inscription individuelle',
          },
        ],
        link: {
          url: `${webUrl}/confirmer-pre-inscription/${token}`,
          label: 'Confirmer ma pré-inscription',
        },
      });
    } catch (error) {
      this.logger.warn(
        `Failed to send guest verification email: ${(error as Error).message}`,
      );
      await this.prisma.pendingGuestRegistration.delete({
        where: { tokenHash: createHash('sha256').update(token).digest('hex') },
      });
      throw new BadRequestException(
        'Impossible d’envoyer le mail de confirmation. Réessayez.',
      );
    }
    return { status: 'PENDING_EMAIL_VERIFICATION' };
  }

  async confirm(token: string): Promise<{
    registrationId: string;
    email: string;
    passwordSetupToken: string;
    tournamentSlug: string;
  }> {
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const pending = await this.prisma.pendingGuestRegistration.findUnique({
      where: { tokenHash },
    });
    if (!pending || pending.expiresAt < new Date()) {
      throw new NotFoundException('Lien de confirmation invalide ou expiré.');
    }
    const dto = pending.payload as unknown as CreateRegistrationDto;
    if (
      await this.prisma.user.findFirst({
        where: { email: { equals: pending.email, mode: 'insensitive' } },
      })
    ) {
      throw new ConflictException(
        'Un compte existe déjà avec cet email. Connectez-vous.',
      );
    }
    const passwordHash = await this.passwords.hash(
      randomBytes(48).toString('base64url'),
    );
    const passwordSetupToken = randomBytes(32).toString('base64url');
    // The guest form deliberately asks for no personal name. The profile can
    // be completed later; the account is recoverable via the password reset flow.
    const user = await this.prisma.user.create({
      data: {
        email: pending.email,
        passwordHash,
        firstName: dto.players?.[0]?.firstName ?? 'Responsable',
        lastName: dto.players?.[0]?.lastName ?? '',
        emailVerifiedAt: new Date(),
        passwordResetTokenHash: createHash('sha256')
          .update(passwordSetupToken)
          .digest('hex'),
        passwordResetExpiresAt: new Date(Date.now() + 30 * 60_000),
      },
    });
    try {
      const result = await this.registrations.createForPlayer(
        pending.slug,
        pending.categoryId,
        user.id,
        dto,
      );
      await this.prisma.pendingGuestRegistration.delete({
        where: { id: pending.id },
      });
      return {
        registrationId: result.registrationId,
        email: pending.email,
        passwordSetupToken,
        tournamentSlug: pending.slug,
      };
    } catch (error) {
      await this.prisma.user.delete({ where: { id: user.id } });
      throw error;
    }
  }
}
