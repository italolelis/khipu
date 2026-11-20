import type { Scope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   Work that outlives the request that started it.

   A sync used to be an `await` in a server action: the browser held the
   connection open for as long as the pull took, and a full backfill took over
   two minutes. When the connection dropped the work carried on regardless and
   the reader was told it had failed. Nothing reported progress, a reload
   during a sync told you nothing, and two clicks started two pulls.

   So the unit of work is a ROW, not a request. `start` writes it and returns;
   the sync updates it as it goes; the UI reads it. Close the tab and the sync
   carries on, because nothing about it depended on you watching.

   THIS WORKS BECAUSE THE APP IS SELF-HOSTED, and that is a real dependency
   rather than an incidental one. Khipu runs as one long-lived Node process, so
   a promise left running after the response is sent keeps running. On a
   serverless host the process is frozen the moment the response completes and
   the job would stall half-done, with the row saying "running" for ever —
   which is exactly the state `sweepStale` exists to clean up, and would then
   be the normal case rather than the crash case. Moving to a hosted setup
   means adding a worker, not rewriting this: the row is already the contract.

   SINGLE FLIGHT PER TARGET. `start` refuses when the same source is already
   running, which is the guard the old code could not have — two clicks on Sync
   started two concurrent pulls against a rate-limited API, and the second one
   made the first slower.

   A HEARTBEAT, NOT JUST A STATUS. A process killed mid-sync leaves a row
   claiming to be running, and a UI that believes it shows a spinner for ever.
   Anything still "running" with a heartbeat older than STALE_AFTER is swept to
   `interrupted` — a status that says what actually happened rather than
   pretending the work failed or finished.

   khipu-private#147 (jobs lane): EVERY QUERY MOVED ONTO `scope.store.jobs`, and NOTHING
   ABOUT THE RUNNER'S OWN BEHAVIOUR CHANGED. The single-process assumption and
   the unlocked busy-guard are exactly as they were — issue khipu-private#147 and AGENTS.md
   both say database-enforced claiming is a later ticket, not this one. `start`
   below still does "sweep, check, insert" as one unit; the unit is now
   `scope.store.transaction` rather than a hand-rolled `scope.db.transaction`,
   because the query underneath had to become async either way and the port is
   async-only. The three business rules that used to live inside the SQL —
   what counts as stale, what "busy" means, what a heartbeat clears — stay in
   this file; `src/domain/jobs.ts` carries only the primitives.
--------------------------------------------------------------------------- */

/** Beyond this with no heartbeat, a job is assumed dead rather than slow. */
const STALE_AFTER_SECONDS = 120;

export type JobStatus = "running" | "done" | "failed" | "interrupted";

export type Job = {
  id: number;
  kind: string;
  target: string | null;
  status: JobStatus;
  phase: string | null;
  done: number;
  total: number | null;
  message: string | null;
  startedAt: number;
  finishedAt: number | null;
  /** The stored result as JSON text; see `finish`. NULL once it has expired. */
  result: string | null;
  resultExpiresAt: number | null;
};

/** How long a finished job's result is kept, in seconds. ADR-0009: 24 hours. */
export const RESULT_TTL_SECONDS = 24 * 60 * 60;

const nowSec = () => Math.floor(Date.now() / 1000);

/**
 * Mark long-silent jobs as interrupted.
 *
 * Called before every read, so a stale row can never be reported as live —
 * doing it on a timer would mean the UI shows a phantom sync until the timer
 * happens to fire.
 */
export async function sweepStale(scope: Scope): Promise<number> {
  /* RESULTS EXPIRE HERE TOO, for the reason stale jobs are swept here: every
     read goes through this first, so an expired result can never be served and
     there is no timer to forget. The count returned stays the interrupted ones. */
  await scope.store.jobs.expireResults(nowSec());
  const cutoff = nowSec() - STALE_AFTER_SECONDS;
  return scope.store.jobs.sweepStale(
    cutoff,
    "Stopped before it finished — the app was probably restarted. Safe to run again.",
  );
}

/** Jobs currently running, after sweeping anything that has gone quiet. */
export async function activeJobs(scope: Scope): Promise<Job[]> {
  await sweepStale(scope);
  return scope.store.jobs.listActive();
}

/** The most recent jobs, running or not — the feedback the UI reads. */
export async function recentJobs(scope: Scope, limit = 8): Promise<Job[]> {
  await sweepStale(scope);
  return scope.store.jobs.listRecent(limit);
}

export class JobBusy extends Error {}

/**
 * Claim a job, or refuse because one is already running for this target.
 *
 * THE CHECK AND THE INSERT ARE ONE TRANSACTION, still: two clicks a few
 * milliseconds apart is exactly the case this guards, and a check-then-insert
 * outside a transaction would let both through. `scope.store.transaction`
 * hands the callback a store bound to one open transaction on both adapters —
 * `src/domain/store.ts` § transaction is the port method this composes.
 */
export async function start(
  scope: Scope, kind: string, target: string | null, phase: string,
): Promise<Job> {
  return scope.store.transaction(async (tx) => {
    /* SWEEP INSIDE THE SAME TRANSACTION, exactly as the code this replaced
       did — a stale row of THIS kind/target must not be read as "running" by
       the very check below that is about to decide whether to refuse. */
    const cutoff = nowSec() - STALE_AFTER_SECONDS;
    await tx.jobs.sweepStale(
      cutoff,
      "Stopped before it finished — the app was probably restarted. Safe to run again.",
    );

    const running = await tx.jobs.findRunning(kind, target);
    if (running) {
      throw new JobBusy(
        target
          ? `A sync of ${target} is already running. Wait for it rather than starting another.`
          : kind === "sync" ? "A sync is already running."
            : `A ${kind} job is already running. Wait for it rather than starting another.`,
      );
    }
    return tx.jobs.create({ kind, target, phase }, nowSec());
  });
}

/** Say what is happening, and prove the job is still alive while doing it. */
export async function beat(scope: Scope, id: number, patch: {
  phase?: string; done?: number; total?: number;
} = {}): Promise<void> {
  await scope.store.jobs.beat(id, patch, nowSec());
}

/**
 * `result`, when given, is stored as JSON for `RESULT_TTL_SECONDS` and is what
 * `GET /jobs/{id}/result` hands back. A failed job stores none: its `message`
 * is the whole answer.
 */
export async function finish(
  scope: Scope, id: number, status: "done" | "failed", message: string, result?: unknown,
): Promise<void> {
  const at = nowSec();
  await scope.store.jobs.finish(id, status, message, at,
    result === undefined ? undefined : { payload: JSON.stringify(result), expiresAt: at + RESULT_TTL_SECONDS });
}

/** One job of this scope; undefined for an id that is not here or not this user's. */
export async function findJob(scope: Scope, id: number): Promise<Job | undefined> {
  await sweepStale(scope);
  return scope.store.jobs.find(id);
}

/** What a unit of background work reports when it finishes: a sentence, and optionally a result. */
export type JobOutcome = { message: string; result?: unknown };

export type JobBeat = (patch?: { phase?: string; done?: number; total?: number }) => Promise<void>;

/** How often a running job proves it is alive; well inside `STALE_AFTER_SECONDS`. */
const HEARTBEAT_MS = 30_000;

/**
 * Run `work` against a claimed job and record how it ended. NOT AWAITED BY THE
 * CALLER (see the header: one long-lived process). A throw becomes a `failed`
 * job carrying the error's message, never an unhandled rejection.
 *
 * THE HEARTBEAT IS HERE, NOT IN EACH JOB. `sweepStale` marks a row untouched for
 * two minutes `interrupted` and RELEASES THE SINGLE-FLIGHT LOCK, so a job that is
 * one long await and forgot to beat would be declared dead while alive and a
 * second pull would start beside it. Doing it once, for every job, is what lets
 * a later ticket add a slow Operation without remembering.
 */
export async function runJob(
  scope: Scope, id: number, phase: string, work: (beat: JobBeat) => Promise<JobOutcome>,
): Promise<void> {
  const tick: JobBeat = (patch = {}) => beat(scope, id, patch);
  const timer = setInterval(() => {
    void tick({ phase }).catch(() => { /* the job row is gone; `finish` below will say so */ });
  }, HEARTBEAT_MS);
  try {
    await tick({ phase });
    const out = await work(tick);
    await finish(scope, id, "done", out.message, out.result);
  } catch (e) {
    await finish(scope, id, "failed", e instanceof Error ? e.message : "The job failed.");
  } finally {
    clearInterval(timer);
  }
}

/** Clear finished rows, so the list stays a feed rather than a log. */
export async function forget(scope: Scope, ids?: number[]): Promise<void> {
  await scope.store.jobs.forget(ids);
}
