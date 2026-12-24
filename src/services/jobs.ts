/* ---------------------------------------------------------------------------
   JOBS, AS A SERVICE, AND THE HELPER EVERY SLOW OPERATION STARTS ITS JOB WITH.
   ADR-0009 § "Anything slow or outside the process is a job" (khipu-private#247).

   THE PATTERN. A slow Operation does not do its work in the request. It claims a
   job row, answers at once, and the work reports into the row. `defineJobOperation`
   is that shape as one declaration:

     export const requestPriceRefresh = defineJobOperation({
       name: "requestPriceRefresh", permission: "khipu.portfolio.write",
       kind: "prices", phase: "Checking market data…",
       work: async (scope, beat, input) => ({ message: "…", result: { … } }),
     });

   The API handler calls it, answers `202` with `Location` at the job (see
   `jobLocation` in src/api/handlers/jobs.ts), and turns `JobBusy` into the
   `already-running` Problem. A server action calls the same Operation.

   THE CLAIM IS A WRITE OPERATION; THE WORK IS NOT PART OF ITS TRANSACTION. The
   inner Operation is an ordinary `defineOperation` write, so the Permission check,
   the audit row (naming the Actor), `dry_run` and `Idempotency-Key` all come from
   the wrapper and cannot be forgotten. What the wrapper cannot do is run
   something AFTER the commit, so this file does:

     - a dry run claims the job, rolls it back, and starts no work, which is the
       only honest preview of "start this";
     - an idempotent replay returns the first call's job and starts no work, so a
       retried request does not start a second pull;
     - the work is launched with the CALLER'S scope, never the transaction's, and
       only after the claim has committed.
   A caller that composes this inside its own transaction would launch before that
   commits; do not.

   A DRY RUN CANNOT LOSE A RUNNING JOB'S WRITES (khipu-private#264). `dry_run` is the real
   claim inside a transaction rolled back by throwing, and on SQLite a job's
   writes share that one connection. They used to be rolled back with it. The
   SQLite adapter now makes the connection exclusive for the length of a port
   transaction, so a job's write waits for the dry run and commits on its own;
   Postgres never had the problem. Nothing here refuses a dry run while a job
   runs, because nothing needs to. `operation.test.ts` proves it, and
   `docs/agents/postgres.md` records the decision and its cost.

   SINGLE FLIGHT IS `jobs.start`'s. A second request while one runs throws
   `JobBusy` out of the claim, which rolls back and audits nothing.

   THE RESULT IS JSON ON THE ROW FOR 24 HOURS (`RESULT_TTL_SECONDS`), served by
   `getJobResult` and cleared by the sweep that every read in `lib/jobs.ts` runs.
   `work` returns camelCase; the API handler maps the wire shape of each result,
   because the Service must not know a transport's naming.
--------------------------------------------------------------------------- */
import {
  findJob, forget, JobBusy, recentJobs, runJob, start,
  type Job, type JobBeat, type JobOutcome,
} from "@/lib/jobs";
import { describeJob, latestPerTarget, type JobLabel } from "@/lib/job-label";
import { refreshPrices, PRICE_JOB_KIND, PRICE_JOB_PHASE } from "@/lib/prices/refresh-job";
import type { Scope } from "@/lib/scope";
import {
  assertMay, defineOperation, OperationNotFound, OperationRefused, PermissionDenied, type Ctx, type Operation,
  type Permission, type RunOptions,
} from "./operation";

export { JobBusy };
export type { JobOutcome };

/* ------------------------------- the view --------------------------------- */

/** A job as a caller sees it. Times are unix seconds; the id is a string so it is opaque. */
export type JobView = {
  id: string;
  kind: string;
  target: string | null;
  label: string;
  status: Job["status"];
  phase: string | null;
  done: number;
  total: number | null;
  message: string | null;
  startedAt: number;
  finishedAt: number | null;
  /** Whether a result is stored and unexpired. */
  hasResult: boolean;
};

export function toView(j: Job): JobView {
  return {
    id: String(j.id), kind: j.kind, target: j.target, label: describeJob(j).label,
    status: j.status, phase: j.phase, done: j.done, total: j.total, message: j.message,
    startedAt: j.startedAt, finishedAt: j.finishedAt, hasResult: j.result !== null,
  };
}

/** Wire ids are strings; a stored id is an integer. Anything else is not a job of ours. */
function idOf(raw: string): number {
  if (!/^[1-9][0-9]{0,15}$/.test(raw)) throw new OperationNotFound("No such job.");
  return Number(raw);
}

async function mustFind(scope: Scope, raw: string): Promise<Job> {
  const job = await findJob(scope, idOf(raw));
  if (!job) throw new OperationNotFound("No such job.");
  return job;
}

/* ------------------ what a job's data is, and who may see it ----------------- */

