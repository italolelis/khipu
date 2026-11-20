/* ---------------------------------------------------------------------------
   SOURCES AND SYNCS, AS A SERVICE. khipu-private#248, ADR-0009, ADR-0010.

   WHAT A CONNECTION IS HERE. Stored credentials for a Source Khipu can fetch from
   unattended (GLOSSARY.md § Connection), in one of three states and never two:
   `configured` (saved, never tested), `connected` (tested and working), `error`
   (tested and failing). Only Sources with an API adapter are listed. The AI
   provider's key is a Connection too and is not a bank; a list that mixed them is
   how a headline once counted "3 sources" over a section reading "2 live".

   A SYNC IS A JOB, NEVER THE REQUEST. `requestSync` is `defineJobOperation` with
   the pull as its work, so the claim, single flight (a second sync of one Source
   while it runs is `JobBusy`), `dry_run`, the audit row and the 202-and-poll shape
   come from the one wrapper every slow Operation shares. The blocking `syncSource`
   and `syncAll` actions are gone: a pull has taken over two minutes, and a request
   that waits for it is a request the browser gives up on while the work succeeds.

   `requestSyncAll` IS NOT AN OPERATION BUT A LOOP OVER ONE, for the reason
   `stageImport` is not (src/services/imports.ts): each Source is its own claim,
   because they are independent (a bank failing says nothing about a broker) and a
   job row for the batch could only report the slowest. A transaction around the
   loop would also launch work before it commits. It checks the Permission first,
   claims each Source through `requestSync`, and a Source already syncing is
   SKIPPED AND SAID SO rather than failing the rest.

   PRICES FOLLOW THE SOURCES, WHEN ASKED (`withPrices`, the app bar's button). An
   import reads each position's carried value and then replaces the positions, so a
   revaluation landing between the two is overwritten by the value it replaced.
   After every pull has settled the positions are the ones just written, and those
   are the ones priced. The API does not ask: prices are `POST /price-refreshes`,
   with their own Permission, and a token that may sync must not thereby be able to
   revalue the portfolio.

   STORING CREDENTIALS IS `sessionOnly` AND IS NOT IN THE SPEC (ADR-0010):
   credentials handed to an agent pass through a model's context. `connectSource`
   refuses a token BEFORE it contacts the bank, because a stolen token that could
   only "test" credentials would still be a way to probe one.

   NETWORK CALLS STAY OUT OF TRANSACTIONS. Testing a connection and connecting talk
   to a bank; holding a database transaction open across that would block every
   other writer for as long as the bank takes. So each does the call first and
   then records the outcome through a real Operation (`recordConnectionTest`,
   `saveConnection`), which carries the audit row and `dry_run`.
--------------------------------------------------------------------------- */
import { recordDailyScore } from "@/lib/health-score-read";
import { holdingSecurityIds } from "@/lib/prices/sync";
import { pullSource } from "@/lib/sources/run";
import { sortAfterSync } from "./ai";
import { ADAPTERS, getAdapter } from "@/lib/sources/registry";
import { ingest, type ImportSummary } from "@/lib/sources/importer";
import {
  CredentialsUnreadableError, deleteConnection, getCredentials, hasCredentials, saveCredentials, setStatus,
} from "@/lib/sources/credentials";
import { chooseSync } from "@/lib/sources/freshness";
import { isApiAdapter, type FetchResult } from "@/lib/sources/types";
import type { Scope } from "@/lib/scope";
import {
  assertMay, defineOperation, OperationNotFound, OperationRefused, PermissionDenied,
  type Ctx, type RunOptions,
} from "./operation";
import { defineJobOperation, JobBusy, requestPriceRefresh, type JobView } from "./jobs";

export { JobBusy };

/* ------------------------------- the views -------------------------------- */

export const CONNECTION_STATES = ["configured", "connected", "error"] as const;
export type ConnectionState = (typeof CONNECTION_STATES)[number];

/** A Connection as a caller sees it. Times are unix seconds. NO SECRET, AND NO FINGERPRINT OF ONE. */
export type ConnectionView = {
  sourceId: string;
  sourceName: string;
  state: ConnectionState;
  stateDetail: string | null;
  lastTestedAt: number | null;
  lastSyncedAt: number | null;
};

export type ConnectionTestResult = {
  sourceId: string;
  ok: boolean;
  detail: string;
  connection: ConnectionView;
};

