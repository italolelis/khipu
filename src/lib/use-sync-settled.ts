"use client";
import { useEffect } from "react";
import { JOBS_POLLED, type JobsPolled } from "@/lib/job-events";

/* ---------------------------------------------------------------------------
   Take back "Syncing X…" once X has stopped.

   A Sync button's reply is the moment the job STARTED, so it is true for as long
   as the job runs and false afterwards. Shared by the two cards that start a
   sync (`SourceCard`, `BankRow`), which is why it is a hook: the rule about which
   poll to believe (see `JOBS_POLLED`) should be written once.

   It clears rather than replacing the line with "Synced": the card's own "Last
   sync" line, re-read by `onSettled`, is the result, and the panel in the app
   bar keeps the detail until it is read.
--------------------------------------------------------------------------- */

/** The rule, apart from React: a poll asked after the sync began, with the source no longer running. */
export const settles = (target: string, since: number, { askedAt, running }: JobsPolled): boolean =>
  askedAt > since && !running.includes(target);

/**
 * Calls `onSettled` the first time a poll asked after `since` shows no running job
 * for `target`. `since` null means no sync is waiting to be taken back.
 */
export function useSyncSettled(target: string, since: number | null, onSettled: () => void): void {
  useEffect(() => {
    if (since === null) return;
    const seen = (e: Event) => {
      if (settles(target, since, (e as CustomEvent<JobsPolled>).detail)) onSettled();
    };
    window.addEventListener(JOBS_POLLED, seen);
    return () => window.removeEventListener(JOBS_POLLED, seen);
  }, [target, since, onSettled]);
}