/* A JOB ROW CARRIES THE DATA OF THE RESOURCE IT WORKED ON, so `khipu.jobs.read`
   alone must not open it (security audit F-8d7b5c8ab0, F-ef87fd4e2a, X-e32b06b322).
   Starting an AI job already demands companion Permissions (`guarded`, ai.ts) because
   its result names merchants, goals' living costs, holdings; reading the result back
   or deleting the row must demand the same, or a token kept off those reads could
   take them from the jobs feed. Each entry names the reads the row's `message` and
   `result` stand for.

   Kinds are literals, not the constants the services own, because those services
   import this file; `job-permissions.test.ts` asserts every kind a service starts has
   an entry. A kind with none needs `khipu.read`, every read at once: a job added
   without a line here is closed to a narrow token and not open to it. `dismiss` is
   what clearing the row ALSO needs: the held sort (`ai-sort`) is review state that
   `resolveHeldProposals` guards with `khipu.rules.write`, and a lesser Permission must
   not be able to delete it. */
const TX_READS = ["khipu.transactions.read", "khipu.categories.read"] as const;

export type JobAccess = { read: readonly Permission[]; dismiss?: readonly Permission[] };

export const JOB_KIND_ACCESS: Readonly<Record<string, JobAccess>> = {
  "ai-rules": { read: TX_READS },
  "ai-categories": { read: TX_READS },
  "ai-structure": { read: TX_READS },
  "ai-sort": { read: [...TX_READS, "khipu.rules.read"], dismiss: ["khipu.rules.write"] },
  "ai-goals": { read: ["khipu.goals.read"] },
  "ai-budgets": { read: ["khipu.budgets.read", ...TX_READS] },
  "ai-tax-classifications": { read: ["khipu.tax.read"] },
  "ai-work-expenses": { read: ["khipu.tax.read", ...TX_READS] },
  advice: { read: ["khipu.read"] },
  "equity-news": { read: ["khipu.equity.read"] },
  "subscription-terms": { read: ["khipu.subscriptions.read"] },
  "property-valuation": { read: ["khipu.property.read"] },
  prices: { read: ["khipu.portfolio.read"] },
  sync: { read: ["khipu.sources.read"] },
  wrap: { read: ["khipu.wrapped.read"] },
};

export function accessFor(kind: string): JobAccess {
  return JOB_KIND_ACCESS[kind] ?? { read: ["khipu.read"] };
}

function mayRead(ctx: Ctx, kind: string): boolean {
  try {
    for (const p of accessFor(kind).read) assertMay(ctx, "getJob", p);
    return true;
  } catch (e) {
    if (e instanceof PermissionDenied) return false;
    throw e;
  }
}

/** The view a caller may have: the status always (it is what polling needs), the message only with the reads. */
function visible<T extends { kind: string; message: string | null }>(ctx: Ctx, view: T): T {
  return mayRead(ctx, view.kind) ? view : { ...view, message: null };
}

/* -------------------------------- the reads -------------------------------- */

export const DEFAULT_JOB_LIMIT = 20;
export const MAX_JOB_LIMIT = 100;

/** The most recent jobs, newest first. Bounded by `limit`; jobs are a feed, not an archive. */
export const listJobs = defineOperation({
  name: "listJobs",
  permission: "khipu.jobs.read",
  kind: "read",
  run: async (ctx: Ctx, input: { limit?: number }): Promise<JobView[]> => {
    const limit = Math.min(Math.max(input.limit ?? DEFAULT_JOB_LIMIT, 1), MAX_JOB_LIMIT);
    return (await recentJobs(ctx.scope, limit)).map((j) => visible(ctx, toView(j)));
  },
});

export const getJob = defineOperation({
  name: "getJob",
  permission: "khipu.jobs.read",
  kind: "read",
  run: async (ctx: Ctx, input: { id: string }): Promise<JobView> =>
    visible(ctx, toView(await mustFind(ctx.scope, input.id))),
});

/** The stored result of a finished job, parsed. Not found once it has expired. */
export const getJobResult = defineOperation({
  name: "getJobResult",
  permission: "khipu.jobs.read",
  kind: "read",
  run: async (ctx: Ctx, input: { id: string }): Promise<{ kind: string; result: unknown }> => {
    const job = await mustFind(ctx.scope, input.id);
    for (const p of accessFor(job.kind).read) assertMay(ctx, "getJobResult", p);
    if (job.result === null) {
      throw new OperationNotFound(
        job.status === "running"
          ? "This job has not finished, so it has no result yet."
          : "This job has no result: it failed, produced none, or it was kept 24 hours and has expired.",
      );
    }
    return { kind: job.kind, result: JSON.parse(job.result) as unknown };
  },
});

/** What the app bar polls: one named row per source, newest first, at most eight. */
export type JobFeedItem = Omit<Job, "result" | "resultExpiresAt"> & JobLabel;

export const getJobFeed = defineOperation({
  name: "getJobFeed",
  permission: "khipu.jobs.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<JobFeedItem[]> =>
    latestPerTarget(await recentJobs(ctx.scope, 20)).slice(0, 8).map((j) => {
      const { result: _r, resultExpiresAt: _e, ...rest } = j;
      void _r; void _e;
      return visible(ctx, { ...rest, ...describeJob(j) });
    }),
});

/* -------------------------------- the write -------------------------------- */

