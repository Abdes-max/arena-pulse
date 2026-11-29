import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import Stripe from 'stripe';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import {
  PLACEHOLDER_TEAM_NAME_PREFIX,
  placeholderTeamNumber,
} from '../tournaments/quick-plateau.service';
import { CategoriesService } from '../tournaments/categories.service';
import { TournamentsService } from '../tournaments/tournaments.service';
import { StripeService } from '../payments/stripe.service';
import { AuthService } from '../auth/auth.service';
import { MailService } from '../mail/mail.service';
import { TeamsService } from '../tournaments/teams.service';
import { CreateRegistrationDto } from './dto/create-registration.dto';
import { RegistrationSettingsDto } from './dto/registration-settings.dto';
import {
  ParticipantType,
  Prisma,
  RegistrationPaymentStatus,
  RegistrationStatus,
  TournamentStatus,
} from '../../generated/prisma/client';
import { SuperAdminNotificationService } from '../super-admin/notifications/super-admin-notification.service';

export interface CreateRegistrationResult {
  /** The first one when several teams were registered at once. */
  registrationId: string;
  registrationIds: string[];
  status: RegistrationStatus;
  /** Always null now: pre-registrations are never paid online. */
  checkoutUrl: string | null;
}

/** Registrations that hold (or wait for) a place: confirmed ones and the legacy paid ones. */
/**
 * Pre-registrations: a player account sends a request (a team and its roster,
 * or themselves for an individual sport), the organizer confirms it, turns it
 * down or puts it on the waiting list, and ticks the payment by hand -- money
 * is collected by the organizer (on site, transfer...), never online. The team
 * only appears in the tournament once confirmed.
 *
 * The former online-payment flow (Stripe checkout) is gone from new
 * registrations; its webhook/confirm handlers stay for the sessions created
 * before.
 */
@Injectable()
export class RegistrationsService {
  private readonly logger = new Logger(RegistrationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tournamentsService: TournamentsService,
    private readonly categoriesService: CategoriesService,
    private readonly stripeService: StripeService,
    private readonly configService: ConfigService,
    private readonly teamsService: TeamsService,
    private readonly authService: AuthService,
    @Optional() private readonly mailService?: MailService,
    @Optional()
    private readonly superAdminNotifications?: SuperAdminNotificationService,
  ) {}

  // ---------------------------------------------------------------- public

  /** What the public registration block shows: open or not, price, places left. */
  async getRegistrationInfo(slug: string) {
    const published = await this.tournamentsService.getPublicBySlug(slug);
    const tournament = await this.prisma.tournament.findUniqueOrThrow({
      where: { id: published.tournamentId },
      include: { sport: true, categories: { orderBy: { position: 'asc' } } },
    });
    const [taken, firstMatchStart] = await Promise.all([
      this.placesTaken(tournament.id),
      this.firstMatchStart(tournament.id),
    ]);
    return {
      open: this.isOpen(tournament, firstMatchStart),
      // Closed because the first match has kicked off (see firstMatchStart).
      started: this.hasStarted(firstMatchStart),
      registrationsOpen: tournament.registrationsOpen,
      clubDirectoryOnly: tournament.registrationClubDirectoryOnly,
      opensAt: tournament.registrationOpensAt,
      closesAt: tournament.registrationClosesAt,
      paymentInfo: tournament.registrationPaymentInfo,
      participantType: tournament.sport.participantType,
      maxTeamsPerRegistrant: tournament.maxTeamsPerRegistrant,
      categories: tournament.categories.map((category) => ({
        id: category.id,
        name: category.name,
        feeCents: category.registrationFeeCents,
        currency: category.registrationFeeCurrency ?? 'eur',
        maxTeams: category.maxTeams,
        remaining:
          category.maxTeams === null
            ? null
            : Math.max(0, category.maxTeams - (taken.get(category.id) ?? 0)),
      })),
    };
  }

