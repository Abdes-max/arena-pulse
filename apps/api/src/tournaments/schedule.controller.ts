import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Body,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { OrganizationRole } from '../../generated/prisma/client';
import { RequireOrgRole } from '../organizations/decorators/require-org-role.decorator';
import { OrganizationRoleGuard } from '../organizations/guards/organization-role.guard';
import { RequireTournamentPermission } from './decorators/require-tournament-permission.decorator';
import { GenerateFullScheduleDto } from './dto/generate-full-schedule.dto';
import { GenerateScheduleDto } from './dto/generate-schedule.dto';
import { ResetFullScheduleDto } from './dto/reset-full-schedule.dto';
import { ShiftFullScheduleDto } from './dto/shift-full-schedule.dto';
import { ShiftScheduleDto } from './dto/shift-schedule.dto';
import { TournamentPermissionGuard } from './guards/tournament-permission.guard';
import { ScheduleGenerationService } from './schedule-generation.service';

@ApiTags('tournaments')
@UseGuards(OrganizationRoleGuard, TournamentPermissionGuard)
@Controller('organizations/:organizationId/tournaments/:tournamentId')
export class ScheduleController {
  constructor(
    private readonly scheduleGenerationService: ScheduleGenerationService,
  ) {}

  /** Every category and division at once, pools then knockouts (see generateAll). */
  @RequireOrgRole(OrganizationRole.ORG_MEMBER)
  @RequireTournamentPermission('MANAGE_SCHEDULE')
  @Post('schedule/generate-all')
  generateAll(
    @Param('organizationId') organizationId: string,
    @Param('tournamentId') tournamentId: string,
    @Body() dto: GenerateFullScheduleDto,
  ) {
    return this.scheduleGenerationService.generateAll(
      organizationId,
      tournamentId,
      dto,
    );
  }

  /** Empties the calendar: the whole tournament, or the given competitions. */
  @RequireOrgRole(OrganizationRole.ORG_MEMBER)
  @RequireTournamentPermission('MANAGE_SCHEDULE')
  @HttpCode(HttpStatus.OK)
  @Post('schedule/reset')
  resetAll(
    @Param('organizationId') organizationId: string,
    @Param('tournamentId') tournamentId: string,
    @Body() dto: ResetFullScheduleDto,
  ) {
    return this.scheduleGenerationService.resetAll(
      organizationId,
      tournamentId,
      dto,
    );
  }

  /**
   * Delay for the whole tournament: every not-yet-played match moves -- or
   * only the knockouts (the break after the pools), optionally of some
   * competitions.
   */
  @RequireOrgRole(OrganizationRole.ORG_MEMBER)
  @RequireTournamentPermission('MANAGE_SCHEDULE')
  @Post('schedule/shift')
  shiftAll(
    @Param('organizationId') organizationId: string,
    @Param('tournamentId') tournamentId: string,
    @Body() dto: ShiftFullScheduleDto,
  ) {
    return this.scheduleGenerationService.shiftAll(
      organizationId,
      tournamentId,
      dto,
    );
  }

  @RequireOrgRole(OrganizationRole.ORG_MEMBER)
  @RequireTournamentPermission('MANAGE_SCHEDULE')
  @Post('phases/:phaseId/generate-schedule')
  generate(
    @Param('organizationId') organizationId: string,
    @Param('tournamentId') tournamentId: string,
    @Param('phaseId') phaseId: string,
    @Body() dto: GenerateScheduleDto,
  ) {
    return this.scheduleGenerationService.generate(
      organizationId,
      tournamentId,
      phaseId,
      dto,
    );
  }

  @RequireOrgRole(OrganizationRole.ORG_MEMBER)
  @RequireTournamentPermission('MANAGE_SCHEDULE')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Delete('phases/:phaseId/schedule')
  reset(
    @Param('organizationId') organizationId: string,
    @Param('tournamentId') tournamentId: string,
    @Param('phaseId') phaseId: string,
  ) {
    return this.scheduleGenerationService.reset(
      organizationId,
      tournamentId,
      phaseId,
    );
  }

  @RequireOrgRole(OrganizationRole.ORG_MEMBER)
  @RequireTournamentPermission('MANAGE_SCHEDULE')
  @Post('phases/:phaseId/schedule/shift')
  shift(
    @Param('organizationId') organizationId: string,
    @Param('tournamentId') tournamentId: string,
    @Param('phaseId') phaseId: string,
    @Body() dto: ShiftScheduleDto,
  ) {
    return this.scheduleGenerationService.shift(
      organizationId,
      tournamentId,
      phaseId,
      dto,
    );
  }

  @RequireOrgRole(OrganizationRole.ORG_MEMBER)
  @Get('phases/:phaseId/matches')
  list(
    @Param('organizationId') organizationId: string,
    @Param('tournamentId') tournamentId: string,
    @Param('phaseId') phaseId: string,
  ) {
    return this.scheduleGenerationService.list(
      organizationId,
      tournamentId,
      phaseId,
    );
  }
}
