/* ---------------------------------------------------------------------------
   THE DAILY CLOSES, REFRESHED WITH NOBODY LOOKING (#215).

   A refresh used to start only when the web loaded a page, so a reader who opens
   Khipu on a phone, or only through the API, saw every total, return and chart
   stop at the last day they opened the web.

   IT ASKS THE SAME QUESTION THE PAGE LOAD ASKS and decides nothing itself:
   `considerPriceRefresh` knows whether a newer close can exist, holds the
   cooldown and starts the job, so the two callers cannot disagree, cannot pull
   twice, and a scheduled refresh is a job a client sees running like any other.

   PRICES ONLY. A Source sync stays the reader's act (ADR-0017).

   A TIMER IN THE SERVER, NOT A CRON ENTRY, because a self-hoster should have
   nothing to configure. Khipu runs as one process; the job claim refuses a
   second pull if it ever does not.
--------------------------------------------------------------------------- */
import { globalScope, systemScopeFor } from "@/lib/scope";
import { systemContext, type RunReport } from "./operation";
import { considerPriceRefresh } from "./prices";

/**
 * How often the question is asked. Most answers are "not due" and cost one small
 * read a reader; the four-hour cooldown is what limits the fetching. Half an hour
 * is how late a close can be after it becomes due.
 */
export const PRICE_CHECK_MS = 30 * 60_000;
/** The first check waits, so a restart serves pages before it starts a pull. */
export const FIRST_CHECK_MS = 60_000;

/* scope-audit: reaches the client directly because it asks who the readers ARE, and
   an id is what a scope is made from. It reads nothing of theirs. */
const readers = async () => (await globalScope().shared.identities.all()).map((u) => u.id);

/**
 * Consider a refresh for every reader, one at a time.
 *
 * EACH PULL FINISHES BEFORE THE NEXT READER IS ASKED ABOUT: prices are shared
 * and the providers are rate-limited, so what one reader's pull brings may leave
 * nothing for the next to fetch. ONE READER'S FAILURE IS LOGGED AND PASSED, or
 * whoever comes after them would never be refreshed.
 *
 * `readers` is for a test, whose store holds every other test's users too.
 */
export async function considerEveryReader(input: { now?: string; readers?: string[] } = {}): Promise<{ started: number; failed: number }> {
  let started = 0, failed = 0;
  for (const id of input.readers ?? await readers()) {
    try {
      const report: RunReport = {};
      const out = await considerPriceRefresh(systemContext(systemScopeFor(id)), { now: input.now }, { report });
      if (out.started) started++;
      await report.settled;
    } catch (e) {
      failed++;
      console.error("scheduled price refresh failed for one reader:", e instanceof Error ? e.message : e);
    }
  }
  return { started, failed };
}

/**
 * Start asking. Returns how to stop.
 *
 * THE NEXT CHECK IS ARMED WHEN THIS ONE ENDS, so a slow pull never has a second
 * sweep on its heels, and a sweep that throws (a database not up yet) is asked
 * again rather than ending the schedule. The timer never keeps the process alive.
 */
export function startPriceSchedule(
  sweep: () => Promise<unknown> = considerEveryReader,
  wait: { first: number; every: number } = { first: FIRST_CHECK_MS, every: PRICE_CHECK_MS },
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const arm = (ms: number) => {
    timer = setTimeout(async () => {
      try { await sweep(); }
      catch (e) { console.error("scheduled price check failed:", e instanceof Error ? e.message : e); }
      if (!stopped) arm(wait.every);
    }, ms);
    timer.unref();
  };
  arm(wait.first);
  return () => { stopped = true; clearTimeout(timer); };
}
