/* ---------------------------------------------------------------------------
   `get_job` (khipu-private#272): where a background job stands, by the id a write tool returned.

   Nulls on the wire (`phase` once finished, `total` when unknown, `result_href` after
   the 24 hours a result is kept) are OMITTED, so an absent `result_href` means "no result
   to follow" and never reads as a figure that is missing.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { dropNulls } from "../compact.js";
import { defineTool, success } from "../tool.js";

export const Job = z.object({
  id: z.string(),
  kind: z.string(),
  target: z.string().optional(),
  label: z.string(),
  status: z.string(),
  phase: z.string().optional(),
  done: z.number(),
  total: z.number().optional(),
  message: z.string().optional(),
  started_at: z.string(),
  finished_at: z.string().optional(),
  result_href: z.string().optional(),
});

export const getJob = defineTool({
  name: "get_job",
  title: "Get job",
  description:
    "Where one background job stands (a price refresh, a sync, an import), by the id the tool that started it returned. While it runs, `phase` says what it is doing and "
    + "`done`/`total` its progress; when it finishes, `status` is done or failed and `message` says how it went. `result_href` is the API path of the job's result, "
    + "present for 24 hours after it finished and absent afterwards or when the job produced none. An id that is not the owner's is reported as not found. "
    + "Needs the khipu.jobs.read Permission.",
  permissions: ["khipu.jobs.read"],
  inputSchema: z.object({ id: z.string().min(1).describe("The job's id.") }),
  outputSchema: Job,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(args, api) {
    const r = await api.request<z.infer<typeof Job>>((c) => c.GET("/jobs/{id}", { params: { path: { id: args.id } } }));
    if (!r.ok) return r.result;
    const job = dropNulls(r.data);
    const parts = [`${job.label}: ${job.status}`];
    if (job.status === "running" && job.phase) parts.push(job.phase);
    if (job.message) parts.push(job.message);
    if (job.result_href) parts.push(`result at ${job.result_href}`);
    return success(job, `${parts.join("; ")}.`);
  },
});
