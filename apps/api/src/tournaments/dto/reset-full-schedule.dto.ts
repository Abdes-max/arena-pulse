import {
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsString,
  Matches,
} from 'class-validator';

/** Empties the calendar: the whole tournament, or only these competitions. */
export class ResetFullScheduleDto {
  /**
   * "categoryId|divisionId" ("categoryId|" without division). Omitted: the
   * whole tournament. Pools and knockouts alike are emptied.
   */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  @Matches(/^[0-9a-f-]{36}\|([0-9a-f-]{36})?$/, { each: true })
  competitions?: string[];
}
