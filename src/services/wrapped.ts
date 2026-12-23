/* ---------------------------------------------------------------------------
   WRAPPED, AS A SERVICE (#152, ADR-0042). Two Operations: read a wrapped year,
   and wrap one. Every caller (the story's page, its server action, the API, the
   MCP tools over the API) reaches Wrapped only through these.

   A YEAR BEFORE ITS WRAPPED CUTOFF DOES NOT EXIST. Both Operations answer it with
   `WrappedNotOpen`, a not-found, so the page 404s and the API answers 404 the same
   way it would for a year that never was: Wrapped is a surprise (proposal § 2).
   "Not wrapped yet" is a different not-found and "already wrapped" a conflict, each
   its own type, so an agent can tell a reader what to do (user story 71).

   WRAPPING IS A JOB (`defineJobOperation`), answered 202, because #153 puts the last
   sync and a price refresh in front of the facts, and those are minutes, not a
   request. The job's `precheck` refuses a year not open or already wrapped BEFORE a
   job is claimed, so a refused Wrap leaves nothing in the jobs feed. The work
   computes the facts and inserts the row; the insert is the real guard, decided by
   the unique index in one statement, so two Wraps racing cannot both land.

   ONE LAST SYNC, THEN PRICES, THEN THE FACTS (#153). The job's work runs the
   existing sync-all loop over the RECENT range, never a backfill: a backfill is
   slow, rate-limited at an Aggregator, and the year's earlier months are already
   in. Each Source is its own sync job, single-flight as any other; a Source
   already syncing is waited for rather than started twice. Only when every pull
   has ended are prices refreshed (an import replaces positions, so a revaluation
   before it would be overwritten), and only then are the facts computed.

   A SOURCE THAT FAILS DOES NOT STOP THE WRAP. Its sync job fails the way it always
   has (a rate-limited bank is dated on its Connection by `recordFailure` and not
   asked again), and its name is stored on the snapshot for the intro card's caveat.
   The story then rests on what that Source delivered before, which the freshness
   screen showed the reader before they pressed Wrap.

   WITH THE ACTOR'S AUTHORITY, NEVER MORE. The sync and the price refresh are the
   Operations a reader would call, with the Wrap's own Ctx: a token that may wrap
   but not sync wraps what is already there, and the job's message says so. A
   Wrap must not be a way round `khipu.sources.write` or `khipu.portfolio.write`.

   THE SNAPSHOT IS NEVER WRITTEN AGAIN (ADR-0042). There is no Operation that
   updates or deletes one, and the store has no method that could.
--------------------------------------------------------------------------- */
import { nowSeconds, today } from "@/lib/clock";
import type { Scope } from "@/lib/scope";
import { isWrappable, wrappedCutoff } from "@/lib/wrapped/cutoff";
import { designVersionFor } from "@/lib/wrapped/designs";
import { computeFacts, FACTS_VERSION, readFacts, type WrappedFacts } from "@/lib/wrapped/facts";
import { defineJobOperation, JobBusy, requestPriceRefresh } from "./jobs";
import {
  defineOperation, OperationNotFound, OperationRefused, PermissionDenied, type Ctx, type RunOptions,
} from "./operation";
/* --- #153 --- */
import { activeJobs, findJob, type JobBeat } from "@/lib/jobs";
import { holdingSecurityIds } from "@/lib/prices/sync";
import { PRICE_JOB_KIND } from "@/lib/prices/refresh-job";
import { institutionLabel } from "@/lib/sources/registry";
import { requestSyncAll } from "./sources";
/* --- end #153 --- */

/** The job kind a Wrap runs as; its row is read with `khipu.wrapped.read` (`JOB_KIND_ACCESS`). */
export const WRAP_JOB_KIND = "wrap";

/** The year has not reached its Wrapped cutoff, or has no story at all (before 2026). */
export class WrappedNotOpen extends OperationNotFound {
  constructor(year: number) { super(`There is no Wrapped ${year} yet.`); }
}

/** The year is open and this reader has not wrapped it. */
export class NotWrapped extends OperationNotFound {
  constructor(year: number) { super(`You have not wrapped ${year} yet.`); }
}

/** The year is wrapped already, and a wrapped year is never wrapped again (ADR-0042). */
export class AlreadyWrapped extends OperationRefused {
  constructor(year: number) { super(`You wrapped ${year} already. A wrapped year stays as it was.`); }
}

export type WrappedSnapshot = {
  year: number;
  /** The Wrapped cutoff in force when it was wrapped, `MM-DD`. Stored, never shown in the story. */
  cutoff: string;
  /** Unix seconds: when the reader pressed Wrap. */
  wrappedAt: number;
  factsVersion: number;
  designVersion: string;
  facts: WrappedFacts;
  /** The Sources whose last sync failed when it was wrapped, by name, for the intro caveat (#153). */
  syncFailures: string[];
};

function assertOpen(year: number): void {
  if (!isWrappable(year, today(), wrappedCutoff())) throw new WrappedNotOpen(year);
}

/** The reader's wrapped year, frozen. Not open, or not wrapped, is a not-found of its own kind. */
export const getWrapped = defineOperation({
  name: "getWrapped",
  permission: "khipu.wrapped.read",
  kind: "read",
  run: async (ctx: Ctx, input: { year: number }): Promise<WrappedSnapshot> => {
    assertOpen(input.year);
    const row = await ctx.scope.store.wrapped.snapshot(input.year);
    if (!row) throw new NotWrapped(input.year);
    return {
      year: row.year, cutoff: row.cutoff, wrappedAt: row.generatedAt, factsVersion: row.factsVersion,
      designVersion: row.designVersion, facts: readFacts(row.factsVersion, row.facts),
      syncFailures: Array.isArray(row.syncFailures) ? (row.syncFailures as string[]) : [],
    };
  },
});

