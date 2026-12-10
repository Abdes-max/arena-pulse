import { HttpErrorResponse } from '@angular/common/http';
import { vi } from 'vitest';
import { SnackbarService } from '../../core/snackbar.service';
import { runBulk } from './run-bulk';

describe('runBulk', () => {
  function snackbarMock() {
    return { success: vi.fn(), error: vi.fn() };
  }

  it('runs every action and sums up the successes', async () => {
    const snackbar = snackbarMock();
    const action = vi.fn().mockResolvedValue(undefined);

    const done = await runBulk(
      ['a', 'b'],
      action,
      snackbar as unknown as SnackbarService,
      'compte(s) supprimé(s)',
    );

    expect(done).toEqual(['a', 'b']);
    expect(action).toHaveBeenCalledTimes(2);
    expect(snackbar.success).toHaveBeenCalledWith('2 compte(s) supprimé(s).');
  });

  it('keeps going after a failure and reports the first API message', async () => {
    const snackbar = snackbarMock();
    const action = vi
      .fn()
      .mockRejectedValueOnce(
        new HttpErrorResponse({ status: 409, error: { message: 'Dernier admin.' } }),
      )
      .mockResolvedValue(undefined);

    const done = await runBulk(
      ['a', 'b', 'c'],
      action,
      snackbar as unknown as SnackbarService,
      'compte(s) supprimé(s)',
    );

    expect(done).toEqual(['b', 'c']);
    expect(snackbar.error).toHaveBeenCalledWith(
      '2 compte(s) supprimé(s), 1 en échec : Dernier admin.',
    );
  });
});
