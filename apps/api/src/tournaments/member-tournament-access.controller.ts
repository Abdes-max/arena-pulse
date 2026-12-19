import { Body, Controller, Get, Param, Put, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { OrganizationRole } from '../../generated/prisma/client';
import { RequireOrgRole } from '../organizations/decorators/require-org-role.decorator';
import { SetTournamentAccessDto } from '../organizations/dto/set-tournament-access.dto';
import { OrganizationRoleGuard } from '../organizations/guards/organization-role.guard';
import { TournamentAdministratorsService } from './tournament-administrators.service';

/**
 * A collaborator's access to every tournament of the organization, edited in
 * one go from the Collaborateurs page (instead of tournament by tournament).
 */
@ApiTags('organizations')
@UseGuards(OrganizationRoleGuard)
@RequireOrgRole(OrganizationRole.ORG_ADMIN)
@Controller('organizations/:organizationId/members/:userId/tournament-access')
export class MemberTournamentAccessController {
  constructor(
    private readonly tournamentAdministratorsService: TournamentAdministratorsService,
  ) {}

  @Get()
  list(
    @Param('organizationId') organizationId: string,
    @Param('userId') userId: string,
  ) {
    return this.tournamentAdministratorsService.listForMember(
      organizationId,
      userId,
    );
  }

  @Put()
  set(
    @Param('organizationId') organizationId: string,
    @Param('userId') userId: string,
    @Body() dto: SetTournamentAccessDto,
  ) {
    return this.tournamentAdministratorsService.setForMember(
      organizationId,
      userId,
      dto.grants,
    );
  }
}
