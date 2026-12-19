import { ChangeDetectionStrategy, Component, input, model } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { Permission, Tournament, TournamentGrant } from '../../core/models';

/** "Scores uniquement": what a referee or a volunteer at the score table needs. */
const SCORES_ONLY = ['MANAGE_SCORES'];

/**
 * Which tournaments a collaborator works on, and what they may do in each:
 * one line per tournament, ticked to give access, with two presets and the
 * detailed rights. Used when inviting and when editing a collaborator.
 */
@Component({
  selector: 'app-tournament-access-editor',
  imports: [TranslocoPipe],
  template: `
    @if (tournaments().length === 0) {
      <p class="access-editor__empty">
        {{ 'admin.collaborators.access.noTournaments' | transloco }}
      </p>
    }
    <ul class="access-editor">
      @for (tournament of tournaments(); track tournament.id) {
        @let keys = keysFor(tournament.id);
        <li class="access-editor__tournament" [class.access-editor__tournament--on]="keys">
          <label class="access-editor__tournament-name">
            <input
              type="checkbox"
              [checked]="!!keys"
              (change)="toggleTournament(tournament.id, $event)"
            />
            {{ tournament.name }}
            @if (tournament.status === 'ARCHIVED') {
              <span class="access-editor__archived">{{
                'admin.collaborators.access.archived' | transloco
              }}</span>
            }
          </label>
          @if (keys) {
            <div class="access-editor__presets" role="group">
              <button
                type="button"
                class="access-editor__preset"
                [class.access-editor__preset--on]="isFull(keys)"
                (click)="setKeys(tournament.id, allKeys())"
              >
                {{ 'admin.collaborators.access.presetFull' | transloco }}
              </button>
              <button
                type="button"
                class="access-editor__preset"
                [class.access-editor__preset--on]="isScoresOnly(keys)"
                (click)="setKeys(tournament.id, scoresOnly)"
              >
                {{ 'admin.collaborators.access.presetScores' | transloco }}
              </button>
            </div>
            <div class="access-editor__permissions">
              @for (permission of permissions(); track permission.key) {
                <label class="access-editor__permission">
                  <input
                    type="checkbox"
                    [checked]="keys.includes(permission.key)"
                    (change)="togglePermission(tournament.id, permission.key, $event)"
                  />
                  {{ 'admin.collaborators.permission.' + permission.key | transloco }}
                </label>
              }
            </div>
          }
        </li>
      }
    </ul>
  `,
  styleUrl: './tournament-access-editor.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TournamentAccessEditor {
  readonly tournaments = input.required<Tournament[]>();
  readonly permissions = input.required<Permission[]>();
  /** Only tournaments with at least one right; unticking the last one removes the tournament. */
  readonly grants = model<TournamentGrant[]>([]);

  protected readonly scoresOnly = SCORES_ONLY;

  protected allKeys(): string[] {
    return this.permissions().map((permission) => permission.key);
  }

  protected keysFor(tournamentId: string): string[] | null {
    return (
      this.grants().find((grant) => grant.tournamentId === tournamentId)?.permissionKeys ?? null
    );
  }

  protected isFull(keys: string[]): boolean {
    return this.allKeys().every((key) => keys.includes(key));
  }

  protected isScoresOnly(keys: string[]): boolean {
    return keys.length === 1 && keys[0] === SCORES_ONLY[0];
  }

  protected toggleTournament(tournamentId: string, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    // A tournament ticked starts with every right: the usual case is a
    // co-organizer; "Scores uniquement" is one click away.
    this.setKeys(tournamentId, checked ? this.allKeys() : []);
  }

  protected togglePermission(tournamentId: string, key: string, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    const keys = this.keysFor(tournamentId) ?? [];
    this.setKeys(tournamentId, checked ? [...keys, key] : keys.filter((k) => k !== key));
  }

  protected setKeys(tournamentId: string, keys: string[]): void {
    const others = this.grants().filter((grant) => grant.tournamentId !== tournamentId);
    this.grants.set(
      keys.length > 0 ? [...others, { tournamentId, permissionKeys: [...keys] }] : others,
    );
  }
}
