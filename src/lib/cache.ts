import { cache } from "react";

/* ---------------------------------------------------------------------------
   Memoise derived analysis WITHIN A REQUEST.

   The overview took 1.9 seconds to render while every other route took 30
   milliseconds, because the same analyses ran three times per render: the page
   asked for the portfolio, the dividends and the performance series, then for
   the overview, which computed all three again, then the signals, which
   computed two of them a third time. Each pass walks two thousand days across
   a hundred instruments with an as-of price lookup and an FX conversion at
   every step.

   THE SCOPE IS PER REQUEST, DELIBERATELY, AND THIS WAS LEARNED THE HARD WAY.

   The first version cached across requests in a module-level Map, keyed on a
   fingerprint of the data. Correct in principle — the database only changes on
   an import — and it made production very fast. It also killed the dev server
   twice with an out-of-memory crash.

   The reason is that `next dev` retains module instances across hot reloads.
   Each retained generation held its own Map full of multi-megabyte derived
   arrays, so memory climbed about 30MB per request and never came back: 3.2GB
   after roughly a hundred loads. Production, which has no hot reload, was
   perfectly healthy on the same load — 338MB settling to 498MB. A cache whose
   safety depends on the bundler not keeping old copies of a module is not
   safe.

   React's `cache()` scopes storage to the request instead. It eliminates the
   repeated work, which was the whole of the problem, and retains nothing
   afterwards. Outside a request — a script, a test — it simply does not cache,
   which is the right behaviour there too.
--------------------------------------------------------------------------- */

/**
 * One store per request.
 *
 * `cache()` with no arguments returns the same value for the duration of a
 * request and a fresh one for the next, so the Map cannot outlive the render
 * that created it.
 */
const requestStore = cache(() => new Map<string, unknown>());

/** Compute once per request. */
export function memo<T>(key: string, fn: () => T): T {
  let store: Map<string, unknown>;
  try {
    store = requestStore();
  } catch {
    // Outside a React request scope — a CLI script or a unit test. Nothing to
    // dedupe against, so just do the work.
    return fn();
  }
  if (store.has(key)) return store.get(key) as T;
  const value = fn();
  store.set(key, value);
  return value;
}

/**
 * Kept so write paths can keep calling it.
 *
 * A no-op now: nothing survives a request, so there is nothing to invalidate.
 * Retained rather than removed because the call sites document where writes
 * happen, and a future cross-request cache would need exactly those hooks.
 */
export function invalidate() {}