/* --- #153 --- */
/** How often the wrap looks again at a job it did not start and so cannot await. */
const WAIT_MS = 250;

/** Wait until each job has ended, however it ended. A dead one is swept to `interrupted` by `findJob`. */
async function untilEnded(scope: Scope, ids: readonly number[]): Promise<void> {
  for (const id of ids) {
    while ((await findJob(scope, id))?.status === "running") await new Promise((r) => setTimeout(r, WAIT_MS));
  }
}

/** A Source as the reader knows it: the Connection's stored bank name, else the adapter's. */
async function sourceName(scope: Scope, sourceId: string): Promise<string> {
  const stored = (await scope.store.connections.listAll()).find((c) => c.sourceId === sourceId && c.label);
  return stored?.label ?? institutionLabel(sourceId);
}

/**
 * One last sync of every connected Source over the RECENT range, waited for. Answers
 * the Sources whose sync failed, by name, or `null` when the Actor may not sync.
 */
async function lastSync(caused: Ctx): Promise<string[] | null> {
  const scope = caused.scope;
  const report: NonNullable<RunOptions["report"]> = {};
  /* Started outside a Next request: there is no reader present to forward, so no PSU headers. */
  let watch: number[] = [];
  let waitForAllSyncs = false;
  try {
    const out = await requestSyncAll(caused, { range: "recent" }, { report });
    watch = out.jobs.map((j) => Number(j.id));
    /* Already syncing: that pull is the last sync, so it is waited for, not started again. */
    const busy = new Set(out.skipped);
    watch.push(...(await activeJobs(scope)).filter((j) => j.kind === "sync" && busy.has(j.target ?? "")).map((j) => j.id));
  } catch (e) {
    if (e instanceof PermissionDenied) return null;
    if (e instanceof JobBusy) waitForAllSyncs = true;
    /* Nothing connected, or a Source refused before it started: a refusal is not the Wrap's to fail on. */
    else if (!(e instanceof OperationRefused)) throw e;
  }
  if (waitForAllSyncs) watch = (await activeJobs(scope)).filter((j) => j.kind === "sync").map((j) => j.id);
  await report.settled;
  await untilEnded(scope, watch);

  const failed: string[] = [];
  for (const id of watch) {
    const job = await findJob(scope, id);
    if (job && job.status !== "done" && job.target) failed.push(await sourceName(scope, job.target));
  }
  return [...new Set(failed)].sort((a, b) => a.localeCompare(b));
}

/** Refresh prices once the Sources have settled, waited for. Best effort, with the Actor's authority. */
async function lastPrices(caused: Ctx): Promise<void> {
  if ((await holdingSecurityIds(caused.scope)).size === 0) return;
  const report: NonNullable<RunOptions["report"]> = {};
  try {
    await requestPriceRefresh(caused, undefined, { report });
  } catch (e) {
    if (e instanceof PermissionDenied) return;
    if (!(e instanceof JobBusy)) throw e;
    /* One is running already: its closes are the ones the facts should see. */
    await untilEnded(caused.scope, (await activeJobs(caused.scope)).filter((j) => j.kind === PRICE_JOB_KIND).map((j) => j.id));
  }
  await report.settled;
}
/* --- end #153 --- */

/** Sync, refresh prices, then compute the year's facts and store them, once. The work a Wrap job runs. */
async function wrap(
  scope: Scope, beat: JobBeat, year: number, caused: Ctx,
): Promise<{ message: string; result: { year: number } }> {
  /* --- #153 --- */
  await beat({ phase: "Syncing your sources…" });
  const failures = await lastSync(caused);
  await beat({ phase: "Refreshing prices…" });
  await lastPrices(caused);
  await beat({ phase: `Counting your ${year}…` });
  /* --- end #153 --- */
  const cutoff = wrappedCutoff();
  const { facts, inputsHash } = await computeFacts(scope, year, cutoff);
  const stored = await scope.store.wrapped.insert({
    year, cutoff: cutoff.text, generatedAt: nowSeconds(), factsVersion: FACTS_VERSION,
    designVersion: designVersionFor(year), benchmarks: [], inputsHash, facts, syncFailures: failures ?? [],
  });
  /* A second Wrap that passed the precheck while the first was computing. */
  if (!stored) throw new AlreadyWrapped(year);
  const unsynced = failures === null ? " Your sources were not synced first: this token may not start a sync." : "";
  return { message: `Your ${year} is wrapped.${unsynced}`, result: { year } };
}

/** Wrap a year: a job that computes the facts and stores the snapshot. 202 with the job. */
export const wrapYear = defineJobOperation<{ year: number }>({
  name: "wrapYear",
  permission: "khipu.wrapped.write",
  jobKind: WRAP_JOB_KIND,
  jobTarget: (input) => String(input.year),
  phase: (input) => `Wrapping ${input.year}…`,
  precheck: async (scope, input) => {
    assertOpen(input.year);
    if (await scope.store.wrapped.snapshot(input.year)) throw new AlreadyWrapped(input.year);
  },
  work: (scope, beat, input, caused) => wrap(scope, beat, input.year, caused),
});