  async createForPlayer(
    slug: string,
    categoryId: string,
    userId: string | null,
    dto: CreateRegistrationDto,
  ): Promise<CreateRegistrationResult> {
    const published = await this.tournamentsService.getPublicBySlug(slug);
    const tournament = await this.prisma.tournament.findUniqueOrThrow({
      where: { id: published.tournamentId },
      include: { sport: true, organization: true },
    });
    const firstMatchStart = await this.firstMatchStart(tournament.id);
    if (this.hasStarted(firstMatchStart)) {
      throw new ConflictException(
        'Les inscriptions sont closes : le tournoi a commencé.',
      );
    }
    if (!this.isOpen(tournament, firstMatchStart)) {
      throw new ConflictException(
        'Les inscriptions ne sont pas ouvertes pour ce tournoi.',
      );
    }
    const category = await this.categoriesService.assertCategoryExists(
      tournament.id,
      categoryId,
    );

    // Individual sport: one player, the "team" is named after them.
    const individual =
      tournament.sport.participantType === ParticipantType.INDIVIDUAL;
    if (individual && !userId) {
      throw new UnauthorizedException(
        'Connectez-vous pour inscrire un joueur.',
      );
    }
    if (
      !individual &&
      tournament.registrationClubDirectoryOnly &&
      !dto.externalClubId
    ) {
      throw new BadRequestException(
        "Ce tournoi n'accepte que des clubs de l'annuaire : choisissez le vôtre dans la recherche.",
      );
    }
    const players = dto.players ?? [];
    if (individual && players.length !== 1) {
      throw new BadRequestException(
        'Une inscription individuelle concerne un seul joueur.',
      );
    }
    const teamName = individual
      ? `${players[0].firstName} ${players[0].lastName}`.trim()
      : dto.teamName?.trim();
    if (!teamName) {
      throw new BadRequestException("Le nom de l'équipe est obligatoire.");
    }

    // Several teams of the same club at once, numbered -- within the
    // organizer's per-manager limit, counting this manager's live requests.
    const teamCount = individual ? 1 : (dto.teamCount ?? 1);
    const names =
      teamCount === 1
        ? [teamName]
        : Array.from({ length: teamCount }, (_, i) => `${teamName} ${i + 1}`);
    const claimToken = userId ? null : randomBytes(32).toString('base64url');
    const guestClaim = claimToken
      ? {
          guestClaimTokenHash: this.hashClaimToken(claimToken),
          guestClaimExpiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        }
      : {};
    const { created, needsFirstPassword, email } =
      await this.prisma.$transaction(async (tx) => {
        // Serialize submissions for this tournament so duplicate names, manager
        // limits and a multi-team submission are checked and written together.
        await tx.$queryRaw`SELECT id FROM "Tournament" WHERE id = ${tournament.id} FOR UPDATE`;
        const account = userId
          ? await tx.user.findUniqueOrThrow({ where: { id: userId } })
          : await this.ensureGuestAccount(tx, dto.managerEmail);
        const alreadyRegistered = await tx.registration.count({
          where: {
            tournamentId: tournament.id,
            // Unclaimed requests cannot consume an authenticated manager's limit.
            ...(userId
              ? { userId }
              : {
                  OR: [
                    { userId: account.id },
                    { userId: null, managerEmail: account.email },
                  ],
                }),
            status: {
              notIn: [
                RegistrationStatus.REJECTED,
                RegistrationStatus.CANCELLED,
              ],
            },
          },
        });
        const max = tournament.maxTeamsPerRegistrant;
        if (alreadyRegistered + teamCount > max) {
          throw new ConflictException(
            alreadyRegistered >= max
              ? `Ce tournoi limite à ${max} équipe(s) par responsable : vous avez déjà atteint la limite.`
              : `Ce tournoi limite à ${max} équipe(s) par responsable : vous pouvez encore en inscrire ${max - alreadyRegistered}.`,
          );
        }
        for (const name of names) {
          await this.assertTeamNameAvailable(tournament.id, name, true, tx);
        }
        let taken =
          (await this.placesTaken(tournament.id, tx)).get(category.id) ?? 0;
        const created: { id: string; status: RegistrationStatus }[] = [];
        for (const name of names) {
          const full = category.maxTeams !== null && taken >= category.maxTeams;
          const status = full
            ? RegistrationStatus.WAITLIST
            : RegistrationStatus.PENDING;
          if (!full) {
            taken += 1;
          }
          const registration = await this.createOne(
            tx,
            tournament.id,
            category,
            userId,
            name,
            status,
            individual,
            players,
            userId ? dto : { ...dto, managerEmail: account.email },
            guestClaim,
          );
          created.push({ id: registration.id, status });
        }
        return {
          created,
          needsFirstPassword: account.needsFirstPassword,
          email: account.email,
        };
      });
    if (claimToken && needsFirstPassword) {
      void this.sendActivation(email);
    }
    const status = created[0].status;
    const teamLabel = names.join(', ');

    void this.mail(dto.managerEmail, {
      subject: `Pré-inscription reçue : ${tournament.name}`,
      title:
        status === RegistrationStatus.WAITLIST
          ? "Votre pré-inscription est sur liste d'attente (catégorie complète)."
          : "Votre pré-inscription est bien reçue. L'organisateur va la valider.",
      ...(claimToken && !needsFirstPassword
        ? {
            link: {
              url: `${this.webUrl()}/rattacher-inscription/${claimToken}`,
              label: 'Rattacher la pré-inscription à mon compte',
            },
          }
        : {}),
      rows: [
        { label: 'Tournoi', value: tournament.name },
        { label: 'Catégorie', value: category.name },
        {
          label: individual
            ? 'Joueur'
            : names.length > 1
              ? 'Équipes'
              : 'Équipe',
          value: teamLabel,
        },
        ...(tournament.registrationPaymentInfo
          ? [{ label: 'Paiement', value: tournament.registrationPaymentInfo }]
          : []),
      ],
    });
    void this.notifyOrganizers(tournament.organizationId, {
      subject: `Nouvelle pré-inscription : ${tournament.name}`,
      title: 'Une nouvelle pré-inscription attend votre validation.',
      rows: [
        { label: 'Tournoi', value: tournament.name },
        { label: 'Catégorie', value: category.name },
        {
          label: individual
            ? 'Joueur'
            : names.length > 1
              ? 'Équipes'
              : 'Équipe',
          value: teamLabel,
        },
        { label: 'Contact', value: dto.managerEmail },
      ],
      link: {
        url: `${this.webUrl()}/admin/tournaments/${tournament.id}/teams#inscriptions`,
        label: 'Voir les inscriptions',
      },
    });

    return {
      registrationId: created[0].id,
      registrationIds: created.map((registration) => registration.id),
      status,
      checkoutUrl: null,
    };
  }

