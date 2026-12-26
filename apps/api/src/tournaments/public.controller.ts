import {
  BadRequestException,
  Controller,
  Get,
  MessageEvent,
  Param,
  Query,
  Sse,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Observable } from 'rxjs';
import { Public } from '../auth/decorators/public.decorator';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { PublicViewerInterceptor } from './public-viewer.context';
import { PublicService } from './public.service';

function parseDivisionFilter(divisionId: unknown): string | null | undefined {
  if (divisionId === undefined) return undefined;
  if (typeof divisionId !== 'string' || divisionId.trim() === '') {
    throw new BadRequestException('Division invalide.');
  }
  return divisionId === 'none' ? null : divisionId;
}

/**
 * Read-only, unauthenticated endpoints for the public tournament site —
 * everything is looked up by slug (never id/organizationId, which visitors
 * don't know), and only a PUBLISHED tournament is ever reachable here --
 * except for a signed-in member of its organization, who may preview it
 * before publishing (the optional token is read for that alone).
 */
@ApiTags('public')
@Public()
@UseGuards(OptionalJwtAuthGuard)
@UseInterceptors(PublicViewerInterceptor)
@Controller('public/tournaments')
export class PublicController {
  constructor(private readonly publicService: PublicService) {}

  @Get()
  listTournaments(@Query('limit') limit?: string) {
    return this.publicService.listTournaments(
      limit ? Number(limit) : undefined,
    );
  }

  // Registered before the ':slug' wildcard route below -- otherwise a
  // request for /public/tournaments/search would match :slug with
  // slug === 'search' instead of reaching this handler.
  @Get('search')
  searchTournaments(
    @Query('q') q?: string,
    @Query('sportId') sportId?: string,
    @Query('location') location?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('time') time?: string,
    @Query('registration') registration?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.publicService.searchTournaments({
      q,
      sportId,
      location,
      dateFrom,
      // Anything else than the known values means no time filter.
      time:
        time === 'upcoming' || time === 'ongoing' || time === 'past'
          ? time
          : undefined,
      registration: registration === 'open' ? 'open' : undefined,
      page: page ? Number(page) : undefined,
      pageSize: pageSize ? Number(pageSize) : undefined,
    });
  }

  @Get(':slug')
  getTournament(@Param('slug') slug: string) {
    return this.publicService.getTournament(slug);
  }

  @Get(':slug/categories')
  listCategories(@Param('slug') slug: string) {
    return this.publicService.listCategories(slug);
  }

  @Get(':slug/categories/:categoryId/phases')
  listPhases(
    @Param('slug') slug: string,
    @Param('categoryId') categoryId: string,
    @Query('divisionId') divisionId?: string,
  ) {
    return this.publicService.listPhases(
      slug,
      categoryId,
      parseDivisionFilter(divisionId),
    );
  }

  @Get(':slug/teams')
  listTeams(
    @Param('slug') slug: string,
    @Query('categoryId') categoryId?: string,
    @Query('divisionId') divisionId?: string,
  ) {
    return this.publicService.listTeams(
      slug,
      categoryId,
      parseDivisionFilter(divisionId),
    );
  }

  @Get(':slug/teams/:teamId')
  getTeam(@Param('slug') slug: string, @Param('teamId') teamId: string) {
    return this.publicService.getTeam(slug, teamId);
  }

  @Get(':slug/groups/:groupId/standings')
  getStandings(@Param('slug') slug: string, @Param('groupId') groupId: string) {
    return this.publicService.getStandings(slug, groupId);
  }

  @Get(':slug/groups/:groupId/qualifications')
  getQualifications(
    @Param('slug') slug: string,
    @Param('groupId') groupId: string,
  ) {
    return this.publicService.getQualifications(slug, groupId);
  }

  @Get(':slug/phases/:phaseId/matches')
  listPhaseMatches(
    @Param('slug') slug: string,
    @Param('phaseId') phaseId: string,
  ) {
    return this.publicService.listPhaseMatches(slug, phaseId);
  }

  @Get(':slug/knockout-brackets/:bracketId/matches')
  listBracketMatches(
    @Param('slug') slug: string,
    @Param('bracketId') bracketId: string,
  ) {
    return this.publicService.listBracketMatches(slug, bracketId);
  }

  @Get(':slug/wrapped')
  getWrapped(@Param('slug') slug: string) {
    return this.publicService.getWrapped(slug);
  }

  @Get(':slug/matches/upcoming')
  getUpcomingMatches(
    @Param('slug') slug: string,
    @Query('limit') limit?: string,
  ) {
    return this.publicService.getUpcomingMatches(
      slug,
      limit ? Number(limit) : undefined,
    );
  }

  @Sse(':slug/events')
  streamEvents(@Param('slug') slug: string): Observable<MessageEvent> {
    return this.publicService.streamMatchEvents(slug);
  }
}
