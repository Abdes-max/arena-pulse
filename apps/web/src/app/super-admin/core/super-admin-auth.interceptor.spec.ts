import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { superAdminAuthInterceptor } from './super-admin-auth.interceptor';
import { SuperAdminAuthService } from './super-admin-auth.service';

function setup(token: string | null) {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(withInterceptors([superAdminAuthInterceptor])),
      provideHttpClientTesting(),
      { provide: SuperAdminAuthService, useValue: { getAccessToken: () => token } },
    ],
  });
  return { http: TestBed.inject(HttpClient), backend: TestBed.inject(HttpTestingController) };
}

describe('superAdminAuthInterceptor', () => {
  it('sends the super-admin token in its own header on the public site, for previews', async () => {
    const { http, backend } = setup('sa-token');
    const done = firstValueFrom(http.get('/api/v1/public/tournaments/coupe-1234'));
    const req = backend.expectOne('/api/v1/public/tournaments/coupe-1234');
    expect(req.request.headers.get('X-Super-Admin-Authorization')).toBe('Bearer sa-token');
    expect(req.request.headers.has('Authorization')).toBe(false);
    req.flush({});
    await done;
  });

  it('adds nothing on the public site without a super-admin session', async () => {
    const { http, backend } = setup(null);
    const done = firstValueFrom(http.get('/api/v1/public/tournaments/coupe-1234'));
    const req = backend.expectOne('/api/v1/public/tournaments/coupe-1234');
    expect(req.request.headers.has('X-Super-Admin-Authorization')).toBe(false);
    req.flush({});
    await done;
  });

  it('keeps Authorization for super-admin routes only', async () => {
    const { http, backend } = setup('sa-token');
    const superAdmin = firstValueFrom(http.get('/api/v1/super-admin/stats'));
    const organizer = firstValueFrom(http.get('/api/v1/organizations/o1/tournaments'));
    const saReq = backend.expectOne('/api/v1/super-admin/stats');
    const orgReq = backend.expectOne('/api/v1/organizations/o1/tournaments');
    expect(saReq.request.headers.get('Authorization')).toBe('Bearer sa-token');
    expect(orgReq.request.headers.has('Authorization')).toBe(false);
    expect(orgReq.request.headers.has('X-Super-Admin-Authorization')).toBe(false);
    saReq.flush({});
    orgReq.flush({});
    await Promise.all([superAdmin, organizer]);
  });
});
