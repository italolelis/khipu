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
