/* ---------------------------------------------------------------------------
   One deadline per request, for Kraken, Binance and Trading 212 and the
   price and FX fetches a Binance sync makes. NOT YET bunq's client, Yahoo or
   openFIGI. And it bounds each request, not a whole sync: a server answering
   every call at 29 seconds is never cut off.

   WHY IT EXISTS. An adapter's fetch() awaits each HTTP call in turn. A call
   that never answers does not fail: it holds the sync open for as long as the
   socket stays half-open, and nothing downstream can tell a stalled connection
   from a slow walk. The bound has to sit where the request is made.

   WHY THIS NUMBER. A judgement, not a measurement: no call in these walks has
   been timed against a live server to the second. A healthy answer comes back
   in well under a second, and a walk makes hundreds of requests, so the bound
   is per request, not per sync. Thirty seconds is long enough that a loaded
   but working server is not cut off, and short enough that a stall surfaces
   inside one sync. Change it when a real sync shows a legitimate call taking
   longer, and say so here.

   AN OBJECT, so a test can zero it the way `pacing` is zeroed. A test that
   waits the real thirty seconds is one nobody runs.

   A NEW SIGNAL PER REQUEST. A signal made once for a whole walk would expire
   partway through and fail every page after it. `bounded` makes one each time
   it is called, so a retry (which re-enters it) gets its own deadline.
--------------------------------------------------------------------------- */

export const requestTimeout = { ms: 30_000 };

/**
 * A request that got no answer in time. Adapters report it with the same
 * "Could not reach …" sentence they use for a dropped connection, so the reader
 * sees one kind of failure, not a raw AbortError.
 */
export class SourceUnreachable extends Error {}

/** The reason an adapter appends after its own "Could not reach …". */
export function noAnswer(): string {
  return `no answer within ${requestTimeout.ms / 1000} seconds`;
}

/**
 * Runs one request, including reading its body, under the deadline. An abort at
 * either stage becomes a SourceUnreachable. Any other failure passes through as it was.
 */
export async function bounded<T>(service: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.timeout(requestTimeout.ms);
  try {
    return await work(signal);
  } catch (e) {
    if (signal.aborted) throw new SourceUnreachable(`Could not reach ${service}: ${noAnswer()}.`);
    throw e;
  }
}
