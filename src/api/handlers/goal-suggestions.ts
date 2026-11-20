/* ---------------------------------------------------------------------------
   SUGGESTED GOALS OVER HTTP (khipu-private#288). Starting one is the `202` + `Location` shape
   of every model-backed job (see `jobs.ts`); its RESULT is read from
   `GET /jobs/{id}/result`, whose snake_case conversion is structural, so no
   mapping lives here for it. The read maps by hand because it adds two fields.

   NONE YET IS A 404, NOT AN EMPTY SET: an empty body would read as "the model
   looked and proposed nothing", which is a claim.
--------------------------------------------------------------------------- */
import { getGoalSuggestions as readOp, suggestGoals as suggestOp } from "@/services/goal-suggestions";
import { ApiProblem } from "../problem";
import { need, type Handler } from "../handler-types";
import { acceptedJob } from "./jobs";
import { writeCall } from "./writes";

export const suggestGoals: Handler<"suggestGoals"> = async ({ request, ctx, query, headers }) => {
  const w = writeCall({ query, headers });
  return acceptedJob(request, w, await suggestOp(need(ctx), undefined, w.options));
};

export const getGoalSuggestions: Handler<"getGoalSuggestions"> = async ({ ctx }) => {
  const s = await readOp(need(ctx), undefined);
  if (!s) {
    throw new ApiProblem("not-found", "No Goals have been suggested yet. POST /goal-suggestions starts it.");
  }
  return {
    status: 200,
    body: {
      proposals: s.proposals, dropped: s.dropped, currency: s.currency, model: s.model,
      cost_usd: s.costUsd, generated_at: s.generatedAt, stale: s.stale,
    },
  };
};