/** Clear one finished job. A running one is refused: its row is the single-flight lock. */
export const dismissJob = defineOperation({
  name: "dismissJob",
  permission: "khipu.jobs.write",
  kind: "write",
  target: (i: { id: string }) => `job:${i.id}`,
  run: async (ctx: Ctx, input: { id: string }): Promise<{ id: string }> => {
    const job = await mustFind(ctx.scope, input.id);
    /* What the row holds, and what clearing it takes from its owner: see JOB_KIND_ACCESS. */
    const access = accessFor(job.kind);
    for (const p of [...access.read, ...(access.dismiss ?? [])]) assertMay(ctx, "dismissJob", p);
    if (job.status === "running") {
      throw new OperationRefused("A running job cannot be dismissed. Wait for it to finish.");
    }
    await forget(ctx.scope, [job.id]);
    return { id: input.id };
  },
});

/**
 * Clear every finished job at once: the app bar's "clear". UI ONLY, so it is
 * `UI_ONLY` in the parity test and not in the API spec: an agent dismisses by id. A running job
 * is never removed, because its row is the single-flight lock (`forget` with no
 * ids skips it).
 */
export const dismissFinishedJobs = defineOperation({
  name: "dismissFinishedJobs",
  permission: "khipu.jobs.write",
  kind: "write",
  run: async (ctx: Ctx, _input: void): Promise<{ ok: true }> => {
    await forget(ctx.scope);
    return { ok: true };
  },
});

/* ------------------------- the helper later tickets use -------------------- */

/** `caused` is the Actor's Ctx that started the job: work that sets off FURTHER work (a sync's sort) must ask what that Actor may do. */
export type JobWork<I> = (scope: Scope, beat: JobBeat, input: I, caused: Ctx) => Promise<JobOutcome>;

export type JobOperationSpec<I> = {
  /** The Operation's name: in code, the audit log and the spec. */
  name: string;
  permission: Permission;
  /** The job's `kind`; also what single flight is keyed on, with the target. */
  jobKind: string;
  /** Distinguishes runs of one kind (a source id). Null for a kind with one at a time. */
  jobTarget?: (input: I) => string | null;
  /** What the job says it is doing at the start. A function when it names the target. */
  phase: string | ((input: I) => string);
  work: JobWork<I>;
  /** What heartbeats and the first beat say; defaults to `phase`. */
  workingPhase?: string | ((input: I) => string);
  /**
   * Refuse BEFORE the job is claimed: an unknown or unconfigured target. It runs
   * inside the claim's transaction, so a refusal rolls back and audits nothing,
   * and a request that could never run does not leave a failed job in the feed.
   */
  precheck?: (scope: Scope, input: I) => Promise<void>;
};

const resolve = <I,>(v: string | ((input: I) => string), input: I): string =>
  typeof v === "function" ? v(input) : v;

/**
 * Declare an Operation that starts a job and returns it, running `spec.work` in
 * the background once the claim has committed. See the header for the contract.
 */
export function defineJobOperation<I>(spec: JobOperationSpec<I>): Operation<I, JobView> {
  const claim = defineOperation<I, JobView>({
    name: spec.name,
    permission: spec.permission,
    kind: "write",
    target: (_in, out) => `job:${out.id}`,
    run: async (ctx, input) => {
      await spec.precheck?.(ctx.scope, input);
      return toView(await start(
        ctx.scope, spec.jobKind, spec.jobTarget?.(input) ?? null, resolve(spec.phase, input),
      ));
    },
  });

  const call = async (ctx: Ctx, input: I, options: RunOptions = {}): Promise<JobView> => {
    const report = options.report ?? {};
    const view = await claim(ctx, input, { ...options, report });
    if (!options.dryRun && !report.replayed) {
      /* NOT AWAITED, AND NOT INSIDE THE CLAIM'S TRANSACTION: see the header. */
      const running = runJob(ctx.scope, Number(view.id), resolve(spec.workingPhase ?? spec.phase, input),
        (beat) => spec.work(ctx.scope, beat, input, ctx));
      /* HANDED BACK FOR A CALLER THAT MUST DO SOMETHING AFTER THE WORK, and never
         awaited here. "Sync everything, then revalue" is the one such caller. */
      report.settled = running.catch(() => undefined);
    }
    return view;
  };

  return Object.assign(call, {
    operationName: claim.operationName, permission: claim.permission, kind: claim.kind,
    sessionOnly: claim.sessionOnly,
  });
}

/* ------------------------------ price refresh ------------------------------ */

/**
 * Refresh market data. The first slow Operation, and the template: `202` plus a
 * job. The permission is `khipu.portfolio.write` because what it changes is the
 * value of the portfolio; reading the job needs `khipu.jobs.read` separately.
 */
export const requestPriceRefresh = defineJobOperation<void>({
  name: "requestPriceRefresh",
  permission: "khipu.portfolio.write",
  jobKind: PRICE_JOB_KIND,
  phase: PRICE_JOB_PHASE,
  workingPhase: "Fetching closes and rates…",
  work: (scope, beat) => refreshPrices(scope, beat),
});
