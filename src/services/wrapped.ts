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
   screen showed the reader before they pressed Wrap. So does a Source REFUSED before
   its sync starts (an ended consent): the loop is asked to collect refusals
   (`tolerateRefusals`) rather than stop at the first, which once left every Source
   after it unsynced and unnamed. A Connection in `error` or `expired`, which the loop
   never tries, is named too: it was not synced either.

   THE READER IS PRESENT. They pressed Wrap, so the server action forwards their PSU
   headers exactly as the Sync button does (ADR-0017), and the job hands them to the
   sync. A Wrap started through the API sends none, as an API sync sends none.

   WITH THE ACTOR'S AUTHORITY, NEVER MORE. The sync and the price refresh are the
   Operations a reader would call, with the Wrap's own Ctx: a token that may wrap
   but not sync wraps what is already there, and the job's message says so. A
   Wrap must not be a way round `khipu.sources.write` or `khipu.portfolio.write`.

   THE SNAPSHOT IS NEVER WRITTEN AGAIN (ADR-0042). There is no Operation that
   updates or deletes one, and the store has no method that could.
--------------------------------------------------------------------------- */
import { nowSeconds, today } from "@/lib/clock";
import type { Scope } from "@/lib/scope";
import { FIRST_WRAPPED_YEAR, isWrappable, wrappedCutoff } from "@/lib/wrapped/cutoff";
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
import { getAdapter, institutionLabel } from "@/lib/sources/registry";
import { requestSyncAll } from "./sources";
import { staleSourceFreshness } from "@/lib/accounts";
import { DEFAULT_STALE_DAYS } from "@/lib/source-freshness";
import { isoDay } from "@/lib/iso-day";
import { AGGREGATOR_ROUTE, importingConnections } from "@/domain/connections";
import type { PsuHeaders } from "@/lib/aggregators/types";
/* --- end #153 --- */
/* --- #158 --- */
import { NO_BENCHMARKS, readBenchmarks, type WrappedBenchmarks } from "@/lib/wrapped/benchmarks";
/* --- end #158 --- */
/* --- #160 --- */
import { isShareCard, shareInputs, type ShareInputs } from "@/lib/wrapped/share";
/* --- end #160 --- */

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
  /* --- #158 --- */
  /** The population figures from the reader's pack, frozen with the year: `{}` when the pack has none. */
  benchmarks: WrappedBenchmarks;
  /* --- end #158 --- */
};

function assertOpen(year: number): void {
  if (!isWrappable(year, today(), wrappedCutoff())) throw new WrappedNotOpen(year);
}

/** The reader's wrapped year, frozen. Not open, or not wrapped, is a not-found of its own kind. */
export const getWrapped = defineOperation({
  name: "getWrapped",
  permission: "khipu.wrapped.read",
  kind: "read",
  run: (ctx: Ctx, input: { year: number }): Promise<WrappedSnapshot> => snapshotOf(ctx, input.year),
});

/** The reader's frozen year, or the not-found that says why there is none. */
async function snapshotOf(ctx: Ctx, year: number): Promise<WrappedSnapshot> {
  assertOpen(year);
  const row = await ctx.scope.store.wrapped.snapshot(year);
  if (!row) throw new NotWrapped(year);
  return {
    year: row.year, cutoff: row.cutoff, wrappedAt: row.generatedAt, factsVersion: row.factsVersion,
    designVersion: row.designVersion, facts: readFacts(row.factsVersion, row.facts),
    syncFailures: Array.isArray(row.syncFailures) ? (row.syncFailures as string[]) : [],
    /* --- #158 --- */
    benchmarks: readBenchmarks(row.benchmarks),
    /* --- end #158 --- */
  };
}

/* --- #160 --- */
/**
 * What a shareable card's image of the reader's year is drawn from (proposal § 11):
 * the allow-listed values the reader ticked (`on`) that the card may carry, the
 * animal when the card carries it, and the design that
 * draws them. Never the snapshot itself, so the route that renders the image has
 * nothing else to reach for. A year not wrapped, or not open, is the same
 * not-found `getWrapped` answers; another reader's year is one this reader has not
 * wrapped, because the scope decides whose row is read.
 *
 * UI-ONLY (`operation-parity.test.ts`): an agent has no device share sheet, and
 * every value here is in `GET /wrapped/{year}` already.
 */
