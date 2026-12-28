import { AsyncLocalStorage } from 'node:async_hooks';
import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Observable } from 'rxjs';
import { SuperAdminAccessTokenPayload } from '../super-admin-auth/token-payload';

/**
 * Who is looking at the public site: the signed-in organizer, if any (a
 * member of the tournament's organization may preview it before it is
 * published -- see TournamentsService.getPublicBySlug), and whether a
 * signed-in super-admin is (they may preview any tournament, e.g. a
 * client's draft). Carried through the request with AsyncLocalStorage so
 * every public endpoint gets it without threading a parameter through each
 * PublicService method.
 */
export const publicViewer = new AsyncLocalStorage<{
  userId: string | null;
  superAdmin: boolean;
}>();

/**
 * The super-admin token travels in its own header: the same browser usually
 * holds an organizer session too, which keeps the Authorization header (see
 * apps/web's superAdminPreviewInterceptor).
 */
export const SUPER_ADMIN_PREVIEW_HEADER = 'x-super-admin-authorization';

@Injectable()
export class PublicViewerInterceptor implements NestInterceptor {
  private readonly jwt: JwtService;

  constructor(configService: ConfigService) {
    this.jwt = new JwtService({
      secret: configService.getOrThrow<string>('JWT_SECRET'),
    });
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<{
      user?: { id?: string } | null;
      headers: Record<string, string | string[] | undefined>;
    }>();
    const store = {
      userId: request.user?.id ?? null,
      superAdmin: this.isSuperAdmin(
        request.headers[SUPER_ADMIN_PREVIEW_HEADER],
      ),
    };
    return new Observable((subscriber) =>
      publicViewer.run(store, () => next.handle().subscribe(subscriber)),
    );
  }

  /** A valid, unexpired super-admin token (`type` claim, same check as SuperAdminJwtStrategy); anything else is ignored. */
  private isSuperAdmin(header: string | string[] | undefined): boolean {
    const value = Array.isArray(header) ? header[0] : header;
    const token = value?.replace(/^Bearer\s+/i, '').trim();
    if (!token) {
      return false;
    }
    try {
      const payload = this.jwt.verify<SuperAdminAccessTokenPayload>(token);
      return payload.type === 'super-admin';
    } catch {
      return false;
    }
  }
}
