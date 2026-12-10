import { IsString, MaxLength, MinLength } from 'class-validator';

export class RenameOrganizationDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;
}
