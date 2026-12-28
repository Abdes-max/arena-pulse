import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { OrganizationsService } from './organizations.service';

/**
 * Whether the launch discount on the annual subscription is still on
 * (OrganizationsService.launchSubscriptionDiscount): read by the daily
 * store follow-up, which withdraws the stores' own launch offers once it
 * is over. Public: no organization data, just the offer.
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
    return {
      // ACTIVE, OVER (for good) or UNKNOWN (Stripe unreachable, not
      // configured): the follow-up withdraws the stores' offers on OVER only.
      state,
      available: state === 'ACTIVE',
      percent: discount?.percent ?? null,
      remaining: discount?.remaining ?? null,
    };
  }
}
