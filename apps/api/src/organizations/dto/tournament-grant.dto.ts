import { IsArray, IsString, IsUUID } from 'class-validator';

/** One tournament a collaborator can work on, with the permission keys granted there. */
export class TournamentGrantDto {
  @IsUUID()
  tournamentId!: string;

  @IsArray()
  @IsString({ each: true })
  permissionKeys!: string[];
}
