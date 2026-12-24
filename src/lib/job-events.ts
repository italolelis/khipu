/**
 * How a button that starts work tells the status indicator to look again.
 *
 * A plain DOM event rather than shared state or a context: the two are in
 * different trees — a sync button lives in a source card, in the app bar, or
 * in the onboarding list, and the indicator lives in the bar — and none of
 * them needs to know the others exist. It is only an optimisation, too. The
 * poller would notice within its normal interval regardless; this just means
 * the reader does not wait one out to see that anything happened.
 *
 * In its own file because a component module that also exports constants
 * breaks fast refresh, and the components importing this are exactly the ones
 * being edited when that matters.
 */
export const JOBS_CHANGED = "khipu:jobs-changed";

export const notifyJobsChanged = () => {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(JOBS_CHANGED));
};

/**
 * The other direction: running work has stopped, so a surface showing what it
 * changed should read again. Fired by the status indicator, which is the one
 * thing already polling. Settings' instrument table listens — the button it
 * used to have reloaded it after its own sync, and Sync in the app bar has no
 * way to reach it but this.
 */
export const JOBS_FINISHED = "khipu:jobs-finished";

/**
 * Every poll, what is still running: the source ids of the live jobs, and when
 * the poll was ASKED. Fired by the status indicator after each read.
 *
 * A SOURCE CARD SAID "Syncing bunq…" LONG AFTER bunq HAD FINISHED. The line is the
 * reply its Sync button got when the job STARTED, and nothing ever took it back,
 * so a card read as busy for as long as the page stayed open while the panel in
 * the app bar said the opposite. `JOBS_FINISHED` could not fix it: it fires when
 * EVERYTHING has stopped, and with five banks syncing, the first to finish kept
 * saying it was busy until the slowest was done. This names each one.
 *
 * `askedAt` is there for a race: a poll already in flight when Sync was pressed
 * can come back without the new job and would clear the line at once. A card only
 * believes a poll that was asked after its own sync was acknowledged.
 */
export const JOBS_POLLED = "khipu:jobs-polled";
export type JobsPolled = { askedAt: number; running: string[] };