type ApiAdapter = ReturnType<typeof apiAdapterOrNull> & object;

function apiAdapterOrNull(sourceId: string) {
  const a = getAdapter(sourceId);
  return a && isApiAdapter(a) ? a : null;
}

/** The API adapter for `sourceId`, or "not found": a file source has no Connection to speak of. */
function apiAdapter(sourceId: string): ApiAdapter {
  const a = apiAdapterOrNull(sourceId);
  if (!a) throw new OperationNotFound("No such source.");
  return a;
}

/** A state this file was not taught reads as `error`, which asks to be looked at; `connected` would lie. */
const stateOf = (status: string): ConnectionState =>
  (CONNECTION_STATES as readonly string[]).includes(status) ? (status as ConnectionState) : "error";

async function viewOf(scope: Scope, sourceId: string): Promise<ConnectionView> {
  const row = (await scope.store.connections.list()).find((r) => r.sourceId === sourceId);
  if (!row) throw new OperationNotFound("No such connection.");
  return {
    sourceId, sourceName: apiAdapter(sourceId).name, state: stateOf(row.status),
    stateDetail: row.statusDetail, lastTestedAt: row.lastTestedAt, lastSyncedAt: row.lastSyncedAt,
  };
}

/* -------------------------------- the read --------------------------------- */

export const listConnections = defineOperation({
  name: "listConnections",
  permission: "khipu.sources.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<ConnectionView[]> =>
    (await ctx.scope.store.connections.list()).flatMap((row) => {
      const a = apiAdapterOrNull(row.sourceId);
      return a ? [{
        sourceId: row.sourceId, sourceName: a.name, state: stateOf(row.status),
        stateDetail: row.statusDetail, lastTestedAt: row.lastTestedAt, lastSyncedAt: row.lastSyncedAt,
      }] : [];
    }),
});

/* ------------------------------- testing one ------------------------------- */

/** Record what a test said. The write half of `testConnection`; see the header for the split. */
export const recordConnectionTest = defineOperation({
  name: "recordConnectionTest",
  permission: "khipu.sources.write",
  kind: "write",
  target: (i: { sourceId: string; ok: boolean; detail: string }) => `connection:${i.sourceId}`,
  run: async (ctx: Ctx, input: { sourceId: string; ok: boolean; detail: string }): Promise<ConnectionView> => {
    await setStatus(ctx.scope, input.sourceId, input.ok ? "connected" : "error", input.detail, true);
    return viewOf(ctx.scope, input.sourceId);
  },
});

/**
 * Ask the bank whether the stored credentials still work, and record the answer.
 * A bad key is an ANSWER (`ok: false`), not a refusal: the test ran. A Source with
 * no stored credentials is not found. `dry_run` makes the call and records nothing.
 */
export async function testConnection(
  ctx: Ctx, input: { sourceId: string }, options: RunOptions = {},
): Promise<ConnectionTestResult> {
  assertMay(ctx, "testConnection", "khipu.sources.write");
  const adapter = apiAdapter(input.sourceId);
  let creds;
  try { creds = await getCredentials(ctx.scope, input.sourceId); }
  catch (e) {
    if (e instanceof CredentialsUnreadableError) throw new OperationRefused(e.message);
    throw e;
  }
  if (!creds) throw new OperationNotFound("This source is not connected.");

  const verdict = await adapter.test(creds);
  const detail = verdict.ok ? verdict.detail : verdict.error;
  /* The key is not forwarded: a test is naturally repeatable, and a replayed
     verdict would be a stale answer to "does it work now". */
  const connection = await recordConnectionTest(
    ctx, { sourceId: input.sourceId, ok: verdict.ok, detail },
    { dryRun: options.dryRun, report: options.report },
  );
  return { sourceId: input.sourceId, ok: verdict.ok, detail, connection };
}

/* ---------------------------------- syncing -------------------------------- */

/**
 * How far back to pull: a closed set, never a date from the client. The value only
 * ever comes from a short list, and a malformed date does not error here, it
 * quietly fetches the wrong window.
 */
export const SYNC_RANGES = ["recent", "ytd", "year", "all"] as const;
export type SyncRange = (typeof SYNC_RANGES)[number];