  private async ensureGuestAccount(
    tx: Prisma.TransactionClient,
    email: string,
  ) {
    const exact = await tx.user.findUnique({
      where: { email },
      select: { email: true },
    });
    const legacy =
      exact ??
      (await tx.user.findFirst({
        where: { email: { equals: email, mode: 'insensitive' } },
        orderBy: { id: 'asc' },
        select: { email: true },
      }));
    const accountEmail = legacy?.email ?? email;
    return tx.user.upsert({
      where: { email: accountEmail },
      update: { email: accountEmail },
      create: {
        email: accountEmail,
        firstName: '',
        lastName: '',
        // Login rejects provisional accounts before checking the hash.
        passwordHash: '',
        needsFirstPassword: true,
      },
    });
  }

  async updateGuestContact(
    organizationId: string,
    tournamentId: string,
    registrationId: string,
    email: string,
  ) {
    const registration = await this.getForOrganizer(
      organizationId,
      tournamentId,
      registrationId,
    );
    const token = randomBytes(32).toString('base64url');
    const account = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Tournament" WHERE id = ${tournamentId} FOR UPDATE`;
      const account = await this.ensureGuestAccount(tx, email);
      if (registration.managerEmail !== account.email) {
        const tournament = await tx.tournament.findUniqueOrThrow({
          where: { id: tournamentId },
          select: { maxTeamsPerRegistrant: true },
        });
        const existing = await tx.registration.count({
          where: {
            tournamentId,
            OR: [
              { userId: account.id },
              { userId: null, managerEmail: account.email },
            ],
            status: {
              notIn: [
                RegistrationStatus.REJECTED,
                RegistrationStatus.CANCELLED,
              ],
            },
            id: { not: registrationId },
          },
        });
        if (existing >= tournament.maxTeamsPerRegistrant) {
          throw new ConflictException(
            'Ce responsable a atteint le nombre maximal d’équipes.',
          );
        }
      }
      const [updated] = await tx.registration.updateManyAndReturn({
        where: { id: registrationId, tournamentId, userId: null },
        data: {
          managerEmail: account.email,
          guestClaimTokenHash: this.hashClaimToken(token),
          guestClaimExpiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        },
        select: { teamId: true },
      });
      if (!updated) {
        throw new ConflictException(
          'Cette pré-inscription est déjà rattachée à un compte.',
        );
      }
      if (updated.teamId) {
        await tx.team.update({
          where: { id: updated.teamId },
          data: { managerEmail: account.email },
        });
      }
      return account;
    });

    if (account.needsFirstPassword) {
      await this.sendActivation(account.email, true);
    } else {
      await this.mail(email, {
        subject: 'Rattacher votre pré-inscription',
        title: 'Retrouvez votre pré-inscription dans votre espace responsable.',
        rows: [],
        link: {
          url: `${this.webUrl()}/rattacher-inscription/${token}`,
          label: 'Rattacher la pré-inscription à mon compte',
        },
      });
    }
    return this.listForOrganizer(organizationId, tournamentId);
  }

  private async sendActivation(email: string, resend = false): Promise<void> {
    try {
      await this.authService.sendFirstPasswordLink(email, resend);
    } catch (error) {
      this.logger.warn(
        `Failed to prepare account activation: ${String(error)}`,
      );
    }
  }

  async claim(token: string): Promise<void> {
    const guestClaimTokenHash = this.hashClaimToken(token);
    const request = await this.prisma.registration.findFirst({
      where: {
        guestClaimTokenHash,
        guestClaimExpiresAt: { gt: new Date() },
        userId: null,
      },
      select: { managerEmail: true },
    });
    const account =
      request &&
      (await this.prisma.user.findUnique({
        where: { email: request.managerEmail },
      }));
    if (!account) {
      throw new NotFoundException('Lien expiré ou déjà utilisé.');
    }
    const claimed = await this.prisma.registration.updateMany({
      where: {
        guestClaimTokenHash,
        guestClaimExpiresAt: { gt: new Date() },
        managerEmail: account.email,
        userId: null,
      },
      data: {
        userId: account.id,
        guestClaimTokenHash: null,
        guestClaimExpiresAt: null,
      },
    });
    if (!claimed.count) {
      throw new NotFoundException('Lien expiré ou déjà utilisé.');
    }
  }

  private hashClaimToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private createOne(
    tx: Prisma.TransactionClient,
    tournamentId: string,
    category: {
      id: string;
      registrationFeeCents: number | null;
      registrationFeeCurrency: string | null;
    },
    userId: string | null,
    teamName: string,
    status: RegistrationStatus,
    individual: boolean,
    players: { firstName: string; lastName: string; jerseyNumber?: number }[],
    dto: CreateRegistrationDto,
    guestClaim: { guestClaimTokenHash?: string; guestClaimExpiresAt?: Date },
  ) {
    return tx.registration.create({
      data: {
        tournamentId,
        categoryId: category.id,
        userId,
        ...guestClaim,
        teamName,
        externalClubId: individual ? null : (dto.externalClubId ?? null),
        managerEmail: dto.managerEmail,
        managerPhone: dto.managerPhone.trim(),
        amountCents: category.registrationFeeCents ?? 0,
        currency: category.registrationFeeCurrency ?? 'eur',
        status,
        paymentStatus: category.registrationFeeCents
          ? RegistrationPaymentStatus.UNPAID
          : RegistrationPaymentStatus.EXEMPT,
        players: {
          create: players.map((player) => ({
            firstName: player.firstName,
            lastName: player.lastName,
            jerseyNumber: player.jerseyNumber,
          })),
        },
      },
    });
  }

  /** A player withdraws a request that isn't confirmed yet. */
  async cancelForPlayer(userId: string, registrationId: string) {
    const registration = await this.prisma.registration.findUnique({
      where: { id: registrationId },
    });
    if (!registration || registration.userId !== userId) {
      throw new NotFoundException('Inscription introuvable.');
    }
    const cancellable: RegistrationStatus[] = [
      RegistrationStatus.PENDING,
      RegistrationStatus.WAITLIST,
    ];
    if (!cancellable.includes(registration.status)) {
      throw new ConflictException(
        "Cette inscription est déjà traitée : contactez l'organisateur pour l'annuler.",
      );
    }
    await this.prisma.registration.update({
      where: { id: registrationId },
      data: { status: RegistrationStatus.CANCELLED, decidedAt: new Date() },
    });
    return this.listForPlayer(userId);
  }

  // ------------------------------------------------------------- organizer

  async getSettings(organizationId: string, tournamentId: string) {
    await this.tournamentsService.assertTournamentExists(
      organizationId,
      tournamentId,
    );
    const tournament = await this.prisma.tournament.findUniqueOrThrow({
      where: { id: tournamentId },
      include: { sport: true },
    });
    return this.toSettings(
      tournament,
      await this.firstMatchStart(tournamentId),
    );
  }

  async updateSettings(
    organizationId: string,
    tournamentId: string,
    dto: RegistrationSettingsDto,
  ) {
    await this.tournamentsService.assertTournamentIsEditable(
      organizationId,
      tournamentId,
    );
    const tournament = await this.prisma.tournament.update({
      where: { id: tournamentId },
      data: {
        registrationsOpen: dto.open,
        ...(dto.opensAt !== undefined && {
          registrationOpensAt: dto.opensAt ? new Date(dto.opensAt) : null,
        }),
        ...(dto.closesAt !== undefined && {
          registrationClosesAt: dto.closesAt ? new Date(dto.closesAt) : null,
        }),
        ...(dto.paymentInfo !== undefined && {
          registrationPaymentInfo: dto.paymentInfo?.trim() || null,
        }),
        maxTeamsPerRegistrant: dto.maxTeamsPerRegistrant,
        registrationClubDirectoryOnly: dto.clubDirectoryOnly,
      },
      include: { sport: true },
    });
    return this.toSettings(
      tournament,
      await this.firstMatchStart(tournamentId),
    );
  }

  async listForOrganizer(organizationId: string, tournamentId: string) {
    await this.tournamentsService.assertTournamentExists(
      organizationId,
      tournamentId,
    );
    const registrations = await this.prisma.registration.findMany({
      where: { tournamentId },
      include: { category: true, user: true, players: true },
      orderBy: { createdAt: 'desc' },
    });
    return registrations.map((registration) => ({
      id: registration.id,
      teamName: registration.teamName,
      categoryId: registration.categoryId,
      categoryName: registration.category.name,
      managerEmail: registration.managerEmail,
      managerPhone: registration.managerPhone,
      guestContactEditable: registration.userId === null,
      managerEmailVerified:
        !!registration.user?.emailVerifiedAt &&
        registration.user.email === registration.managerEmail,
      status: registration.status,
      paymentStatus: registration.paymentStatus,
      rejectionReason: registration.rejectionReason,
      amountCents: registration.amountCents,
      currency: registration.currency,
      teamId: registration.teamId,
      createdAt: registration.createdAt,
      decidedAt: registration.decidedAt,
      paidAt: registration.paidAt,
      registrant: {
        firstName: registration.user?.firstName ?? '',
        lastName: registration.user?.lastName ?? '',
        email: registration.user?.email ?? registration.managerEmail,
      },
      players: registration.players.map((player) => ({
        firstName: player.firstName,
        lastName: player.lastName,
        jerseyNumber: player.jerseyNumber,
      })),
    }));
  }

  /** Accepts the request: the team (and roster) joins the tournament. */
  async confirm(
    organizationId: string,
    tournamentId: string,
    registrationId: string,
  ) {
    const registration = await this.getForOrganizer(
      organizationId,
      tournamentId,
      registrationId,
    );
    const confirmable: RegistrationStatus[] = [
      RegistrationStatus.PENDING,
      RegistrationStatus.WAITLIST,
      RegistrationStatus.REJECTED,
    ];
    if (!confirmable.includes(registration.status)) {
      throw new ConflictException(
        'Cette inscription ne peut pas être confirmée.',
      );
    }
    const category = await this.prisma.category.findUniqueOrThrow({
      where: { id: registration.categoryId },
    });
    if (
      category.maxTeams !== null &&
      ((await this.placesTaken(tournamentId)).get(category.id) ?? 0) >=
        category.maxTeams
    ) {
      throw new ConflictException({
        message: `La catégorie ${category.name} est complète (${category.maxTeams} places).`,
        code: 'CATEGORY_FULL',
      });
    }
    // Only real teams here: this request itself is still pending.
    await this.assertTeamNameAvailable(
      tournamentId,
      registration.teamName,
      false,
    );
    await this.materialize(registration.id, RegistrationStatus.CONFIRMED);
    await this.decisionMail(
      registration.id,
      'Votre inscription est confirmée.',
    );
    return this.listForOrganizer(organizationId, tournamentId);
  }

  async reject(
    organizationId: string,
    tournamentId: string,
    registrationId: string,
    reason: string | undefined,
  ) {
    const registration = await this.getForOrganizer(
      organizationId,
      tournamentId,
      registrationId,
    );
    await this.releaseTeam(registration);
    await this.prisma.registration.update({
      where: { id: registrationId },
      data: {
        status: RegistrationStatus.REJECTED,
        rejectionReason: reason?.trim() || null,
        decidedAt: new Date(),
      },
    });
    await this.decisionMail(
      registrationId,
      "Votre pré-inscription n'a pas été retenue.",
      reason?.trim() ? [{ label: 'Motif', value: reason.trim() }] : [],
    );
    return this.listForOrganizer(organizationId, tournamentId);
  }

  async waitlist(
    organizationId: string,
    tournamentId: string,
    registrationId: string,
  ) {
    const registration = await this.getForOrganizer(
      organizationId,
      tournamentId,
      registrationId,
    );
    await this.releaseTeam(registration);
    await this.prisma.registration.update({
      where: { id: registrationId },
      data: { status: RegistrationStatus.WAITLIST, decidedAt: new Date() },
    });
    await this.decisionMail(
      registrationId,
      "Votre pré-inscription est sur liste d'attente.",
    );
    return this.listForOrganizer(organizationId, tournamentId);
  }

  async setPayment(
    organizationId: string,
    tournamentId: string,
    registrationId: string,
    paymentStatus: RegistrationPaymentStatus,
  ) {
    await this.getForOrganizer(organizationId, tournamentId, registrationId);
    await this.prisma.registration.update({
      where: { id: registrationId },
      data: {
        paymentStatus,
        paidAt:
          paymentStatus === RegistrationPaymentStatus.PAID ? new Date() : null,
      },
    });
    return this.listForOrganizer(organizationId, tournamentId);
  }

  // ---------------------------------------------------------------- player

  async listForPlayer(userId: string) {
    const registrations = await this.prisma.registration.findMany({
      where: { userId },
      include: { category: true, tournament: true },
      orderBy: { createdAt: 'desc' },
    });
    return registrations.map((registration) => ({
      id: registration.id,
      teamName: registration.teamName,
      status: registration.status,
      paymentStatus: registration.paymentStatus,
      rejectionReason: registration.rejectionReason,
      amountCents: registration.amountCents,
      currency: registration.currency,
      createdAt: registration.createdAt,
      paidAt: registration.paidAt,
      tournament: {
        slug: registration.tournament.slug,
        name: registration.tournament.name,
      },
      category: {
        id: registration.category.id,
        name: registration.category.name,
      },
    }));
  }

  /**
   * The team manager's space: their requests by status, and how the teams
   * they registered (once confirmed, so turned into real teams) did --
   * validated scores only, per team and in total.
   */
  async statsForPlayer(userId: string) {
    const registrations = await this.prisma.registration.findMany({
      where: { userId },
      select: {
        status: true,
        teamId: true,
        teamName: true,
        tournament: { select: { name: true, slug: true } },
        category: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    const teamIds = registrations
      .map((registration) => registration.teamId)
      .filter((teamId): teamId is string => teamId !== null);
    const matches = teamIds.length
      ? await this.prisma.match.findMany({
          where: {
            OR: [
              { homeTeamId: { in: teamIds } },
              { awayTeamId: { in: teamIds } },
            ],
            score: { isValidated: true },
          },
          select: {
            homeTeamId: true,
            awayTeamId: true,
            score: { select: { homeScore: true, awayScore: true } },
          },
        })
      : [];

    const emptyLine = () => ({
      played: 0,
      won: 0,
      drawn: 0,
      lost: 0,
      scored: 0,
      conceded: 0,
    });
    const byTeam = new Map(teamIds.map((teamId) => [teamId, emptyLine()]));
    for (const match of matches) {
      if (!match.score) {
        continue;
      }
      for (const side of ['home', 'away'] as const) {
        const teamId = side === 'home' ? match.homeTeamId : match.awayTeamId;
        const line = teamId ? byTeam.get(teamId) : undefined;
        if (!line) {
          continue;
        }
        const own =
          side === 'home' ? match.score.homeScore : match.score.awayScore;
        const other =
          side === 'home' ? match.score.awayScore : match.score.homeScore;
        line.played += 1;
        line.scored += own;
        line.conceded += other;
        if (own > other) {
          line.won += 1;
        } else if (own < other) {
          line.lost += 1;
        } else {
          line.drawn += 1;
        }
      }
    }

    const teams = registrations
      .filter((registration) => registration.teamId !== null)
      .map((registration) => ({
        tournament: registration.tournament,
        categoryName: registration.category.name,
        teamName: registration.teamName,
        ...(byTeam.get(registration.teamId!) ?? emptyLine()),
      }));
    const totals = teams.reduce((sum, team) => {
      for (const key of Object.keys(sum) as (keyof typeof sum)[]) {
        sum[key] += team[key];
      }
      return sum;
    }, emptyLine());
    const count = (...statuses: RegistrationStatus[]) =>
      registrations.filter((registration) =>
        statuses.includes(registration.status),
      ).length;

    return {
      registrations: {
        total: registrations.length,
        confirmed: count(RegistrationStatus.CONFIRMED, RegistrationStatus.PAID),
        pending: count(
          RegistrationStatus.PENDING,
          RegistrationStatus.PENDING_PAYMENT,
        ),
        waitlist: count(RegistrationStatus.WAITLIST),
        refused: count(
          RegistrationStatus.REJECTED,
          RegistrationStatus.CANCELLED,
        ),
      },
      tournaments: new Set(teams.map((team) => team.tournament.slug)).size,
      totals,
      teams,
    };
  }

  // --------------------------------------------- legacy online payments

  /** Called by PaymentsWebhookController after Stripe signature verification. */
  async handleStripeEvent(event: Stripe.Event): Promise<void> {
    if (event.type !== 'checkout.session.completed') {
      return;
    }
    await this.applyPaidRegistrationSession(event.data.object);
  }

  /** Former flow: a player back from Stripe checks their session directly. */
  async confirmRegistrationPayment(
    userId: string,
    stripeCheckoutSessionId: string,
  ): Promise<void> {
    const registration = await this.prisma.registration.findUnique({
      where: { stripeCheckoutSessionId },
    });
    if (
      !registration ||
      registration.userId !== userId ||
      registration.status !== RegistrationStatus.PENDING_PAYMENT
    ) {
      return;
    }
    const session = await this.stripeService.retrieveCheckoutSession(
      stripeCheckoutSessionId,
    );
    if (session.payment_status === 'paid') {
      await this.applyPaidRegistrationSession(session);
    }
  }

  private async applyPaidRegistrationSession(
    session: Stripe.Checkout.Session,
  ): Promise<void> {
    const registration = await this.prisma.registration.findUnique({
      where: { stripeCheckoutSessionId: session.id },
    });
    if (
      !registration ||
      registration.status !== RegistrationStatus.PENDING_PAYMENT
    ) {
      return;
    }
    const paymentIntentId =
      typeof session.payment_intent === 'string'
        ? session.payment_intent
        : (session.payment_intent?.id ?? null);
    await this.materialize(
      registration.id,
      RegistrationStatus.PAID,
      paymentIntentId,
    );
  }

  // --------------------------------------------------------------- helpers

  /** Open now: the switch is on and today is within the optional dates. */
  /**
   * Kickoff of the tournament's first scheduled match (earliest time slot
   * holding a match), or null while nothing is scheduled -- from then on,
   * nobody can register any more.
   */
  private async firstMatchStart(tournamentId: string): Promise<Date | null> {
    const result = await this.prisma.timeSlot.aggregate({
      where: { field: { venue: { tournamentId } }, match: { isNot: null } },
      _min: { startTime: true },
    });
    return result._min.startTime;
  }

  /** The first match's time has come (current time >= its kickoff). */
  private hasStarted(firstMatchStart: Date | null): boolean {
    return firstMatchStart !== null && firstMatchStart.getTime() <= Date.now();
  }

  private isOpen(
    tournament: {
      registrationsOpen: boolean;
      registrationOpensAt: Date | null;
      registrationClosesAt: Date | null;
    },
    firstMatchStart: Date | null,
  ): boolean {
    const now = Date.now();
    return (
      tournament.registrationsOpen &&
      !this.hasStarted(firstMatchStart) &&
      (!tournament.registrationOpensAt ||
        tournament.registrationOpensAt.getTime() <= now) &&
      (!tournament.registrationClosesAt ||
        tournament.registrationClosesAt.getTime() >= now)
    );
  }

  /** Places held per category (confirmed requests). */
  /**
   * Places taken per category: the teams actually in it -- the organizer's
   * own additions as well as confirmed requests (each confirmed request has
   * its team; one the organizer deleted no longer holds a place).
   */
  private async placesTaken(
    tournamentId: string,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<Map<string, number>> {
    // The quick plateau's « Équipe N » slots hold no place: they are there
    // to be taken by the teams that register (see materialize).
    const teams = await db.team.findMany({
      where: { tournamentId },
      select: { categoryId: true, name: true },
    });
    const taken = new Map<string, number>();
    for (const team of teams) {
      if (placeholderTeamNumber(team.name) === null) {
        taken.set(team.categoryId, (taken.get(team.categoryId) ?? 0) + 1);
      }
    }
    return taken;
  }

  /** The category's first free « Équipe N » slot (lowest N), if any. */
  private async freePlaceholderTeam(
    tx: Prisma.TransactionClient,
    tournamentId: string,
    categoryId: string,
  ): Promise<{ id: string } | null> {
    const teams = await tx.team.findMany({
      where: { tournamentId, categoryId, registration: null },
      select: { id: true, name: true },
    });
    const slots = teams
      .map((team) => ({
        id: team.id,
        number: placeholderTeamNumber(team.name),
      }))
      .filter(
        (slot): slot is { id: string; number: number } => slot.number !== null,
      )
      .sort((a, b) => a.number - b.number);
    return slots[0] ?? null;
  }

  private toSettings(
    tournament: {
      name: string;
      slug: string;
      status: TournamentStatus;
      registrationsOpen: boolean;
      registrationOpensAt: Date | null;
      registrationClosesAt: Date | null;
      registrationPaymentInfo: string | null;
      maxTeamsPerRegistrant: number;
      registrationClubDirectoryOnly: boolean;
      sport: { participantType: ParticipantType };
    },
    firstMatchStart: Date | null,
  ) {
    return {
      // For the share message (« Les inscriptions sont ouvertes pour … »).
      name: tournament.name,
      // The public sign-up page (/:slug/register) only answers once published.
      slug: tournament.slug,
      published: tournament.status === TournamentStatus.PUBLISHED,
      open: tournament.registrationsOpen,
      openNow: this.isOpen(tournament, firstMatchStart),
      // Closed for good: the first match has kicked off.
      started: this.hasStarted(firstMatchStart),
      opensAt: tournament.registrationOpensAt,
      closesAt: tournament.registrationClosesAt,
      paymentInfo: tournament.registrationPaymentInfo,
      maxTeamsPerRegistrant: tournament.maxTeamsPerRegistrant,
      participantType: tournament.sport.participantType,
      clubDirectoryOnly: tournament.registrationClubDirectoryOnly,
    };
  }

  private async getForOrganizer(
    organizationId: string,
    tournamentId: string,
    registrationId: string,
  ) {
    await this.tournamentsService.assertTournamentIsEditable(
      organizationId,
      tournamentId,
    );
    const registration = await this.prisma.registration.findUnique({
      where: { id: registrationId },
    });
    if (!registration || registration.tournamentId !== tournamentId) {
      throw new NotFoundException('Inscription introuvable.');
    }
    return registration;
  }

  /** A confirmed request taken back (refused / waiting list): its team leaves the tournament. */
  private async releaseTeam(registration: {
    id: string;
    teamId: string | null;
  }) {
    if (!registration.teamId) {
      return;
    }
    const team = await this.prisma.team.findUniqueOrThrow({
      where: { id: registration.teamId },
      select: { tournamentId: true, categoryId: true, groupId: true },
    });
    const matches = await this.prisma.match.count({
      where: {
        OR: [
          { homeTeamId: registration.teamId },
          { awayTeamId: registration.teamId },
        ],
      },
    });
    if (matches > 0 || team.groupId) {
      // A place in the structure (pool, matches): it goes back to an
      // anonymous « Équipe N » slot, free for another team to take.
      await this.prisma.$transaction(async (tx) => {
        const names = await tx.team.findMany({
          where: {
            tournamentId: team.tournamentId,
            categoryId: team.categoryId,
          },
          select: { name: true },
        });
        const used = new Set(names.map((t) => placeholderTeamNumber(t.name)));
        let number = 1;
        while (used.has(number)) {
          number += 1;
        }
        await tx.registration.update({
          where: { id: registration.id },
          data: { teamId: null },
        });
        await tx.player.deleteMany({ where: { teamId: registration.teamId! } });
        await tx.team.update({
          where: { id: registration.teamId! },
          data: {
            name: `${PLACEHOLDER_TEAM_NAME_PREFIX}${number}`,
            externalClubId: null,
            logoUrl: null,
            managerEmail: null,
            managerPhone: null,
          },
        });
      });
      return;
    }
    await this.prisma.$transaction([
      this.prisma.registration.update({
        where: { id: registration.id },
        data: { teamId: null },
      }),
      this.prisma.team.delete({ where: { id: registration.teamId } }),
    ]);
  }

  /** Creates the real Team + Player rows from the submitted roster. */
  private async materialize(
    registrationId: string,
    status: RegistrationStatus,
    stripePaymentIntentId: string | null = null,
  ): Promise<void> {
    const { teamId, registration } = await this.prisma.$transaction(
      async (tx) => {
        // Contact correction also writes the registration row. Read the current
        // contact while holding its lock so the linked team gets the same value.
        await tx.$queryRaw`SELECT id FROM "Registration" WHERE id = ${registrationId} FOR UPDATE`;
        const registration = await tx.registration.findUniqueOrThrow({
          where: { id: registrationId },
          include: {
            players: true,
            tournament: { include: { organization: true } },
          },
        });
        const details = {
          name: registration.teamName,
          externalClubId: registration.externalClubId,
          managerEmail: registration.managerEmail,
          managerPhone: registration.managerPhone,
          players: {
            create: registration.players.map((player) => ({
              firstName: player.firstName,
              lastName: player.lastName,
              jerseyNumber: player.jerseyNumber,
            })),
          },
        };
        // A quick plateau's « Équipe N » slot is taken over: the team keeps its
        // pool and its matches. Otherwise, a new team.
        const slot = await this.freePlaceholderTeam(
          tx,
          registration.tournamentId,
          registration.categoryId,
        );
        const team = slot
          ? await tx.team.update({ where: { id: slot.id }, data: details })
          : await tx.team.create({
              data: {
                tournamentId: registration.tournamentId,
                categoryId: registration.categoryId,
                ...details,
              },
            });
        await tx.registration.update({
          where: { id: registration.id },
          data: {
            status,
            teamId: team.id,
            decidedAt: new Date(),
            ...(status === RegistrationStatus.PAID && {
              paidAt: new Date(),
              paymentStatus: RegistrationPaymentStatus.PAID,
              stripePaymentIntentId,
            }),
          },
        });
        return { teamId: team.id, registration };
      },
    );
    // The club picked on the form brings its crest, as when the organizer
    // adds the team from the club search (best effort, never blocks).
    if (registration.externalClubId) {
      await this.teamsService.applyClubCrest(teamId);
    }

    if (status === RegistrationStatus.PAID) {
      // Super-admin notification (never throws, see SuperAdminNotificationService).
      this.superAdminNotifications
        ?.paymentReceived({
          kind: 'registration',
          amountCents: registration.amountCents,
          currency: registration.currency,
          organizationName: registration.tournament.organization.name,
          detail: `${registration.teamName} (${registration.tournament.name})`,
        })
        .catch((error: Error) =>
          this.logger.warn(
            `Failed to notify super-admins of registration ${registration.id}: ${error.message}`,
          ),
        );
    }
  }

  private async decisionMail(
    registrationId: string,
    title: string,
    extraRows: { label: string; value: string }[] = [],
  ): Promise<void> {
    const registration = await this.prisma.registration.findUniqueOrThrow({
      where: { id: registrationId },
      include: { tournament: true, category: true },
    });
    void this.mail(registration.managerEmail, {
      subject: `${registration.tournament.name} : votre inscription`,
      title,
      rows: [
        { label: 'Tournoi', value: registration.tournament.name },
        { label: 'Catégorie', value: registration.category.name },
        { label: 'Inscrit', value: registration.teamName },
        ...extraRows,
        ...(registration.tournament.registrationPaymentInfo &&
        registration.paymentStatus === RegistrationPaymentStatus.UNPAID
          ? [
              {
                label: 'Paiement',
                value: registration.tournament.registrationPaymentInfo,
              },
            ]
          : []),
      ],
      link: {
        url: `${this.webUrl()}/${registration.tournament.slug}`,
        label: 'Voir le tournoi',
      },
    });
  }

  /** Emails never block nor fail a registration. */
  private async mail(
    to: string,
    message: Parameters<MailService['sendInfoEmail']>[1],
  ): Promise<void> {
    try {
      await this.mailService?.sendInfoEmail(to, message);
    } catch (error) {
      this.logger.warn(
        `Registration email to ${to} failed: ${(error as Error).message}`,
      );
    }
  }

  private async notifyOrganizers(
    organizationId: string,
    message: Parameters<MailService['sendInfoEmail']>[1],
  ): Promise<void> {
    const members = await this.prisma.organizationMember.findMany({
      where: { organizationId, role: 'ORG_ADMIN' },
      include: { user: { select: { email: true } } },
    });
    for (const member of members) {
      await this.mail(member.user.email, message);
    }
  }

  private webUrl(): string {
    return this.configService.get<string>(
      'ADMIN_WEB_URL',
      'http://localhost:4200',
    );
  }

  private async assertTeamNameAvailable(
    tournamentId: string,
    name: string,
    includeRequests = true,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    const existing = await db.team.findFirst({
      where: { tournamentId, name },
    });
    // A request still being processed holds its name too (its team only
    // exists once confirmed).
    const requested =
      includeRequests &&
      (await db.registration.findFirst({
        where: {
          tournamentId,
          teamName: name,
          status: {
            in: [
              RegistrationStatus.PENDING,
              RegistrationStatus.WAITLIST,
              RegistrationStatus.PENDING_PAYMENT,
            ],
          },
        },
      }));
    if (existing || requested) {
      throw new ConflictException(
        'Une équipe porte déjà ce nom pour ce tournoi.',
      );
    }
  }
}
