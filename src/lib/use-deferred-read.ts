"use client";
import { useCallback, useEffect, useState } from "react";

/* ---------------------------------------------------------------------------
   A figure the page deliberately did not compute, fetched when it is wanted.

   WHY A PAGE WOULD LEAVE ONE OUT. `/settings` mounts one panel at a time — the
   hash says which, and the hash never leaves the browser — so the server cannot
   know which panel a reader opened. The page function nonetheless awaited every
   panel's data before the browser had chosen, which put a 202 ms walk of the
   ruleset over the whole transaction history, and the entire read model behind
   a closed disclosure, on the critical path of a Preferences page that shows
   neither (khipu-private#188).

   A ROUTE HANDLER, NEVER A SERVER ACTION, and AGENTS.md § Performance gives the
   reason in full: an action's reply always carries the re-rendered RSC payload
   of the page that called it, so asking an action for a deferred figure would
   re-render the page in order to fetch the number that page stopped computing.
   That is not a saving, it is the same cost one round trip later.

   THE FAILURE IS REPORTED AND NOT SWALLOWED. A figure that arrives late can
   also not arrive, and "the request failed" must not look like "the answer is
   nothing" — AGENTS.md is explicit that a gap in the DATA and a gap in the
   FINANCES are different facts and are said in those words. So this returns a
   state rather than a value, and a caller that ignores `error` will not
   compile into silence: `value` is null in both cases and `error` is the only
   thing that tells them apart.

   NO TIMER, AND THEREFORE NOT THE HAZARD THIS LOOKS LIKE. `react-hazards.test.ts`
   exists because a self-rescheduling poll armed its next tick inside a state
   updater and went exponential. This fires once per `enabled` edge and once per
   explicit `reload`; there is nothing here to reschedule.
--------------------------------------------------------------------------- */

export type DeferredRead<T> = {
  /** The answer, or null while it is on its way — or absent, if `error`. */
  value: T | null;
  /** True once a request has failed. The caller must say so rather than imply nothing. */
  error: boolean;
  /** Ask again. Call it after a write that changes what was read. */
  reload: () => void;
};

/**
 * Read JSON from a route handler once the caller says it is wanted.
 *
 * @param url      the route handler, which must answer a JSON object
 * @param enabled  false until the figure is actually on screen — the disclosure
 *                 is opened, the panel is mounted — so nothing is fetched for a
 *                 reader who never looks
 */
export function useDeferredRead<T>(url: string, enabled = true): DeferredRead<T> {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState(false);
  /** Bumped by `reload`; the effect below depends on it and nothing else does. */
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    /* ABORTED ON UNMOUNT, which is not only tidiness: the settings panels
       unmount as the reader moves between them, and a reply landing after that
       would set state on a component nobody is looking at. */
    const stop = new AbortController();
    /* CLEARED BEFORE THE ATTEMPT, NOT ONLY AFTER IT SUCCEEDS. A retry that left
       the flag up reported "could not load — reload to try again" while it was
       already reloading, which is a reason naming the wrong condition. */
    setError(false);
    (async () => {
      try {
        const res = await fetch(url, { signal: stop.signal, cache: "no-store" });
        if (!res.ok) throw new Error(`${url} answered ${res.status}`);
        const body = (await res.json()) as T;
        setValue(body);
        setError(false);
      } catch (e) {
        // An abort is this component leaving, not a failure to report.
        if (stop.signal.aborted) return;
        console.error(e);
        setError(true);
      }
    })();
    return () => stop.abort();
  }, [url, enabled, attempt]);

  /* COMPUTED OUTSIDE THE UPDATER IS NOT AN ISSUE HERE and the increment is a
     plain counter, but the form matters: `setAttempt((n) => n + 1)` is a pure
     updater with no side effect in it, which is the rule
     `react-hazards.test.ts` guards. */
  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  return { value, error, reload };
}
