/* ---------------------------------------------------------------------------
   TOOLS THAT START AND FOLLOW BACKGROUND WORK (khipu-private#275): `start_sync`, `refresh_prices`,
   `wait_for_job` and the two `suggest_*` tools in ai-tools.ts, which share `startJob`.

   STARTING A JOB IS NOT A PREVIEW-AND-CONFIRM WRITE. The API's own answer is already
   `202` and a job, and a duplicate is refused rather than queued, so the guard a
   confirmation gives (no accidental commit) is the API's `already-running` here. These
   are plain `defineTool`s. ANNOTATIONS, DECIDED: destructive FALSE (a sync only adds
   and refreshes rows; a price refresh only adds closes; a suggestion writes nothing),
   idempotent FALSE (each call starts another job and a suggestion bills the owner),
   readOnly FALSE.

   A DUPLICATE IS AN ERROR THAT NAMES THE RUNNING JOB. The API's 409 says "a sync of X
   is already running" and no id, so on a 409 this asks `GET /jobs` once for the running
   job of that kind and names it, so the agent follows it with `wait_for_job` instead of
   retrying. If the token cannot list jobs the error is still the API's, unchanged.

   `wait_for_job` POLLS `GET /jobs/{id}` and NEVER OUTLASTS ITS BOUND: `max_seconds`
   defaults to 20 and is clamped to 60, because an MCP client times a call out and a
   model that asked for ten minutes must not hold the connection that long. The clock
   and the wait are the Api's (`api.now`, `api.sleep`), so a test moves time instead of
   spending it. "Still running" is a state, not a failure.

   A FINISHED SUGGESTION JOB'S PROPOSALS ARE INLINED, because without them the agent has
   nothing to pass to `accept_*_suggestions` (no other tool reads a job's result). Only
   the two suggestion kinds are, and only when the job is done.
--------------------------------------------------------------------------- */
import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import type { Api } from "../api.js";
import { dropNulls } from "../compact.js";
import { failure } from "../errors.js";
import { defineTool, success } from "../tool.js";
import { Job } from "./job.js";

type JobWire = z.infer<typeof Job>;
type JobsWire = { items: (JobWire & { kind: string; target?: string | null })[] };

