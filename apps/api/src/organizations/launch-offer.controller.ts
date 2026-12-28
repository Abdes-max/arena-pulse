import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { OrganizationsService } from './organizations.service';

/**
 * Whether the launch discount on the annual subscription is still on
 * (OrganizationsService.launchSubscriptionDiscount): read by the daily
 * store follow-up, which withdraws the stores' own launch offers once it
 * is over, and by the landing's pricing card. Public: no organization
 * data, just the offer.
 */
@ApiTags('public')
@Public()
@Controller('public/launch-offer')
export class LaunchOfferController {
  constructor(private readonly organizationsService: OrganizationsService) {}

  @Get()
  async get() {
    const { state, discount } =
      await this.organizationsService.launchOfferState();
    const details = discount
      ? this.organizationsService.toPublicLaunchDiscount(discount)
      : null;
    return {
      // ACTIVE, OVER (for good) or UNKNOWN (Stripe unreachable, not
      // configured): the follow-up withdraws the stores' offers on OVER only.
      state,
      available: state === 'ACTIVE',
      percent: details?.percent ?? null,
      remaining: details?.remaining ?? null,
      // The landing's pricing card: « 79,50 € la 1re année au lieu de 159 € ».
      priceCents: details?.priceCents ?? null,
      discountedPriceCents: details?.discountedPriceCents ?? null,
      currency: details?.currency ?? null,
    };
  }
}