export const getWrappedShare = defineOperation({
  name: "getWrappedShare",
  permission: "khipu.wrapped.read",
  kind: "read",
  run: async (ctx: Ctx, input: { year: number; card: string; on: readonly string[] }): Promise<{ designVersion: string; inputs: ShareInputs }> => {
    /* A card with no image of its own (the merchant's, the intro's) is an image that does not exist. */
    if (!isShareCard(input.card)) throw new OperationNotFound(`The ${input.card || "unnamed"} card has no share image.`);
    const snapshot = await snapshotOf(ctx, input.year);
    return { designVersion: snapshot.designVersion, inputs: shareInputs(snapshot, input.card, input.on) };
  },
});
/* --- end #160 --- */

/* --- #153 --- */
/** How often the wrap looks again at a job it did not start and so cannot await. */
const WAIT_MS = 250;

/** Wait until each job has ended, however it ended. A dead one is swept to `interrupted` by `findJob`. */
async function untilEnded(scope: Scope, ids: readonly number[]): Promise<void> {
  for (const id of ids) {
    while ((await findJob(scope, id))?.status === "running") await new Promise((r) => setTimeout(r, WAIT_MS));
  }
}

/** What the last sync left the story with: the Sources not synced, by name, and whether the Actor could sync at all. */
type LastSync = { failures: string[]; skipped: boolean };

/**
 * One last sync of every connected Source over the RECENT range, waited for. Answers the
 * Sources that were not synced, by name: a failed job, a refusal before one started, a
 * Connection in `error` or `expired` that the loop never tries. `skipped` when the Actor
 * may not sync and there was a Source to sync.
 */
