import {
  CompetitionGroup,
  CompetitionPhaseType,
  KnockoutBracket,
  PublicTheme,
  TournamentStatus,
} from 'shared-models';

export * from 'shared-models';

export type OrganizationRole = 'ORG_ADMIN' | 'ORG_MEMBER';

// Admin web navigation density -- see the API's User.adminUiMode.
export type AdminUiMode = 'SIMPLE' | 'FULL';

export interface User {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  adminUiMode: AdminUiMode;
}

export interface OrganizationSummary {
  id: string;
  name: string;
  role: OrganizationRole;
}

export interface MeResponse extends User {
  organizations: OrganizationSummary[];
}

export interface OrganizationMember {
  id: string;
  userId: string;
  email: string;
  firstName: string;
  lastName: string;
  role: OrganizationRole;
  joinedAt: string;
}

/** A tournament a collaborator works on, with the rights they hold there. */
export interface TournamentGrant {
  tournamentId: string;
  permissionKeys: string[];
}

export interface PendingInvitation {
  id: string;
  email: string;
  role: OrganizationRole;
  status: string;
  expiresAt: string;
  // Applied when the collaborator accepts (empty for an administrator).
  tournamentGrants?: TournamentGrant[];
}

export interface InvitationLookup {
  organizationName: string;
  email: string;
  role: OrganizationRole;
  requiresNewAccount: boolean;
}

// Alternative to paying per tournament publication (feat/044) -- one active
// subscription per organization covers every publication for a year. See
// docs/architecture/adr/0006-paid-tournament-publication.md.
export interface OrganizationSubscriptionNone {
  status: 'NONE';
  launchDiscount?: LaunchDiscount | null;
}

export interface OrganizationSubscriptionPending {
  status: 'PENDING_PAYMENT';
  amountCents: number;
  currency: string;
  launchDiscount?: LaunchDiscount | null;
}

/**
 * Launch offer on the annual subscription, applied automatically at payment
 * while it lasts (the API's OrganizationsService.launchSubscriptionDiscount).
 */
export interface LaunchDiscount {
  percent: number;
  /** Places left; null = no cap. */
  remaining: number | null;
  /** Annual price without, then with the discount (first year). */
  priceCents: number;
  discountedPriceCents: number;
  currency: string;
}

export interface OrganizationSubscriptionActive {
  status: 'ACTIVE';
  startsAt: string;
  expiresAt: string;
}

export type OrganizationSubscriptionStatus =
  OrganizationSubscriptionNone | OrganizationSubscriptionPending | OrganizationSubscriptionActive;

// Same shape as PublishPendingPayment (tournaments.service.ts) -- returned
// when subscribing requires a Stripe payment first.
export interface SubscribePendingPayment {
  status: 'PENDING_PAYMENT';
  checkoutUrl: string;
}

export type SubscribeResult = OrganizationSubscriptionActive | SubscribePendingPayment;

// Full payment history for the organization's subscription, most recent
// first -- distinct from OrganizationSubscriptionStatus above, which only
// reports the single current row.
export interface SubscriptionHistoryEntry {
  id: string;
  status: 'PENDING_PAYMENT' | 'ACTIVE';
  amountCents: number;
  currency: string;
  startsAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  paidAt: string | null;
}

// One TournamentPublicationOrder row -- usually a single PAID entry, but an
// abandoned checkout can leave a PENDING_PAYMENT one alongside it.
export interface PublicationOrder {
  id: string;
  status: 'PENDING_PAYMENT' | 'PAID';
  categoriesCount: number;
  teamsCount: number;
  amountCents: number;
  // Fixed at order-creation time, never changed afterward by a coupon --
  // see the API's own schema comment. Lets the UI tell "a genuinely free
  // order" (tierCents 0) apart from "a paid tier discounted to 0 by a
  // coupon" (tierCents > 0, amountCents 0), which amountCents alone can't.
  tierCents: number;
  // Stripe coupon detail, display-only -- at most one of the two is ever
  // set. Both null when no coupon was applied.
  discountPercent: number | null;
  discountAmountCents: number | null;
  currency: string;
  createdAt: string;
  paidAt: string | null;
  // Stripe's own hosted receipt -- null for a $0 free-tier order (never
  // goes through Stripe Checkout) or a still-PENDING_PAYMENT one.
  stripeReceiptUrl: string | null;
}

export interface Sport {
  id: string;
  name: string;
}

export interface Permission {
  id: string;
  key: string;
  label: string;
}

export interface Tournament {
  id: string;
  name: string;
  slug: string;
  status: TournamentStatus;
  sportId: string;
  sportName: string;
  // "SETS" sports (padel, tennis...) record each set; see ScoreFormat in shared-models.
  scoreFormat: 'GOALS' | 'SETS';
  defaultSetsToWin: number | null;
  startDate: string | null;
  // The caller's rights here: null = every right (organization admin),
  // otherwise the permission keys of a collaborator (MANAGE_SCORES...).
  myPermissions?: string[] | null;
  endDate: string | null;
  isOnline: boolean;
  theme: PublicTheme;
  logoUrl: string | null;
  // List endpoint only: the first venue's name, shown under the name in the admin list.
  venueName?: string | null;
  // List endpoint only: shown on the cards ("U11", "8 vs 8").
  categoryNames?: string[];
  // List endpoint only: pre-registrations waiting for an organizer decision.
  pendingRegistrations?: number;
  // List endpoint only: teams occupying places and the summed category capacity.
  registeredPlaces?: number;
  maxPlaces?: number | null;
  format?: string | null;
  level?: string | null;
  // List endpoint only: QR code / export PDF unlocked for this tournament.
  premiumUnlocked?: boolean;
  createdAt: string;
}

