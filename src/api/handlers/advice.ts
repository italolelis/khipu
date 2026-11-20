/* ---------------------------------------------------------------------------
   ADVICE OVER HTTP (khipu-private#257). The refresh is the `202` + `Location` every slow
   Operation answers with (see jobs.ts); the read is the cached advice, or `404`
   when none exists, because an empty `200` would read as advice that found nothing.

   THE WIRE IS MAPPED BY HAND, NOT STRUCTURALLY, because three things in the
   Service's shape are not the wire's: the enum words are the model's phrases
   ("an hour") and the wire's are UPPER_SNAKE, a time is unix seconds and the wire's
   is an ISO instant, and the verdict list is optional on old rows and present on
   the wire. `adviceToWire` is also what `GET /jobs/{id}/result` uses for an
   `advice` job (jobs.ts), so a job's result and the read are one shape; that makes
   the two handler files import each other, which is safe because each uses the
   other only inside a function.
--------------------------------------------------------------------------- */
import {
  ADVICE_JOB_KIND, getAdvice as getAdviceOp, requestAdviceRefresh as refreshOp, type AdviceView,
} from "@/services/advice";
import { ApiProblem } from "../problem";
import { need, type Handler } from "../handler-types";
import { acceptedJob } from "./jobs";
import { writeCall } from "./writes";
import type { components } from "../generated/openapi";

type WireAdvice = components["schemas"]["Advice"];

/** `an hour` -> `AN_HOUR`, `this month` -> `THIS_MONTH`. */
const word = (v: string): string => v.toUpperCase().replace(/[ -]/g, "_");

export function adviceToWire(a: AdviceView): WireAdvice {
  const { advice } = a;
  return {
    advice: {
      headline: advice.headline,
      actions: advice.actions.map((x) => ({
        title: x.title, why: x.why, how: x.how, impact: x.impact,
        effort: word(x.effort), horizon: word(x.horizon), signals: x.signals ?? [],
      })),
      watch_out: advice.watchOut,
      ...(advice.portfolio ? {
        portfolio: {
          assessment: advice.portfolio.assessment,
          findings: advice.portfolio.findings.map((f) => ({
            title: f.title, severity: word(f.severity), observation: f.observation,
            implication: f.implication, suggestion: f.suggestion, based_on: f.basedOn,
          })),
          data_gaps: advice.portfolio.dataGaps,
        },
      } : {}),
    },
    verdicts: a.verdicts.map((v) => ({ ok: v.ok, severity: word(v.severity), reason: v.reason })),
    generated_at: new Date(a.generatedAt * 1000).toISOString(),
    model: a.model,
    cost_usd: a.costUsd,
    stale: a.stale,
  };
}

/** The wire form of a stored job result when the job is an advice refresh; `undefined` for any other kind. */
export function adviceResultToWire(kind: string, result: unknown): WireAdvice | undefined {
  return kind === ADVICE_JOB_KIND ? adviceToWire(result as AdviceView) : undefined;
}

export const getAdvice: Handler<"getAdvice"> = async ({ ctx }) => {
  const advice = await getAdviceOp(need(ctx), undefined);
  if (!advice) {
    throw new ApiProblem("not-found", "No advice has been generated yet. POST /advice-refreshes starts one.");
  }
  return { status: 200, body: adviceToWire(advice) };
};

export const requestAdviceRefresh: Handler<"requestAdviceRefresh"> = async ({ request, ctx, query, headers }) => {
  const w = writeCall({ query, headers });
  return acceptedJob(request, w, await refreshOp(need(ctx), undefined, w.options));
};
