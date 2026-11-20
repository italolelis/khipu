/* ---------------------------------------------------------------------------
   JOBS OVER HTTP, AND THE 202 THAT EVERY LATER SLOW OPERATION COPIES (khipu-private#247).

   A SLOW OPERATION'S HANDLER IS THIS SHAPE:

     const w = writeCall({ query, headers });
     const job = await requestX(need(ctx), input, w.options);   // claims the job
     return acceptedJob(request, w, job);

   and a `JobBusy` out of the Operation is `already-running` (409), mapped once in
   the dispatcher, not a 500 and not the generic 422: a client that sees it knows to poll the job it already has
   rather than to fix its request. The Operation, not the handler, starts the work
   and starts none on a dry run or a replay (src/services/jobs.ts).

   THE LINKS ARE PATHS ON THE HOST THE REQUEST CAME TO: the router's base path
   (`/api`) plus `/jobs` (`apiBaseOf`, recorded by the dispatcher). There is no list
   of resource names to keep in step with the spec.

   A RESULT'S SHAPE IS THE JOB KIND'S. Services keep camelCase; the wire is
   snake_case (ADR-0009), converted here, structurally, so a later kind's result
   needs a schema in the spec and no code here.
--------------------------------------------------------------------------- */
import {
  dismissJob as dismissJobOp, getJob as getJobOp, getJobResult as getJobResultOp,
  listJobs as listJobsOp, requestPriceRefresh as requestPriceRefreshOp, type JobView,
} from "@/services/jobs";
import { apiBaseOf } from "../dispatch";
import { adviceResultToWire } from "./advice";
import { need, type Handler } from "../handler-types";
import { writeCall, type WriteCall, deleted } from "./writes";
import type { components } from "../generated/openapi";

type WireJob = components["schemas"]["Job"];

/** Where jobs are read: `/jobs` under the API's base path (`/api`), as the router that served the request knows it. */
export const jobsLocation = (request: Request): string => `${apiBaseOf(request)}/jobs`;

/** Where one job can be read: the `Location` of every operation that starts one. */
export const jobLocation = (request: Request, id: string): string =>
  `${jobsLocation(request)}/${encodeURIComponent(id)}`;

/**
 * THE `202` EVERY JOB-STARTING OPERATION ANSWERS WITH: the job (or jobs) as the body and
 * a `Location` at `/jobs/{id}`, or at `/jobs` when several started. Built once, and
 * `job-locations.test.ts` walks every 202 in the spec, so a handler that hand-built its
 * own cannot point somewhere else unnoticed. `JobBusy` is the dispatcher's to map.
 */
export function acceptedJob<B extends object = WireJob>(
  request: Request, w: WriteCall, job: JobView | readonly JobView[],
  body?: B,
): { status: 202; body: B & { dry_run?: true }; headers: Record<string, string> } {
  const one = Array.isArray(job) ? (job.length === 1 ? job[0]! : null) : (job as JobView);
  return {
    status: 202,
    body: { ...(body ?? (toWire(one!, request) as unknown as B)), ...w.marker() },
    headers: { location: one ? jobLocation(request, one.id) : jobsLocation(request), ...w.headers() },
  };
}

const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();

export function toWire(j: JobView, request: Request): WireJob {
  return {
    id: j.id, kind: j.kind, target: j.target, label: j.label, status: j.status,
    phase: j.phase, done: j.done, total: j.total, message: j.message,
    started_at: iso(j.startedAt),
    finished_at: j.finishedAt === null ? null : iso(j.finishedAt),
    result_href: j.hasResult ? `${jobLocation(request, j.id)}/result` : null,
  };
}

const snake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

function snakeKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(snakeKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [snake(k), snakeKeys(x)]));
  }
  return v;
}

export const listJobs: Handler<"listJobs"> = async ({ request, ctx, query }) => {
  const jobs = await listJobsOp(need(ctx), { limit: query.limit });
  return { status: 200, body: { items: jobs.map((j) => toWire(j, request)) } };
};

export const getJob: Handler<"getJob"> = async ({ request, ctx, path }) =>
  ({ status: 200, body: toWire(await getJobOp(need(ctx), { id: path.id }), request) });

export const getJobResult: Handler<"getJobResult"> = async ({ ctx, path }) => {
  const { kind, result } = await getJobResultOp(need(ctx), { id: path.id });
  /* An `advice` job's result is the advice, in the one wire shape `GET /advice` uses:
     its enum words and its instant are not what a structural rename would produce. */
  const wire = adviceResultToWire(kind, result) ?? snakeKeys(result);
  return { status: 200, body: wire as components["schemas"]["JobResult"] };
};

export const dismissJob: Handler<"dismissJob"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await dismissJobOp(need(ctx), { id: path.id }, w.options);
  return deleted(w, path.id, out);
};

export const requestPriceRefresh: Handler<"requestPriceRefresh"> = async ({ request, ctx, query, headers }) => {
  const w = writeCall({ query, headers });
  return acceptedJob(request, w, await requestPriceRefreshOp(need(ctx), undefined, w.options));
};
