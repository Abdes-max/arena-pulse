import { Pipe, PipeTransform, inject } from '@angular/core';
import { LanguageService } from 'design-tokens';
import { gameFormatLabel } from 'shared-models';

/** « 8 vs 8 » → « Foot à 8 » in French for football (see gameFormatLabel). */
@Pipe({ name: 'gameFormat', pure: false })
export class GameFormatPipe implements PipeTransform {
  private readonly language = inject(LanguageService).language;

  transform(format: string | null | undefined, sportName: string | null | undefined): string {
    return gameFormatLabel(format, sportName, this.language());
  }
}
