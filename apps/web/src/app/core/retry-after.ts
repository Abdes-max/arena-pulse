/** HTTP Retry-After can be either a number of seconds or an HTTP date. */
export function retryAfterMs(header: string | null): number {
  if (!header?.trim()) return 60_000;
  const seconds = Number(header);
  const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(delay) ? Math.max(1_000, delay) : 60_000;
}
