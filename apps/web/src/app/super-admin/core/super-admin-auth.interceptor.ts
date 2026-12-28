import { HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { isSuperAdminScopedRequest } from './super-admin-scoped-request';
import { SuperAdminAuthService } from './super-admin-auth.service';

function isPublicTournamentRequest(url: string): boolean {
  return url.includes('/public/tournaments/');
}

export const superAdminAuthInterceptor: HttpInterceptorFn = (req, next) => {
  if (isPublicTournamentRequest(req.url)) {
    // The public site: a signed-in super-admin may preview an unpublished
    // tournament. Its own header -- Authorization stays the organizer's,
    // whose session this browser may hold too (see the API's
    // PublicViewerInterceptor).
    const token = inject(SuperAdminAuthService).getAccessToken();
    return next(
      token ? req.clone({ setHeaders: { 'X-Super-Admin-Authorization': `Bearer ${token}` } }) : req,
    );
  }
  if (!isSuperAdminScopedRequest(req.url)) {
    return next(req);
  }
  const token = inject(SuperAdminAuthService).getAccessToken();
  if (!token) {
    return next(req);
  }
  return next(req.clone({ setHeaders: { Authorization: `Bearer ${token}` } }));
};
