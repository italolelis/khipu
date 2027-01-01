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

   A SYNC STARTS ONLY BECAUSE THE READER ASKED (ADR-0017). The page-load trigger
   for Sources and the cadence logic behind it are gone: every caller of `requestSync` is a person pressing
   Sync (Sources' heading, a Source's card, the first-sync step) or an agent calling
   `POST /syncs` with the owner's token. Nothing in this file chooses a Source on
   the app's own behalf.
   Freshness is shown, not enforced: each Connection's `lastSyncedAt` is on its
   card, and the baseline names a Source that has gone quiet.

   PRICES FOLLOW THE SOURCES, WHEN ASKED (`withPrices`, Sources' own button). An
   import reads each position's carried value and then replaces the positions, so a
   revaluation landing between the two is overwritten by the value it replaced.
   After every pull has settled the positions are the ones just written, and those
   are the ones priced. The API does not ask: prices are `POST /price-refreshes`,
   with their own Permission, and a token that may sync must not thereby be able to
   revalue the portfolio.

   STORING CREDENTIALS IS `sessionOnly` (ADR-0010): credentials handed to an agent
   pass through a model's context. The one token let in is an App Session's (ADR-0045),
   where the reader types them into the app. `connectSource` refuses any other BEFORE
   it contacts the bank, because a stolen token that could only "test" credentials
   would still be a way to probe one.

   A KEY IS WRITTEN TO THE SEALED CONNECTION AND NOWHERE ELSE. An adapter's error can
   quote it (`fetch` does, for a key pasted with a line break; a server may, sending the
   request back), and that text goes to the reader, the stored state and the log. So
   the only call to an adapter's `test` is `askBank`, which takes the key out again.

   NETWORK CALLS STAY OUT OF TRANSACTIONS. Testing a connection and connecting talk
   to a bank; holding a database transaction open across that would block every
   other writer for as long as the bank takes. So each does the call first and
   then records the outcome through a real Operation (`recordConnectionTest`,
   `saveConnection`), which carries the audit row and `dry_run`.
--------------------------------------------------------------------------- */
import { holdingSecurityIds } from "@/lib/prices/sync";
import { pullSource } from "@/lib/sources/run";
import { pullBank } from "@/lib/sources/bank-run";
import { compareBank, isComparing } from "@/lib/sources/bank-compare";
import { institutionLabel } from "@/lib/sources/registry";
import { consentInForce } from "@/domain/aggregator";
import { AGGREGATOR_ROUTE, CONNECTION_STATES, isRetired, type ConnectionState, type Route } from "@/domain/connections";
import type { PsuHeaders } from "@/lib/aggregators/types";
import { ADAPTERS, getAdapter } from "@/lib/sources/registry";
import { ingest, type ImportSummary } from "@/lib/sources/importer";
import {
  CredentialsUnreadableError, deleteConnection, getCredentials, hasCredentials, saveCredentials, sessionSink, setStatus,
} from "@/lib/sources/credentials";
import {
  isApiAdapter, SESSION_KEY, type CredentialField, type Credentials, type FetchResult, type SessionSink, type TestResult,
} from "@/lib/sources/types";
import type { Scope } from "@/lib/scope";
import {
  assertMay, defineOperation, OperationNotFound, OperationRefused, PermissionDenied, assertSession,
  type Ctx, type RunOptions,
} from "./operation";
import { defineJobOperation, JobBusy, requestPriceRefresh, type JobView } from "./jobs";

export { JobBusy };

/* ------------------------------- the views -------------------------------- */

/* THE DOMAIN'S FOUR STATES, NOT A COPY (#82). `expired` is a Consent that ended on
   its date or was withdrawn at the bank: an arrangement ending, which only the
   reader can renew, and never a fault. Only an `aggregator` Connection reaches it
   today; an `api` one cannot, but a list that named three would read a fourth as
   `error` and call an ended Consent broken. */
export { CONNECTION_STATES, type ConnectionState };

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

/**
 * A RETIRED API ROUTE IS NOT TESTED, RE-KEYED OR DISCONNECTED (#86). It never fetches again, so a test would
 * answer a question nobody asks; a new key would make a retired Route look live; and disconnecting would
 * delete the row that carries the reminder to revoke the key at the bank (`lib/sources/bank-switch.ts`).
 */
async function refuseIfRetired(scope: Scope, sourceId: string): Promise<void> {
  if (isRetired((await scope.store.connections.find(sourceId, "api")) ?? {})) {
    throw new OperationRefused("This bank's API route is retired; it is read through the bank connection now. Its rows are kept.");
  }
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

/** `adapter.test`, with every secret in `creds` taken out of whatever it says or throws. See the header. */
async function askBank(adapter: ApiAdapter, creds: Credentials, session: SessionSink): Promise<TestResult> {
  const secrets = adapter.credentialFields.filter((f) => f.type === "secret").map((f) => creds[f.key]).filter(Boolean);
  const clean = (text: string) => secrets.reduce((t, secret) => t.replaceAll(secret, "[hidden]"), text);
  let verdict: TestResult;
  try {
    verdict = await adapter.test(creds, session);
  } catch (e) {
    /* A NEW ERROR, WITH NO `cause`: a logger prints the original's message and stack through one. */
    throw new Error(`${adapter.name} could not be tested: ${clean(e instanceof Error ? e.message : String(e))}`);
  }
  return verdict.ok ? { ok: true, detail: clean(verdict.detail) } : { ok: false, error: clean(verdict.error) };
}

/* -------------------------------- the read --------------------------------- */

export const listConnections = defineOperation({
  name: "listConnections",
  permission: "khipu.sources.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<ConnectionView[]> =>
    (await ctx.scope.store.connections.list()).flatMap((row) => {
      const a = isRetired(row) ? null : apiAdapterOrNull(row.sourceId);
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
  await refuseIfRetired(ctx.scope, input.sourceId);
  let creds;
  try { creds = await getCredentials(ctx.scope, input.sourceId); }
  catch (e) {
    if (e instanceof CredentialsUnreadableError) throw new OperationRefused(e.message);
    throw e;
  }
  if (!creds) throw new OperationNotFound("This source is not connected.");

  const verdict = await askBank(adapter, creds, sessionSink(ctx.scope, input.sourceId, creds));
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
  /**
   * Which Connection to pull (#82). Absent: the Source's `api` Connection when it has
   * stored credentials, else its `aggregator` one. bunq holding both always syncs
   * through `api`, whichever is named, and the bank connection is compared after it
   * (#85), until the switch (#86) retires the API Route: then it syncs through `aggregator`.
   */
  route?: Route;
  /**
   * The reader's own request headers, forwarded to the bank on the `aggregator`
   * route so a bank sees the reader present (ADR-0017, story 37). Only a person's
   * request carries them: a job never sees the request, so the adapter that did
   * (a server action, the consent callback, `POST /syncs`) puts them here.
   */
  psu?: PsuHeaders;
};

/** Which Connection a sync pulls, or a refusal naming why none can be. Runs inside the claim. */
async function syncRoute(scope: Scope, i: SyncRequest): Promise<Route> {
  const viaApi = apiAdapterOrNull(i.sourceId) !== null;
  /* A RETIRED API ROUTE NEVER FETCHES AGAIN (#86): its Connection stays, and its rows, but the bank is read
     through the bank connection from the switch day on. Asking for the old Route by name is refused rather
     than quietly answered by the other, so the caller learns the Route is gone. */
  const retired = viaApi && isRetired((await scope.store.connections.find(i.sourceId, "api")) ?? {});
  if (retired && i.route === "api") {
    throw new OperationRefused("This bank's API route is retired; it syncs through the bank connection now.");
  }
  /* A COMPARING SOURCE IS IMPORTED THROUGH ITS API ROUTE, WHICHEVER ROUTE THE CALLER NAMED (#85). While
     bunq holds both Connections the Aggregator imports nothing: it is checked beside the API Route, after
     it, and two Routes writing the same bank is the double count ADR-0015 exists to prevent. So "sync the
     bank connection" (the consent callback's first pull, a button, an API call) is the API pull and the
     comparison. Only with stored credentials: without them there is no API Route to import through. */
  if (viaApi && (await isComparing(scope, i.sourceId)) && (await hasCredentials(scope, i.sourceId))) return "api";
  if (!retired && (i.route === "api" || (i.route === undefined && viaApi && (await hasCredentials(scope, i.sourceId))))) {
    apiAdapter(i.sourceId);
    if (!(await hasCredentials(scope, i.sourceId))) throw new OperationRefused("This source is not connected.");
    return "api";
  }
  const connection = await scope.store.connections.find(i.sourceId, AGGREGATOR_ROUTE);
  if (!connection) {
    if (i.route === undefined && !viaApi) throw new OperationNotFound("No such source.");
    throw new OperationRefused("This source is not connected.");
  }
  const consent = await scope.store.aggregator.consent(i.sourceId);
  if (!consent) {
    throw new OperationRefused("This bank has no permission to read it yet. Connect it again from Settings.");
  }
  if (!consentInForce(consent, Math.floor(Date.now() / 1000))) {
    throw new OperationRefused("Your permission at this bank has ended. Renew it from Settings to sync again.");
  }
  return AGGREGATOR_ROUTE;
}

/** What a sync's job is called: the adapter, else the bank's stored name, else the key. */
const syncName = (i: SyncRequest): string => institutionLabel(i.sourceId);

export const requestSync = defineJobOperation<SyncRequest>({
  name: "requestSync",
  permission: "khipu.sources.write",
  jobKind: "sync",
  /* THE SOURCE, WHICHEVER ROUTE: single flight is per bank, so bunq's two
     Connections never pull at once and the importer never files one Source twice
     in parallel. */
  jobTarget: (i) => i.sourceId,
  /* NOT THE READER'S HEADERS: a phone that retries from another network is asking for the same sync. */
  fingerprint: ({ psu: _psu, ...asked }) => asked,
  phase: (i) => `Contacting ${syncName(i)}…`,
  workingPhase: (i) => `Fetching from ${syncName(i)}…`,
  precheck: async (scope, i) => {
    if (i.range !== undefined && !(SYNC_RANGES as readonly string[]).includes(i.range)) {
      throw new OperationRefused(`range must be one of ${SYNC_RANGES.join(", ")}.`);
    }
    await syncRoute(scope, i);
  },
  work: async (scope, beat, i) => {
    const since = sinceFor(i.range ?? "recent");
    /* Resolved again rather than carried: `work` runs after the claim committed,
       and the precheck's answer is the same read of the same rows. */
    const route = await syncRoute(scope, i);
    let out = route === AGGREGATOR_ROUTE
      ? await pullBank(scope, i.sourceId, since, beat, i.psu)
      : await pullSource(scope, i.sourceId, since, beat);
    /* THEN THE COMPARISON, once the API Route has filed its rows (#85). It imports nothing and cannot fail
       the sync: its own failure is a sentence on the outcome, as `compareBank` argues. */
    if (route === "api" && (await isComparing(scope, i.sourceId))) {
      const compared = await compareBank(scope, i.sourceId, since, beat, i.psu);
      out = { ...out, message: `${out.message} · ${compared.sentence}` };
    }
    return out;
  },
});

export type SyncAllOutcome = {
  jobs: JobView[];
  /** Sources already syncing, left alone. */
  skipped: string[];
  /** What happened to market prices: only ever anything but `none` when asked for with `withPrices`. */
  prices: "none" | "after-sources" | "started" | "already-running";
  /** Sources refused before their sync started, by id. Only filled when asked for with `tolerateRefusals`. */
  refused?: string[];
};

/**
 * Sync every connected Source, one job each. See the header for why this is a
 * loop and not an Operation. Nothing connected is a refusal, and so is every
 * Source already running (`JobBusy`: poll the jobs you have).
 */
export async function requestSyncAll(
  ctx: Ctx,
  input: {
    range?: SyncRange; withPrices?: boolean; psu?: PsuHeaders;
    /**
     * A Source refused before its sync starts (an ended consent, credentials gone) is
     * collected in `refused` and the loop goes on, instead of the refusal ending the call.
     * FOR A WRAP (#153), which must sync every other Source and name the refused one. The
     * Sync button and `POST /syncs` leave it off: their caller is told about the refusal
     * as it always has been.
     */
    tolerateRefusals?: boolean;
  },
  options: RunOptions = {},
): Promise<SyncAllOutcome> {
  assertMay(ctx, "requestSyncAll", "khipu.sources.write");
  /* Every connected bank on either route, ONE CLAIM PER SOURCE: a bank connected
     both ways (bunq during its comparison) is pulled through `api`, its default. */
  const connected: Array<{ sourceId: string; route: Route }> = [];
  for (const c of await ctx.scope.store.connections.listAll()) {
    if (c.status !== "connected" || connected.some((x) => x.sourceId === c.sourceId)) continue;
    /* A retired API Route is not pulled (#86): its bank connection, listed after it, is. */
    if (c.route === "api" && !isRetired(c) && apiAdapterOrNull(c.sourceId)) connected.push({ sourceId: c.sourceId, route: "api" });
    if (c.route === AGGREGATOR_ROUTE) connected.push({ sourceId: c.sourceId, route: AGGREGATOR_ROUTE });
  }
  const holds = input.withPrices === true && !options.dryRun
    && (await holdingSecurityIds(ctx.scope)).size > 0;

  if (!connected.length) {
    if (!holds) throw new OperationRefused("No data sources connected.");
    return { jobs: [], skipped: [], prices: await startPrices(ctx) };
  }

  const jobs: JobView[] = [];
  const skipped: string[] = [];
  const refused: string[] = [];
  const settled: Promise<void>[] = [];
  for (const c of connected) {
    const report: NonNullable<RunOptions["report"]> = {};
    try {
      jobs.push(await requestSync(ctx, {
        sourceId: c.sourceId, range: input.range, route: c.route,
        /* Forwarded on the `api` route too: a Source being compared reads the bank connection after it. */
        ...(input.psu ? { psu: input.psu } : {}),
      }, {
        dryRun: options.dryRun,
        /* One key per Source: the same key on every claim would be the same key
           with a different request, which is exactly what a key refuses. */
        idempotencyKey: options.idempotencyKey === undefined ? undefined : `${options.idempotencyKey}:${c.sourceId}`,
        report,
      }));
      if (report.settled) settled.push(report.settled);
    } catch (e) {
      if (input.tolerateRefusals && e instanceof OperationRefused) {
        refused.push(c.sourceId);
        continue;
      }
      if (!(e instanceof JobBusy)) throw e;
      skipped.push(c.sourceId);
    }
  }

  /* HANDED BACK, NEVER AWAITED HERE, for a caller that must act once every pull it
     started has ended, however each ended: a Wrap computes its facts after (#153). */
  if (options.report) options.report.settled = Promise.allSettled(settled).then(() => undefined);

  const said = input.tolerateRefusals ? { refused } : {};
  if (!jobs.length && !holds && skipped.length) {
    throw new JobBusy(`Already syncing ${skipped.join(", ")}.`);
  }
  if (!holds) return { jobs, skipped, prices: "none", ...said };
  if (!jobs.length) return { jobs, skipped, prices: await startPrices(ctx), ...said };

  /* NOT AWAITED: the reply does not wait for a pull. */
  void Promise.allSettled(settled).then(() => startPrices(ctx));
  return { jobs, skipped, prices: "after-sources", ...said };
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
    await refuseIfRetired(ctx.scope, input.sourceId);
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
  ): Promise<ConnectionView> => {
    await refuseIfRetired(ctx.scope, input.sourceId);
    await saveCredentials(ctx.scope, input.sourceId, input.credentials);
    await setStatus(ctx.scope, input.sourceId, "connected", input.detail, true);
    return viewOf(ctx.scope, input.sourceId);
  },
});

/**
 * Verify credentials against the bank and, only if they work, store them. A
 * credential already known to be bad is never persisted. Never echoes the secret.
 * `sessionOnly`, and checked BEFORE the bank is contacted; see the header.
 *
 * AN IDEMPOTENCY KEY IS NOT PASSED ON: its record would keep a fingerprint of the
 * credentials, and there is nothing to protect. The same call again tests the same key
 * and stores it over itself.
 */
export const connectSource = Object.assign(
  async (
    ctx: Ctx, input: { sourceId: string; credentials: Record<string, string> }, options: RunOptions = {},
  ): Promise<{ sourceId: string; detail: string; connection: ConnectionView }> => {
    assertSession(ctx.actor, "connectSource");
    assertMay(ctx, "connectSource", "khipu.sources.write");
    const adapter = apiAdapter(input.sourceId);

    const creds: Record<string, string> = {};
    for (const f of adapter.credentialFields) {
      const v = String(input.credentials[f.key] ?? "").trim();
      if (f.required && !v) throw new OperationRefused(`${f.label} is required.`);
      /* An unknown value would fall through to the adapter's default: `Demo` read as live. */
      if (v && f.options && !f.options.includes(v)) {
        throw new OperationRefused(`${f.label} must be one of ${f.options.join(", ")}.`);
      }
      if (v) creds[f.key] = v;
    }

    /* NOTHING IS STORED YET, so the session state the test earns is carried into the envelope that is
       sealed below, with the key it was opened with. A key that fails is never saved, and its half-built
       registration dies with this call instead of replacing anyone's. */
    let session: string | undefined;
    const test = await askBank(adapter, creds, { save: async (state) => { session = state; } });
    if (!test.ok) throw new OperationRefused(`Could not connect: ${test.error}`);
    if (session) creds[SESSION_KEY] = session;

    const connection = await saveConnection(ctx, { sourceId: input.sourceId, credentials: creds, detail: test.detail }, {
      dryRun: options.dryRun,
    });
    return { sourceId: input.sourceId, detail: test.detail, connection };
  },
  { operationName: "connectSource", permission: "khipu.sources.write" as const, kind: "write" as const, sessionOnly: true },
);

/* ------------------------- the one-shot pull (scripts) ---------------------- */

/** A Source a reader connects with a key, and the fields its form asks for (#206). */
export type ConnectableSource = { id: string; name: string; fields: CredentialField[] };

/**
 * The adapter registry read back, for every form that connects a Source: the web's card
 * (`getSettings`) and an app's. One list, so a new Source or field reaches both.
 */
export const listSources = defineOperation({
  name: "listSources",
  permission: "khipu.sources.read",
  kind: "read",
  run: async (_ctx: Ctx, _input: void): Promise<ConnectableSource[]> =>
    ADAPTERS.filter(isApiAdapter).map((a) => ({ id: a.id, name: a.name, fields: a.credentialFields })),
});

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

  const result = await adapter.fetch(
    creds, { since: input.since },
    sessionSink(ctx.scope, input.sourceId, creds),
  );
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
