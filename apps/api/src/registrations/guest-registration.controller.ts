import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../auth/decorators/public.decorator';
import { CreateRegistrationDto } from './dto/create-registration.dto';
import { GuestRegistrationService } from './guest-registration.service';

@ApiTags('public')
@Public()
@Controller('public')
export class GuestRegistrationController {
  constructor(private readonly guests: GuestRegistrationService) {}

  @Throttle({
    default: {
      limit: process.env.NODE_ENV === 'test' ? 100_000 : 5,
      ttl: 60_000,
    },
  })
  @Post('tournaments/:slug/categories/:categoryId/guest-registrations')
  request(
    @Param('slug') slug: string,
    @Param('categoryId') categoryId: string,
    @Body() dto: CreateRegistrationDto,
  ) {
    return this.guests.request(slug, categoryId, dto);
  }

  @HttpCode(HttpStatus.OK)
  @Throttle({
    default: {
      limit: process.env.NODE_ENV === 'test' ? 100_000 : 5,
      ttl: 60_000,
    },
  })
  @Post('guest-registrations/confirm/:token')
  confirm(@Param('token') token: string) {
    return this.guests.confirm(token);
  }
}
