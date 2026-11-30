import { HttpErrorResponse } from '@angular/common/http';
import { DestroyRef, Injectable } from '@angular/core';

const REQUEST_WINDOW_MS = 60_000;
// All standings endpoints share this budget, leaving room for other pages and clients.
const REQUESTS_PER_WINDOW = 48;
const MAX_CONCURRENT_REQUESTS = 4;

interface QueuedRequest {
  owner: DestroyRef;
  start(): Promise<void>;
  discard(): void;
}

@Injectable({ providedIn: 'root' })
export class StandingsRequestQueue {
  private readonly pending: QueuedRequest[] = [];
  private readonly starts: number[] = [];
  private inFlight = 0;
  private blockedUntil = 0;
  private wakeTimer?: ReturnType<typeof setTimeout>;

  load<T>(owner: DestroyRef, operation: () => Promise<T>): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
      let retried = false;
      const request: QueuedRequest = {
        owner,
        discard: () => resolve(undefined),
        start: async () => {
          try {
            resolve(await operation());
          } catch (error) {
            if (error instanceof HttpErrorResponse && error.status === 429) {
              this.blockedUntil = Math.max(
                this.blockedUntil,
                performance.now() + this.retryAfterMs(error.headers.get('Retry-After')),
              );
              if (!retried && !owner.destroyed) {
                retried = true;
                this.pending.push(request);
                return;
              }
            }
            reject(error);
          } finally {
            this.inFlight--;
            this.drain();
          }
        },
      };
      this.pending.push(request);
      this.drain();
    });
  }

  private drain(): void {
    clearTimeout(this.wakeTimer);
    while (this.pending.length && this.inFlight < MAX_CONCURRENT_REQUESTS) {
      const request = this.pending[0];
      if (request.owner.destroyed) {
        this.pending.shift();
        request.discard();
        continue;
      }

      const now = performance.now();
      while (this.starts.length && this.starts[0] + REQUEST_WINDOW_MS <= now) {
        this.starts.shift();
      }
      const budgetResetsAt =
        this.starts.length < REQUESTS_PER_WINDOW ? now : this.starts[0] + REQUEST_WINDOW_MS;
      const availableAt = Math.max(budgetResetsAt, this.blockedUntil);
      if (availableAt > now) {
        this.wakeTimer = setTimeout(() => this.drain(), Math.ceil(availableAt - now));
        return;
      }

      this.pending.shift();
      this.starts.push(now);
      this.inFlight++;
      void request.start();
    }
  }

  private retryAfterMs(header: string | null): number {
    if (!header?.trim()) {
      return REQUEST_WINDOW_MS;
    }
    const seconds = Number(header);
    const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
    return Number.isFinite(delay) ? Math.max(1_000, delay) : REQUEST_WINDOW_MS;
  }
}