export interface TournamentDetail extends Tournament {
  organizationId: string;
  archivedAt: string | null;
  updatedAt: string;
  teamsCanReferee: boolean;
  divisionsAsSeparateCompetitions: boolean;
  isListed: boolean;
  // Club directory link ("fff:<n°>", "club:<sport>:<slug>"), see ClubSearchService.
  organizerClubId?: string | null;
  // Detail endpoint only: the linked club's name.
  organizerClubName?: string | null;
  format?: string | null;
  level?: string | null;
  registrationsOpen?: boolean;
  description: string | null;
  rules: string | null;
  practicalInfo: string | null;
  headerBackgroundUrl: string | null;
  posterUrl: string | null;
}

export interface Sponsor {
  id: string;
  name: string;
  logoUrl: string | null;
  linkUrl: string | null;
  position: number;
}

export interface Division {
  id: string;
  name: string;
  colorHex: string | null;
  position: number;
}

export interface Category {
  id: string;
  name: string;
  position: number;
  registrationFeeCents: number | null;
  registrationFeeCurrency: string | null;
  maxTeams?: number | null;
  divisions: Division[];
}

export interface TournamentAdministrator {
  id: string;
  userId: string;
  email: string;
  firstName: string;
  lastName: string;
  permissionKeys: string[];
}

export interface Team {
  id: string;
  name: string;
  categoryId: string;
  categoryName: string;
  divisionId: string | null;
  divisionName: string | null;
  groupId: string | null;
  groupName: string | null;
  managerName: string | null;
  managerEmail: string | null;
  managerPhone: string | null;
  logoUrl: string | null;
  // Club picked from the directory ("fff:553079" / "siren:..."), see ClubSearchService.
  externalClubId: string | null;
  position: number;
  /** Order inside its pool (null: alphabetical). */
  groupPosition?: number | null;
}

export interface TeamImportError {
  line: number;
  message: string;
}

export interface TeamImportResult {
  created: Team[];
  errors: TeamImportError[];
  // Non-fatal issues that didn't stop a row's team from being created --
  // today only an unreachable/unrecognized `logo` column value.
  warnings: TeamImportError[];
}

export interface Player {
  id: string;
  firstName: string;
  lastName: string;
  jerseyNumber: number | null;
  isCaptain: boolean;
}

export interface Referee {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
}

export interface TimeSlot {
  id: string;
  fieldId: string;
  startTime: string;
  endTime: string;
  label: string | null;
}

export interface CompetitionPhase {
  id: string;
  categoryId?: string;
  divisionId: string | null;
  name: string;
  type: CompetitionPhaseType;
  position: number;
  matchDurationMinutes: number;
  breakDurationMinutes: number;
  refereesPerMatch: number;
  // GROUP_STAGE only -- always false for KNOCKOUT (two-legged elimination ties are not supported).
  doubleRoundRobin: boolean;
  // True only for the fictitious pool phase a KNOCKOUT_ONLY structure preset
  // creates to seed its bracket from -- no match is ever generated in it, so
  // Structure/Calendrier hide it from their phase lists instead of showing
  // an empty, unusable pool.
  isSeedPhase: boolean;
  // Sets sports: sets a side must win in this phase; null = the sport's default.
  setsToWin: number | null;
  // A pool phase that feeds a knockout phase has its scores validated by the
  // organizer (which draws the bracket); scoresValidatedAt is set once done.
  feedsKnockout?: boolean;
  scoresValidatedAt?: string | null;
  groups: CompetitionGroup[];
  knockoutBracket: KnockoutBracket | null;
}

export interface StandingRule {
  groupId: string;
  winPoints: number;
  drawPoints: number;
  lossPoints: number;
  // Sets sports: points when the match went to the deciding set (null = the normal win/loss points).
  decidingSetWinPoints: number | null;
  decidingSetLossPoints: number | null;
  tieBreakOrder: string[];
  supplementaryStandingEnabled: boolean;
  penaltyShootoutEnabled: boolean;
}

export interface QualificationRule {
  id: string;
  groupId: string;
  fromPosition: number;
  toPosition: number;
  targetPhaseId: string;
  targetPhaseName: string;
}

// Compares the team at `position` across every pool of `phaseId` (e.g. every
// 3rd place) and qualifies the `bestCount` best of them -- distinct from
// QualificationRule, which only ranges over one pool's own positions.
export interface CrossGroupQualificationRule {
  id: string;
  phaseId: string;
  position: number;
  bestCount: number;
  targetPhaseId: string;
  targetPhaseName: string;
}

// Launch offer state for one organization -- see the API's
// OrganizationsService.redeemLaunchPromo. subscriptionDiscountPercent is
// null when no Stripe launch coupon is configured.
export interface LaunchPromoStatus {
  redeemed: boolean;
  /** The 3 free tournaments (welcome offer, automatic): total and used. */
  welcomeOffersTotal?: number;
  welcomeOffersUsed?: number;
  freeTournamentsTotal: number;
  freeTournamentsRemaining: number;
  subscriptionDiscountPercent: number | null;
}
