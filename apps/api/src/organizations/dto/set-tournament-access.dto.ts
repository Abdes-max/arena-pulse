import { Type } from 'class-transformer';
import { IsArray, ValidateNested } from 'class-validator';
import { TournamentGrantDto } from './tournament-grant.dto';

/** Every tournament a collaborator keeps access to (the others are removed). */
export class SetTournamentAccessDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TournamentGrantDto)
  grants!: TournamentGrantDto[];
}