async function lastSync(caused: Ctx, psu: PsuHeaders | undefined): Promise<LastSync> {
  const scope = caused.scope;
  /* READ ONCE: every name below comes from this list. It was read again for each failure. */
  const connections = await scope.store.connections.listAll();
  const nameOf = (sourceId: string) =>
    connections.find((c) => c.sourceId === sourceId && c.label)?.label ?? institutionLabel(sourceId);
  /* The Connections a sync reads from, as the freshness screen lists them: a bank, by either Route. */
  const banks = importingConnections(connections).filter((c) =>
    c.route === AGGREGATOR_ROUTE || getAdapter(c.sourceId)?.kind === "api");
  const unsynced = banks.filter((c) => c.status === "error" || c.status === "expired").map((c) => c.sourceId);
  const names = (ids: readonly string[]) => [...new Set(ids.map(nameOf))].sort((a, b) => a.localeCompare(b));

  const report: NonNullable<RunOptions["report"]> = {};
  let watch: number[] = [];
  let refused: string[] = [];
  let waitForAllSyncs = false;
  try {
    /* The reader's headers when they pressed Wrap; none for a Wrap started through the API. */
    const out = await requestSyncAll(caused, { range: "recent", tolerateRefusals: true, ...(psu ? { psu } : {}) }, { report });
    watch = out.jobs.map((j) => Number(j.id));
    refused = out.refused ?? [];
    /* Already syncing: that pull is the last sync, so it is waited for, not started again. */
    const busy = new Set(out.skipped);
    watch.push(...(await activeJobs(scope)).filter((j) => j.kind === "sync" && busy.has(j.target ?? "")).map((j) => j.id));
  } catch (e) {
    if (e instanceof PermissionDenied) {
      return { failures: names(unsynced), skipped: banks.some((c) => c.status === "connected") };
    }
    if (e instanceof JobBusy) waitForAllSyncs = true;
    /* Nothing connected: there was nothing to sync, and nothing to name. */
    else if (!(e instanceof OperationRefused)) throw e;
  }
  if (waitForAllSyncs) watch = (await activeJobs(scope)).filter((j) => j.kind === "sync").map((j) => j.id);
  await report.settled;
  await untilEnded(scope, watch);

  const failed: string[] = [...refused, ...unsynced];
  for (const id of watch) {
    const job = await findJob(scope, id);
    if (job && job.status !== "done" && job.target) failed.push(job.target);
  }
  return { failures: names(failed), skipped: false };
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

/** One Source as the freshness screen names it, before a year is wrapped. */
export type WrapSource = {
  name: string;
  /** `sync`: a Connection Khipu fetches from. `file`: imported from Statements, which a wrap cannot fetch. */
  route: "sync" | "file";
  /** Whether pressing Wrap syncs it: a Connection that is `connected`. */
  willSync: boolean;
  /** The day of the last SUCCESSFUL sync, `YYYY-MM-DD` (UTC), or null when it never synced. */
  lastSynced: string | null;
  /** The newest transaction day it has delivered, or null when none. */
  latest: string | null;
};

export type WrapReadiness = { today: string; sources: WrapSource[] };

/**
 * What the screen before a Wrap shows: each Source and how fresh it is (#153). A page-only
 * read: an agent reads the same from the Connections and accounts it may already read.
 *
 * `lastSyncedAt` IS ONLY WRITTEN BY A SYNC THAT SUCCEEDED (`markSynced`, `pullBank`), so a
 * failing Connection shows the day it last worked, which is the day the story would rest on.
 */
export const getWrapReadiness = defineOperation({
  name: "getWrapReadiness",
  permission: "khipu.wrapped.read",
  kind: "read",
  run: async (ctx: Ctx, input: { year: number }): Promise<WrapReadiness> => {
    assertOpen(input.year);
    const scope = ctx.scope;
    const [connections, freshness] = await Promise.all([
      scope.store.connections.listAll(), staleSourceFreshness(scope, DEFAULT_STALE_DAYS),
    ]);
    const latestOf = new Map(freshness.sources.map((f) => [f.source, f.latest]));
    const synced: WrapSource[] = importingConnections(connections).flatMap((c) => {
      const adapter = getAdapter(c.sourceId);
      /* An API row also exists for OpenRouter, a model provider that feeds no figure; a bank row needs no adapter. */
      if (c.route !== AGGREGATOR_ROUTE && (!adapter || adapter.kind !== "api")) return [];
      if (c.status === "unconfigured") return [];
      return [{
        name: adapter?.name ?? c.label ?? institutionLabel(c.sourceId), route: "sync", willSync: c.status === "connected",
        lastSynced: c.lastSyncedAt === null ? null : isoDay(c.lastSyncedAt), latest: latestOf.get(c.sourceId) ?? null,
      }];
    });
    /* `staleSourceFreshness` labels a Source by its key (the rail names it elsewhere), and an
       undated one is listed by that key alone, so both are named here and matched by key. */
    const fetched = new Set(importingConnections(connections).map((c) => c.sourceId));
    const files: WrapSource[] = [
      ...freshness.sources.filter((f) => f.route === "file" && !fetched.has(f.source))
        .map((f) => ({ key: f.source, latest: f.latest as string | null })),
      ...freshness.undated.filter((key) => !fetched.has(key)).map((key) => ({ key, latest: null })),
    ].map((f) => ({ name: institutionLabel(f.key), route: "file", willSync: false, lastSynced: null, latest: f.latest }));
    const byName = (a: WrapSource, b: WrapSource) => a.name.localeCompare(b.name);
    return { today: today(), sources: [...synced.sort(byName), ...files.sort(byName)] };
  },
});

/** Sync, refresh prices, then compute the year's facts and store them, once. The work a Wrap job runs. */
async function wrap(
  scope: Scope, beat: JobBeat, year: number, caused: Ctx, psu: PsuHeaders | undefined,
): Promise<{ message: string; result: { year: number } }> {
  /* --- #153 --- */
  await beat({ phase: "Syncing your sources…" });
  const sync = await lastSync(caused, psu);
  await beat({ phase: "Refreshing prices…" });
  await lastPrices(caused);
  await beat({ phase: `Counting your ${year}…` });
  /* --- end #153 --- */
  const cutoff = wrappedCutoff();
  const computed = await computeFacts(scope, year, cutoff);
  /* A WRAP THAT COULD NOT SYNC SAYS SO IN THE STORY, not only in a job message the reader
     never sees again: the intro names it as a caveat for as long as the year is kept. */
  const facts = { ...computed.facts, intro: { ...computed.facts.intro, syncSkipped: sync.skipped } };
  const inputsHash = computed.inputsHash;
  /* --- #158 --- NO BENCHMARKS FOR A NEW YEAR (#177): the Tax pack that supplied them
     left core. A year already wrapped keeps the ones it froze. */
  const benchmarks = NO_BENCHMARKS;
  /* --- end #158 --- */
  const stored = await scope.store.wrapped.insert({
    year, cutoff: cutoff.text, generatedAt: nowSeconds(), factsVersion: FACTS_VERSION,
    designVersion: designVersionFor(year), benchmarks, inputsHash, facts, syncFailures: sync.failures,
  });
  /* A second Wrap that passed the precheck while the first was computing. */
  if (!stored) throw new AlreadyWrapped(year);
  const unsynced = sync.skipped ? " Your sources were not synced first: this token may not start a sync." : "";
  return { message: `Your ${year} is wrapped.${unsynced}`, result: { year } };
}

/** Wrap a year: a job that computes the facts and stores the snapshot. 202 with the job. */
export const wrapYear = defineJobOperation<{ year: number; psu?: PsuHeaders }>({
  name: "wrapYear",
  permission: "khipu.wrapped.write",
  jobKind: WRAP_JOB_KIND,
  jobTarget: (input) => String(input.year),
  phase: (input) => `Wrapping ${input.year}…`,
  precheck: async (scope, input) => {
    assertOpen(input.year);
    if (await scope.store.wrapped.snapshot(input.year)) throw new AlreadyWrapped(input.year);
  },
  work: (scope, beat, input, caused) => wrap(scope, beat, input.year, caused, input.psu),
});

/* --- #161 --- */
/* ---------------------------------------------------------------------------
   THE RELEASE (#161): which years a reader can open, and the one notice saying a
   year is ready.

   EVERY OPEN YEAR IS LISTED, NEWEST FIRST, WRAPPED OR NOT. A year opens the day
   after its Wrapped cutoff and never closes (`lib/wrapped/cutoff.ts`), so the list
   is every year from 2026 to the newest open one, and the store says which of them
   this reader froze. Before 2026's cutoff the list is empty and Insights shows no
   group at all: Wrapped is a surprise until the day it opens (proposal § 2).

   THE NOTICE NAMES THE NEWEST OPEN YEAR, AND ONLY WHILE IT IS READY TO WRAP. A
   wrapped year is no longer ready to wrap, so the sentence would be false; the
   Insights list is the way back to its story.

   A DISMISSAL IS FOR THE YEAR IT NAMED, kept in the reader's `settings` (an open
   key/value set "written by whoever needs a scrap of state", `domain/settings.ts`),
   so it follows the account rather than the browser, as the rail's state does.
   2027 opening brings 2027's notice: the reader dismissed 2026's.

   UI-ONLY (`operation-parity.test.ts`): a notice is a screen's, and an agent reads
   a year with `GET /wrapped/{year}`, whose 404s already say open or not.
--------------------------------------------------------------------------- */

/** The key under which the newest dismissed notice's year is kept. */
const NOTICE_DISMISSED_KEY = "wrapped.notice.dismissed";

export type WrappedYear = { year: number; wrapped: boolean };
export type WrappedYears = {
  /** Every open year, newest first. Empty before the first Wrapped cutoff has passed. */
  years: WrappedYear[];
  /** The year the Overview's notice names, or null when there is nothing to say. */
  notice: number | null;
};

/** The newest year open on `day`, or null before 2026 has opened. */
function newestOpenYear(day: string): number | null {
  const cutoff = wrappedCutoff();
  const year = Number(day.slice(0, 4));
  if (isWrappable(year, day, cutoff)) return year;
  return isWrappable(year - 1, day, cutoff) ? year - 1 : null;
}

/** The reader's open Wrapped years and the notice, as Insights and the Overview draw them. */
export const getWrappedYears = defineOperation({
  name: "getWrappedYears",
  permission: "khipu.wrapped.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<WrappedYears> => {
    const newest = newestOpenYear(today());
    if (newest === null) return { years: [], notice: null };
    const [frozen, dismissed] = await Promise.all([
      ctx.scope.store.wrapped.years(), ctx.scope.store.settings.get(NOTICE_DISMISSED_KEY),
    ]);
    const done = new Set(frozen);
    const years: WrappedYear[] = [];
    for (let y = newest; y >= FIRST_WRAPPED_YEAR; y--) years.push({ year: y, wrapped: done.has(y) });
    /* A hand-edited or unreadable value reads as "never dismissed": the cost is one notice shown again. */
    const hidden = Number(dismissed) === newest;
    return { years, notice: done.has(newest) || hidden ? null : newest };
  },
});

/** Hide the notice for `year`. Not an audited change: see the block above, and `setRailState`. */
export const dismissWrappedNotice = defineOperation({
  name: "dismissWrappedNotice",
  permission: "khipu.wrapped.write",
  kind: "write",
  changed: () => false,
  run: async (ctx: Ctx, input: { year: number }): Promise<{ year: number }> => {
    assertOpen(input.year);
    await ctx.scope.store.settings.set(NOTICE_DISMISSED_KEY, String(input.year));
    return { year: input.year };
  },
});
/* --- end #161 --- */
