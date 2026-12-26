import { AsyncLocalStorage } from 'node:async_hooks';
import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';

/**
 * Who is looking at the public site: the signed-in organizer, if any (a
 * member of the tournament's organization may preview it before it is
 * published -- see TournamentsService.getPublicBySlug). Carried through the
 * request with AsyncLocalStorage so every public endpoint gets it without
 * threading a parameter through each PublicService method.
 */
export const publicViewer = new AsyncLocalStorage<{ userId: string | null }>();

@Injectable()
export class PublicViewerInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context
      .switchToHttp()
      .getRequest<{ user?: { id?: string } | null }>();
    const store = { userId: request.user?.id ?? null };
    return new Observable((subscriber) =>
      publicViewer.run(store, () => next.handle().subscribe(subscriber)),
    );
  }
}
