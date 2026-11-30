import { signal } from '@angular/core';

export interface MatchUpdatedEvent {
  matchId: string;
}

/** Wraps a tournament's SSE stream and exposes each debounced burst. */
export class TournamentEventStream {
  private readonly _lastEvent = signal<MatchUpdatedEvent | null>(null);
  readonly lastEvent = this._lastEvent.asReadonly();
  private readonly _lastMatchBatch = signal<readonly string[]>([]);
  readonly lastMatchBatch = this._lastMatchBatch.asReadonly();

  private eventSource: EventSource | null = null;
  private debounceHandle: ReturnType<typeof setTimeout> | null = null;
  private readonly pendingMatchIds = new Set<string>();

  constructor(private readonly debounceMs = 300) {}

  connect(url: string): void {
    this.close();
    this.eventSource = new EventSource(url);
    this.eventSource.onmessage = (message: MessageEvent<string>) => {
      const payload = JSON.parse(message.data) as MatchUpdatedEvent;
      this.pendingMatchIds.add(payload.matchId);
      if (this.debounceHandle) {
        clearTimeout(this.debounceHandle);
      }
      this.debounceHandle = setTimeout(() => {
        this.debounceHandle = null;
        this._lastMatchBatch.set([...this.pendingMatchIds]);
        this.pendingMatchIds.clear();
        this._lastEvent.set(payload);
      }, this.debounceMs);
    };
  }

  close(): void {
    this.eventSource?.close();
    this.eventSource = null;
    if (this.debounceHandle) {
      clearTimeout(this.debounceHandle);
      this.debounceHandle = null;
    }
    this.pendingMatchIds.clear();
  }
}
