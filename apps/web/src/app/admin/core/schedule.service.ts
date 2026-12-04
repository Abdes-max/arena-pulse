import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import { Match } from './models';

export interface GenerateSchedulePayload {
  fieldIds: string[];
  startDateTime: string;
  matchDurationMinutes?: number;
  breakDurationMinutes?: number;
  refereesPerMatch?: number;
}

/** The whole tournament at once: every category and division, pools then knockouts. */
export interface GenerateFullSchedulePayload extends GenerateSchedulePayload {
  /** "categoryId|divisionId" keys, in turn order; omitted: every category. */
  competitions?: string[];
  /** Categories take turns wave by wave (default true). */
  alternate?: boolean;
  /** Each team moves around the fields instead of staying on the same one. */
  balanceFields?: boolean;
  breakBetweenPhasesMinutes?: number;
  /** Confirms replacing the existing calendar (scores included). */
  overwrite?: boolean;
}

export interface FullScheduleResult {
  matches: number;
  poolMatches: number;
  knockoutMatches: number;
  startTime: string | null;
  knockoutStartTime: string | null;
  endTime: string | null;
}

/** 409 body when a calendar already exists: what overwriting would replace. */
export interface ScheduleExistsError {
  code: 'SCHEDULE_EXISTS';
  matches: number;
  played: number;
}

@Injectable({ providedIn: 'root' })
export class ScheduleService {
  private readonly http = inject(HttpClient);

  private base(organizationId: string, tournamentId: string): string {
    return `${environment.apiUrl}/organizations/${organizationId}/tournaments/${tournamentId}`;
  }

  generateSchedule(
    organizationId: string,
    tournamentId: string,
    phaseId: string,
    payload: GenerateSchedulePayload,
  ): Promise<Match[]> {
    return firstValueFrom(
      this.http.post<Match[]>(
        `${this.base(organizationId, tournamentId)}/phases/${phaseId}/generate-schedule`,
        payload,
      ),
    );
  }

  generateFullSchedule(
    organizationId: string,
    tournamentId: string,
    payload: GenerateFullSchedulePayload,
  ): Promise<FullScheduleResult> {
    return firstValueFrom(
      this.http.post<FullScheduleResult>(
        `${this.base(organizationId, tournamentId)}/schedule/generate-all`,
        payload,
      ),
    );
  }

  /** Empties the calendar (pools and knockouts): every competition, or only `competitions`. */
  resetFullSchedule(
    organizationId: string,
    tournamentId: string,
    competitions?: string[],
  ): Promise<{ removed: number }> {
    return firstValueFrom(
      this.http.post<{ removed: number }>(
        `${this.base(organizationId, tournamentId)}/schedule/reset`,
        competitions ? { competitions } : {},
      ),
    );
  }

  /** « On a 5 minutes de retard » for the whole tournament (negative = earlier). */
  /** `knockoutsOnly`: only the knockouts move (the break after the pools). */
  shiftTournament(
    organizationId: string,
    tournamentId: string,
    minutes: number,
    options: { knockoutsOnly?: boolean } = {},
  ): Promise<{ moved: number }> {
    return firstValueFrom(
      this.http.post<{ moved: number }>(
        `${this.base(organizationId, tournamentId)}/schedule/shift`,
        options.knockoutsOnly ? { minutes, knockoutsOnly: true } : { minutes },
      ),
    );
  }

  resetSchedule(organizationId: string, tournamentId: string, phaseId: string): Promise<void> {
    return firstValueFrom(
      this.http.delete<void>(
        `${this.base(organizationId, tournamentId)}/phases/${phaseId}/schedule`,
      ),
    );
  }

  /** Moves every not-yet-played match of the phase by `minutes` (negative = earlier). */
  shiftSchedule(
    organizationId: string,
    tournamentId: string,
    phaseId: string,
    minutes: number,
  ): Promise<Match[]> {
    return firstValueFrom(
      this.http.post<Match[]>(
        `${this.base(organizationId, tournamentId)}/phases/${phaseId}/schedule/shift`,
        { minutes },
      ),
    );
  }

  listMatches(organizationId: string, tournamentId: string, phaseId: string): Promise<Match[]> {
    return firstValueFrom(
      this.http.get<Match[]>(
        `${this.base(organizationId, tournamentId)}/phases/${phaseId}/matches`,
      ),
    );
  }

  moveMatch(
    organizationId: string,
    tournamentId: string,
    matchId: string,
    timeSlotId: string | null,
  ): Promise<Match> {
    return firstValueFrom(
      this.http.patch<Match>(
        `${this.base(organizationId, tournamentId)}/matches/${matchId}/timeslot`,
        { timeSlotId },
      ),
    );
  }

  addOfficial(
    organizationId: string,
    tournamentId: string,
    matchId: string,
    payload: { refereeId?: string; refereeingTeamId?: string },
  ): Promise<Match> {
    return firstValueFrom(
      this.http.post<Match>(
        `${this.base(organizationId, tournamentId)}/matches/${matchId}/officials`,
        payload,
      ),
    );
  }

  removeOfficial(organizationId: string, tournamentId: string, officialId: string): Promise<void> {
    return firstValueFrom(
      this.http.delete<void>(
        `${this.base(organizationId, tournamentId)}/match-officials/${officialId}`,
      ),
    );
  }
}
