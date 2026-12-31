// Ending a WebTransport session nobody is waiting for any more. A module of
// its own, without imports: probes, workers and tests that replace
// ./connection all close sessions too.

// close() throws on a session that never opened; one that is already closed,
// or was never dialed, has nothing to free either.
export function closeQuietly(wt: Pick<WebTransport, 'close'> | null | undefined): void {
  try {
    wt?.close();
  } catch {
    // nothing to free
  }
}

// Keeps `closed` rejecting out of the console, for a session whose end
// nobody observes.
export function silenceClosed(wt: WebTransport): void {
  void (wt.closed as Promise<unknown> | undefined)?.catch(() => {});
}
