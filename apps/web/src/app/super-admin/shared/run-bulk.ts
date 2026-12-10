import { HttpErrorResponse } from '@angular/common/http';
import { SnackbarService } from '../../core/snackbar.service';

/**
 * Runs one action per selected row, one after the other (each request is
 * silent), then sums it up in a single snackbar. Returns the ids that
 * succeeded, for the page to update its rows.
 */
export async function runBulk(
  ids: string[],
  action: (id: string) => Promise<unknown>,
  snackbar: SnackbarService,
  doneLabel: string,
): Promise<string[]> {
  const done: string[] = [];
  let firstError: string | null = null;
  for (const id of ids) {
    try {
      await action(id);
      done.push(id);
    } catch (error) {
      firstError ??= apiMessage(error);
    }
  }
  const failed = ids.length - done.length;
  if (failed === 0) {
    snackbar.success(`${done.length} ${doneLabel}.`);
  } else {
    snackbar.error(
      `${done.length} ${doneLabel}, ${failed} en échec${firstError ? ` : ${firstError}` : '.'}`,
    );
  }
  return done;
}

function apiMessage(error: unknown): string | null {
  if (error instanceof HttpErrorResponse) {
    const message = (error.error as { message?: unknown } | null)?.message;
    if (typeof message === 'string') {
      return message;
    }
  }
  return null;
}
