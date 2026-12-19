import { Type } from 'class-transformer';
import {
  IsArray,
  IsEmail,
  IsEnum,
  IsOptional,
  ValidateNested,
} from 'class-validator';
import { OrganizationRole } from '../../../generated/prisma/client';
import { TournamentGrantDto } from './tournament-grant.dto';

export class InviteMemberDto {
  @IsEmail()
  email!: string;

  @IsEnum(OrganizationRole)
  role!: OrganizationRole;

  /**
   * Collaborator (ORG_MEMBER) only: tournaments and permissions applied as
   * soon as the invitation is accepted. Ignored for ORG_ADMIN (full access).
   */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TournamentGrantDto)
  tournamentGrants?: TournamentGrantDto[];
}
