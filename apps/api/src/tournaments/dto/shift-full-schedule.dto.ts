import { IsBoolean, IsOptional } from 'class-validator';
import { ShiftScheduleDto } from './shift-schedule.dto';

/**
 * « On a 5 minutes de retard » for the whole tournament, or -- to lengthen
 * or shorten the break between the pools and the knockouts -- only the
 * knockouts (every category's: they take turns on the same fields).
 */
export class ShiftFullScheduleDto extends ShiftScheduleDto {
  @IsOptional()
  @IsBoolean()
  knockoutsOnly?: boolean;
}
