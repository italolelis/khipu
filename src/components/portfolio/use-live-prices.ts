"use client";
import { useEffect, useState } from "react";
import type { LiveAnswer } from "@/lib/prices/yahoo-live";
import type { RangeKey } from "@/lib/time-range";

/* ---------------------------------------------------------------------------
   The one poll of `/internal/prices/live`, for Today and Crypto.

   POLLED, FROM A ROUTE HANDLER. The securities feed answers no cross-origin
   request, and a server action would re-render the dashboard on every tick
   (AGENTS.md § Performance). Thirty seconds, because that is how long the
   Server caches an answer: asking sooner returns the same one.

   A HIDDEN TAB DOES NOT ASK, and asks again the moment it is shown. The timer
   is armed in the effect, never inside a state updater —
   `react-hazards.test.ts` explains the 3,254-request session that rule cost.

   THE LAST ANSWER IS KEPT THROUGH A FAILURE, with the failure beside it. It
   carries its own `range`, and a caller must not draw it under another.
--------------------------------------------------------------------------- */

const POLL_MS = 30_000;
/** The poll, as both readings say it. */
export const CHECKED_EVERY = `checked every ${POLL_MS / 1000} seconds`;

/** `null` asks for nothing: no coin to price, or the range another poll already reads. */
export function useLivePrices(range: RangeKey | null): { answer: LiveAnswer | null; error: string | null } {
  const [answer, setAnswer] = useState<LiveAnswer | null>(null);
  const [failed, setFailed] = useState<{ range: RangeKey; message: string } | null>(null);

  useEffect(() => {
    if (!range) return;
    let stopped = false;
    const aborts = new AbortController();
    const load = async () => {
      if (document.hidden) return;
      try {
        const r = await fetch(`/internal/prices/live?range=${range}`, { signal: aborts.signal });
        const body = await r.json();
        if (stopped) return;
        if (!r.ok || body.error) {
          setFailed({ range, message: body.error ?? `the price feed answered ${r.status}` });
          return;
        }
        setAnswer(body as LiveAnswer);
        setFailed(null);
      } catch {
        if (!stopped) setFailed({ range, message: "the price feed could not be reached" });
      }
    };
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    const onShow = () => { if (!document.hidden) void load(); };
    document.addEventListener("visibilitychange", onShow);
    return () => {
      stopped = true;
      aborts.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [range]);

  return { answer, error: failed && failed.range === range ? failed.message : null };
}