/** A refusal for a job that is already running, naming it when the token can list jobs. */
export async function namedBusy(
  api: Api, refused: CallToolResult, match: (job: JobsWire["items"][number]) => boolean,
): Promise<CallToolResult> {
  const first = refused.content[0];
  const text = first && first.type === "text" ? first.text : "";
  if (!/\(409 /.test(text)) return refused;
  const listed = await api.request<JobsWire>((c) => c.GET("/jobs", { params: { query: { limit: 50 } } }));
  const running = listed.ok ? listed.data.items.find((j) => j.status === "running" && match(j)) : undefined;
  if (!running) return refused;
  return failure(`${text}\nIt is job ${running.id}: do not start another. Follow it with wait_for_job (id ${running.id}).`);
}

const startedSummary = (job: JobWire) =>
  `Started job ${job.id} (${job.label}). Follow it with wait_for_job (id ${job.id}).`;

export const refreshPrices = defineTool({
  name: "refresh_prices",
  title: "Refresh market prices",
  description:
    "Start a refresh of share, fund, coin and exchange-rate prices. Returns the job at once; follow it with wait_for_job, whose result says how many positions were revalued. "
    + "Only one refresh runs at a time: while one does this is an error naming it. Needs the khipu.portfolio.write Permission.",
  permissions: ["khipu.portfolio.write"],
  inputSchema: z.object({}),
  outputSchema: z.object({ job: Job }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  async run(_args, api) {
    const r = await api.request<JobWire>((c) => c.POST("/price-refreshes", { params: {} }));
    if (!r.ok) return namedBusy(api, r.result, (j) => j.kind === "prices");
    const job = dropNulls(r.data);
    return success({ job }, startedSummary(job));
  },
});

export const startSync = defineTool({
  name: "start_sync",
  title: "Sync a source",
  description:
    "Start pulling transactions from one connected Source (`source_id`) or from every connected one (`all: true`); name exactly one. "
    + "`range` says how far back: RECENT (the last 90 days, the default), YTD, YEAR, or ALL (the whole history, which can take minutes). "
    + "Returns one job per Source started, and `skipped` lists Sources already syncing, which are left alone. Follow each job with wait_for_job. "
    + "A Source that is already syncing is an error naming its job. Market prices are not part of this; use refresh_prices. Needs the khipu.sources.write Permission.",
  permissions: ["khipu.sources.write"],
  inputSchema: z.object({
    source_id: z.string().min(1).optional().describe("The one Source to sync, such as `bunq`."),
    all: z.literal(true).optional().describe("Sync every connected Source. Give this or source_id, not both."),
    range: z.enum(["RECENT", "YTD", "YEAR", "ALL"]).optional().describe("How far back. Default RECENT."),
  }),
  outputSchema: z.object({
    jobs: z.array(Job).describe("The jobs that were started, one per Source."),
    skipped: z.array(z.string()).describe("Sources left alone because a sync of them was already running."),
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  async run(args, api) {
    if ((args.source_id === undefined) === (args.all === undefined)) {
      return failure("Name exactly one of source_id (one Source) and all (every connected Source), never both and never neither.");
    }
    const body = args.source_id !== undefined ? { source_id: args.source_id } : { all: true as const };
    const r = await api.request<{ items: JobWire[]; skipped: string[] }>((c) => c.POST("/syncs", {
      params: {},
      // The generated type makes the defaulted member required; RECENT is the API's own default.
      body: { ...body, range: args.range ?? "RECENT" },
    }));
    if (!r.ok) {
      const target = args.source_id;
      return namedBusy(api, r.result, (j) => j.kind === "sync" && (target === undefined || j.target === target));
    }
    const data = dropNulls(r.data);
    const ids = data.items.map((j) => j.id).join(", ");
    return success(
      { jobs: data.items, skipped: data.skipped },
      `Started ${data.items.length} sync job(s): ${ids}.${data.skipped.length ? ` Already syncing, left alone: ${data.skipped.join(", ")}.` : ""} Follow each with wait_for_job.`,
    );
  },
});

const MAX_WAIT_SECONDS = 60;
const DEFAULT_WAIT_SECONDS = 20;
/** Between two polls. A job moves in seconds; polling faster only spends the API's budget. */
const POLL_MS = 2000;

const Result = z.object({
  rule_proposals: z.array(z.object({
    pattern: z.string(), category: z.string(), bucket: z.string(), confidence: z.string(),
    reasoning: z.string(), matches: z.array(z.string()), verdict: z.unknown().optional(),
  })).optional().describe("From a suggest_rules job: pass the ones the owner wants to accept_rule_suggestions."),
  category_proposals: z.array(z.object({
    merchant: z.string(), category_id: z.string(), category_name: z.string(), bucket: z.string(),
    confidence: z.string(), reasoning: z.string(), count: z.number().int(),
  })).optional().describe("From a suggest_categories job: pass the ones the owner wants to accept_category_suggestions."),
  model: z.string().optional(),
  cost_usd: z.number().optional(),
  warnings: z.array(z.string()).optional(),
});

export const waitForJob = defineTool({
  name: "wait_for_job",
  title: "Wait for a job",
  description:
    "Wait for a background job (from start_sync, refresh_prices, suggest_rules, suggest_categories), by id, for at most `max_seconds` (default 20, never more than 60). "
    + "`state` is FINISHED (the job is done, failed or interrupted: read `job.status` and `job.message`) or STILL_RUNNING (the bound passed first: call again, or tell the owner). "
    + "A finished job's `job.result_href` is the API path of its result; for a suggestion job the proposals are included as `result`. Needs the khipu.jobs.read Permission.",
  permissions: ["khipu.jobs.read"],
  inputSchema: z.object({
    id: z.string().min(1).describe("The job's id."),
    max_seconds: z.number().optional().describe("How long to wait at most. Default 20, capped at 60."),
  }),
  outputSchema: z.object({
    state: z.enum(["FINISHED", "STILL_RUNNING"]),
    waited_seconds: z.number().describe("How long this call waited."),
    job: Job,
    result: Result.optional().describe("Present for a finished suggestion job whose result is still kept."),
  }),
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(args, api) {
    const bound = Math.min(MAX_WAIT_SECONDS, Math.max(1, Number.isFinite(args.max_seconds) ? args.max_seconds ?? DEFAULT_WAIT_SECONDS : DEFAULT_WAIT_SECONDS)) * 1000;
    const started = api.now();
    for (;;) {
      const r = await api.request<JobWire>((c) => c.GET("/jobs/{id}", { params: { path: { id: args.id } } }));
      if (!r.ok) return r.result;
      const job = dropNulls(r.data);
      const waited = Math.max(0, api.now() - started);
      const waitedSeconds = Math.round(waited / 100) / 10;
      if (job.status !== "running") {
        let result: z.infer<typeof Result> | undefined;
        if (job.status === "done" && job.result_href && (job.kind === "ai-rules" || job.kind === "ai-categories")) {
          const res = await api.request<unknown>((c) => c.GET("/jobs/{id}/result", { params: { path: { id: args.id } } }));
          if (res.ok) result = Result.parse(dropNulls(res.data));
        }
        const parts = [`${job.label}: ${job.status}`];
        if (job.message) parts.push(job.message);
        if (job.result_href) parts.push(`result at ${job.result_href}`);
        return success({ state: "FINISHED", waited_seconds: waitedSeconds, job, ...(result ? { result } : {}) }, `${parts.join("; ")}.`);
      }
      if (waited >= bound) {
        return success(
          { state: "STILL_RUNNING", waited_seconds: waitedSeconds, job },
          `${job.label} is still running${job.phase ? ` (${job.phase})` : ""} after ${waitedSeconds}s. Call wait_for_job again, or tell the owner it is in progress.`,
        );
      }
      await api.sleep(Math.min(POLL_MS, bound - waited));
    }
  },
});
