import { Injectable } from '@angular/core';
import { PreloadingStrategy, Route } from '@angular/router';
import { Observable, of } from 'rxjs';

/**
 * Preloads the routes marked `data: { preload: true }` (a tournament's public
 * tabs) once the current page is shown, so switching tab doesn't wait for its
 * code. Everything else (admin, super-admin) stays loaded on demand.
 */
@Injectable({ providedIn: 'root' })
export class PublicTabsPreloading implements PreloadingStrategy {
  preload(route: Route, load: () => Observable<unknown>): Observable<unknown> {
    return route.data?.['preload'] === true ? load() : of(null);
  }
}