/** `undefined` means "no lower bound": every adapter reads that as full history. */
export function sinceFor(range: SyncRange): string | undefined {
  if (range === "all") return undefined;
  /* Year to date is a calendar boundary, not a rolling window: it lines up with a
     tax year and with a bank's own "since January" export. */
  if (range === "ytd") return `${new Date().getFullYear()}-01-01`;
  const days = range === "year" ? 365 : 90;
  return new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
}

export type SyncRequest = {
  sourceId: string;
  /** A named window. Default `recent`. */
  range?: SyncRange;
  /** An exact start date (`YYYY-MM-DD`), which wins over `range`: the automatic trigger's checkpoint. */
  since?: string;
  /** Why it is running, appended to the job's first phase. Nobody pressed anything for an automatic one. */
  reason?: string;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const requestSync = defineJobOperation<SyncRequest>({
  name: "requestSync",
  permission: "khipu.sources.write",
  jobKind: "sync",
  jobTarget: (i) => i.sourceId,
  phase: (i) => `Contacting ${getAdapter(i.sourceId)?.name ?? i.sourceId}…${i.reason ? ` (${i.reason})` : ""}`,
  workingPhase: (i) => `Fetching from ${getAdapter(i.sourceId)?.name ?? i.sourceId}…`,
  precheck: async (scope, i) => {
    if (i.since !== undefined && !DATE.test(i.since)) {
      throw new OperationRefused("`since` must be a date, YYYY-MM-DD.");
    }
    if (i.range !== undefined && !(SYNC_RANGES as readonly string[]).includes(i.range)) {
      throw new OperationRefused(`range must be one of ${SYNC_RANGES.join(", ")}.`);
    }
    apiAdapter(i.sourceId);
    if (!(await hasCredentials(scope, i.sourceId))) throw new OperationRefused("This source is not connected.");
  },
  work: async (scope, beat, i) => {
    const out = await pullSource(scope, i.sourceId, i.since ?? sinceFor(i.range ?? "recent"), beat);
    /* ADR-0008: new rows are the event that makes the gap. Never throws. */
    sortAfterSync(scope);
    return out;
  },
});

export type SyncAllOutcome = {
  jobs: JobView[];
  /** Sources already syncing, left alone. */
  skipped: string[];
  /** What happened to market prices: only ever anything but `none` when asked for with `withPrices`. */
  prices: "none" | "after-sources" | "started" | "already-running";
};

/**
 * Sync every connected Source, one job each. See the header for why this is a
 * loop and not an Operation. Nothing connected is a refusal, and so is every
 * Source already running (`JobBusy`: poll the jobs you have).
 */
export async function requestSyncAll(
  ctx: Ctx, input: { range?: SyncRange; withPrices?: boolean }, options: RunOptions = {},
): Promise<SyncAllOutcome> {
  assertMay(ctx, "requestSyncAll", "khipu.sources.write");
  const connected = (await listConnections(ctx, undefined)).filter((c) => c.state === "connected");
  const holds = input.withPrices === true && !options.dryRun
    && (await holdingSecurityIds(ctx.scope)).size > 0;

  if (!connected.length) {
    if (!holds) throw new OperationRefused("No data sources connected.");
    return { jobs: [], skipped: [], prices: await startPrices(ctx) };
  }

  const jobs: JobView[] = [];
  const skipped: string[] = [];
  const settled: Promise<void>[] = [];
  for (const c of connected) {
    const report: NonNullable<RunOptions["report"]> = {};
    try {
      jobs.push(await requestSync(ctx, { sourceId: c.sourceId, range: input.range }, {
        dryRun: options.dryRun,
        /* One key per Source: the same key on every claim would be the same key
           with a different request, which is exactly what a key refuses. */
        idempotencyKey: options.idempotencyKey === undefined ? undefined : `${options.idempotencyKey}:${c.sourceId}`,
        report,
      }));
      if (report.settled) settled.push(report.settled);
    } catch (e) {
      if (!(e instanceof JobBusy)) throw e;
      skipped.push(c.sourceId);
    }
  }

  if (!jobs.length && !holds) {
    throw new JobBusy(`Already syncing ${skipped.join(", ")}.`);
  }
  if (!holds) return { jobs, skipped, prices: "none" };
  if (!jobs.length) return { jobs, skipped, prices: await startPrices(ctx) };

  /* NOT AWAITED: the reply does not wait for a pull. */
  void Promise.allSettled(settled).then(() => startPrices(ctx));
  return { jobs, skipped, prices: "after-sources" };
}

/** Best effort and with the CALLER'S authority: a token that may not revalue simply does not. */
async function startPrices(ctx: Ctx): Promise<"started" | "already-running" | "none"> {
  try {
    await requestPriceRefresh(ctx, undefined);
    return "started";
  } catch (e) {
    if (e instanceof JobBusy) return "already-running";
    if (e instanceof PermissionDenied) return "none";
    throw e;
  }
}

/* ------------------------------ the automatic one -------------------------- */

export type ConsiderSyncOutcome =
  | { started: true; sourceId: string; since: string }
  | { started: false; why: "none-due" | "already-running" };

/**
 * "Consider syncing a Source": the server picks which one, or none. What the
 * background trigger (`/internal/sources/refresh`, fired on every page load) calls,
 * so the choice and the claim are made where an agent's `POST /syncs` is made.
 *
 * AT MOST ONE PER CALL. `chooseSync` returns the stalest due Source, so a page
 * opened after a holiday does not fire three rate-limited bank APIs at once; the
 * queue drains over later page loads. A failure is loud once rather than
 * repeated: `pullSource` sets the Connection to `error` and `chooseSync` never
 * picks one that is not `connected`.
 *
 * THE DAILY HEALTH SNAPSHOT RIDES THIS CALL, for the reason the trigger exists:
 * it fires on every page load and decides server-side whether anything is due.
 * One snapshot a day, written only if no import, sync or advice has written one
 * already (ADR-0008).
 */
export async function considerSync(ctx: Ctx): Promise<ConsiderSyncOutcome> {
  assertMay(ctx, "considerSync", "khipu.sources.write");
  await recordDailyScore(ctx.scope);

  /* THROUGH `ConnectionStore.list`, THE PROJECTION THAT EXCLUDES THE CIPHERTEXT.
     Only Sources that can be pulled: a row exists for OpenRouter too, and it is a
     model provider rather than something with transactions to fetch. */
  const rows = (await ctx.scope.store.connections.list()).filter((r) => apiAdapterOrNull(r.sourceId));
  const choice = chooseSync(rows, Date.now());
  if (!choice) return { started: false, why: "none-due" };

  /* THE PHASE SAYS WHY IT IS RUNNING. Nobody pressed anything, so a bare
     "Contacting bunq…" appearing on its own is a spinner with no cause. */
  const reason = choice.staleHours === null ? "first sync"
    : choice.staleHours >= 48 ? `${Math.round(choice.staleHours / 24)} days behind`
    : `${Math.round(choice.staleHours)}h behind`;

  try {
    await requestSync(ctx, { sourceId: choice.sourceId, since: choice.since, reason });
  } catch (e) {
    /* One pull per source at a time: a sync the reader started by hand wins and
       this stands down. */
    if (e instanceof JobBusy) return { started: false, why: "already-running" };
    throw e;
  }
  return { started: true, sourceId: choice.sourceId, since: choice.since };
}

/* ------------------------------ the two writes ----------------------------- */

/** Remove a Connection. The data it imported stays: it is the reader's, and was filed under their rules. */
export const disconnectSource = defineOperation({
  name: "disconnectSource",
  permission: "khipu.sources.write",
  kind: "write",
  target: (i: { sourceId: string }) => `connection:${i.sourceId}`,
  run: async (ctx: Ctx, input: { sourceId: string }): Promise<{ sourceId: string }> => {
    apiAdapter(input.sourceId);
    if (!(await ctx.scope.store.connections.find(input.sourceId))) {
      throw new OperationNotFound("No such connection.");
    }
    await deleteConnection(ctx.scope, input.sourceId);
    return { sourceId: input.sourceId };
  },
});

/** Seal and store a credential that has already been tested. `sessionOnly`: see the header. */
export const saveConnection = defineOperation({
  name: "saveConnection",
  permission: "khipu.sources.write",
  kind: "write",
  sessionOnly: true,
  target: (i: { sourceId: string; credentials: Record<string, string>; detail: string }) => `connection:${i.sourceId}`,
  run: async (
    ctx: Ctx, input: { sourceId: string; credentials: Record<string, string>; detail: string },
  ): Promise<{ sourceId: string }> => {
    await saveCredentials(ctx.scope, input.sourceId, input.credentials);
    await setStatus(ctx.scope, input.sourceId, "connected", input.detail, true);
    return { sourceId: input.sourceId };
  },
});

/**
 * Verify credentials against the bank and, only if they work, store them. A
 * credential already known to be bad is never persisted. Never echoes the secret.
 * `sessionOnly`, and checked BEFORE the bank is contacted; see the header.
 */
export const connectSource = Object.assign(
  async (
    ctx: Ctx, input: { sourceId: string; credentials: Record<string, string> }, options: RunOptions = {},
  ): Promise<{ sourceId: string; detail: string }> => {
    if (ctx.actor.kind !== "SESSION" && ctx.actor.kind !== "SYSTEM") {
      throw new PermissionDenied("connectSource can only be done from a signed-in session.");
    }
    assertMay(ctx, "connectSource", "khipu.sources.write");
    const adapter = apiAdapter(input.sourceId);

    const creds: Record<string, string> = {};
    for (const f of adapter.credentialFields) {
      const v = String(input.credentials[f.key] ?? "").trim();
      if (f.required && !v) throw new OperationRefused(`${f.label} is required.`);
      if (v) creds[f.key] = v;
    }

    const test = await adapter.test(creds);
    if (!test.ok) throw new OperationRefused(`Could not connect: ${test.error}`);

    await saveConnection(ctx, { sourceId: input.sourceId, credentials: creds, detail: test.detail }, {
      dryRun: options.dryRun,
    });
    return { sourceId: input.sourceId, detail: test.detail };
  },
  { operationName: "connectSource", permission: "khipu.sources.write" as const, kind: "write" as const, sessionOnly: true },
);

/* ------------------------- the one-shot pull (scripts) ---------------------- */

/** Every adapter Khipu has, for a command line that lists them. Not the Connections: those are `listConnections`. */
export const listSourceAdapters = defineOperation({
  name: "listSourceAdapters",
  permission: "khipu.sources.read",
  kind: "read",
  run: async (_ctx: Ctx, _input: void): Promise<Array<{ id: string; kind: string; name: string }>> =>
    ADAPTERS.map((a) => ({ id: a.id, kind: a.kind, name: a.name })),
});

/**
 * File what an adapter already fetched, and nothing else. The write half of
 * `pullSourceNow`, split from it for the reason `connectSource` splits from
 * `saveConnection`: the network call stays out of the transaction, because a
 * full Trading 212 walk is minutes and a transaction around it would block
 * every other writer for as long.
 */
export const ingestFetched = defineOperation<
  { sourceId: string; result: FetchResult; since?: string }, ImportSummary
>({
  name: "ingestFetched",
  permission: "khipu.sources.write",
  kind: "write",
  target: (i) => `source:${i.sourceId}`,
  run: async (ctx, input) => ingest(ctx.scope, input.sourceId, input.result, { since: input.since }),
});

export type PullNowOutcome = {
  adapter: string;
  fetched: { accounts: number; transactions: number; holdings: number };
  summary: ImportSummary;
};

/**
 * Fetch from one API Source and file it, in the caller's own time and process:
 * what `npm run import` and `npm run backfill` do. Not a job, because a terminal
 * is the thing waiting, and not an Operation, because the fetch must not sit
 * inside a transaction. `since` undefined walks the whole history.
 *
 * `fallbackCredentials` is for a command line with an environment variable to
 * fall back on when nothing is stored; a stored Connection always wins. A source
 * that is not connected is a refusal, not a crash.
 */
export async function pullSourceNow(
  ctx: Ctx,
  input: { sourceId: string; since?: string; fallbackCredentials?: Record<string, string> },
  options: RunOptions = {},
): Promise<PullNowOutcome> {
  assertMay(ctx, "pullSourceNow", "khipu.sources.write");
  const adapter = apiAdapterOrNull(input.sourceId);
  if (!adapter) throw new OperationRefused(`No API adapter "${input.sourceId}".`);
  const creds = (await getCredentials(ctx.scope, input.sourceId)) ?? input.fallbackCredentials ?? null;
  if (!creds) throw new OperationRefused(`${adapter.name} is not connected.`);

  const result = await adapter.fetch(creds, { since: input.since });
  const summary = await ingestFetched(
    ctx, { sourceId: input.sourceId, result, since: input.since }, options,
  );
  return {
    adapter: adapter.name,
    fetched: {
      accounts: result.accounts.length, transactions: result.transactions.length,
      holdings: result.holdings.length,
    },
    summary,
  };
}
