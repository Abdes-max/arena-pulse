import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Min,
  MaxLength,
  MinLength,
} from 'class-validator';

export class UpdateKnockoutBracketDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsInt()
  @Min(2)
  size?: number;

  @IsOptional()
  @IsBoolean()
  hasRankingMatch?: boolean;

  // Every place decided through placement sub-brackets (implies the
  // 3rd-place match) -- see placement-bracket.util.ts.
  @IsOptional()
  @IsBoolean()
  fullPlacement?: boolean;
}
