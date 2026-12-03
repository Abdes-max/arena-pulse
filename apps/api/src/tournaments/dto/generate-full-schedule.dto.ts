import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  IsUUID,
  Max,
  Min,
} from 'class-validator';

/**
 * The whole tournament's calendar in one go: every category and division,
 * pools then knockout stages.
 */
export class GenerateFullScheduleDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID(undefined, { each: true })
  fieldIds!: string[];

  @IsISO8601()
  startDateTime!: string;

  /**
   * Which competitions take part, in their turn order: "categoryId|divisionId"
   * ("categoryId|" for a category without divisions). Default: all of them,
   * in category order. The others keep their calendar, avoided on the fields.
   */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  @Matches(/^[0-9a-f-]{36}\|([0-9a-f-]{36})?$/, { each: true })
  competitions?: string[];

  /** Categories (and divisions) take turns wave by wave; false: one after the other. Default true. */
  @IsOptional()
  @IsBoolean()
  alternate?: boolean;

  /** Break between the last pool match and the first knockout match. Default 15. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(720)
  breakBetweenPhasesMinutes?: number;

  /** Applied to (and saved on) every phase when set; else each phase keeps its own. */
  @IsOptional()
  @IsInt()
  @Min(1)
  matchDurationMinutes?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  breakDurationMinutes?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  refereesPerMatch?: number;

  /**
   * Confirms replacing the existing calendar. Without it, a tournament that
   * already has matches answers 409 SCHEDULE_EXISTS with the counts, so the
   * organizer is asked first.
   */
  @IsOptional()
  @IsBoolean()
  overwrite?: boolean;

  /** Spread each team over every field instead of the same one all day (default false). */
  @IsOptional()
  @IsBoolean()
  balanceFields?: boolean;
}
