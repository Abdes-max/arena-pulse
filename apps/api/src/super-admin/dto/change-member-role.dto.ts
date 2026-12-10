import { IsEnum } from 'class-validator';
import { OrganizationRole } from '../../../generated/prisma/client';

export class ChangeMemberRoleDto {
  @IsEnum(OrganizationRole)
  role!: OrganizationRole;
}
