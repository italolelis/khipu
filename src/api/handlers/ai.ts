/* ---------------------------------------------------------------------------
   KHIPU'S AI OVER HTTP (khipu-private#250). What is left after #178 removed the rule,
   category and structure suggestions, their acceptances and the model's sorting: the
   model settings and the snapshot previews, which #179 and #180 remove in turn.

   `starts` is the `202` + `Location` shape of `requestPriceRefresh` (see jobs.ts) for
   a model job: the Operation claims the job and starts the work after the claim
   commits, and `JobBusy` is `already-running`. The budget plan still uses it.
--------------------------------------------------------------------------- */
import {
  availableModels as availableModelsOp, getAiModels as getAiModelsOp,
  previewPortfolioSnapshot as portfolioOp, previewSnapshot as snapshotOp, saveAiModels as saveAiModelsOp,
} from "@/services/ai";
import type { Operation } from "@/services/operation";
import type { JobView } from "@/services/jobs";
import { need, type Handler, type OperationId } from "../handler-types";
import { acceptedJob } from "./jobs";
import { writeCall } from "./writes";

/** The `202` for a model job that takes no input. */
export function starts<K extends OperationId>(op: Operation<void, JobView>): Handler<K> {
  return (async ({ request, ctx, query, headers }: Parameters<Handler<"requestBudgetPlan">>[0]) => {
    const w = writeCall({ query, headers });
    return acceptedJob(request, w, await op(need(ctx), undefined, w.options));
  }) as unknown as Handler<K>;
}

export const availableModels: Handler<"availableModels"> = async ({ ctx }) => {
  const models = await availableModelsOp(need(ctx), undefined);
  return {
    status: 200,
    body: {
      items: models.map((m) => ({
        id: m.id, name: m.name, prompt_price: m.promptPrice, context_length: m.contextLength,
      })),
    },
  };
};

export const getAiModels: Handler<"getAiModels"> = async ({ ctx }) => {
  const m = await getAiModelsOp(need(ctx), undefined);
  return { status: 200, body: { categorise_models: m.categoriseModels, advise_models: m.adviseModels } };
};

export const saveAiModels: Handler<"saveAiModels"> = async ({ ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const m = await saveAiModelsOp(need(ctx), {
    categoriseModels: body.categorise_models, adviseModels: body.advise_models,
  }, w.options);
  return {
    status: 200,
    body: { categorise_models: m.categoriseModels, advise_models: m.adviseModels, ...w.marker() },
    headers: w.headers(),
  };
};

export const previewSnapshot: Handler<"previewSnapshot"> = async ({ ctx }) =>
  ({ status: 200, body: await snapshotOp(need(ctx), undefined) });

export const previewPortfolioSnapshot: Handler<"previewPortfolioSnapshot"> = async ({ ctx }) =>
  ({ status: 200, body: await portfolioOp(need(ctx), undefined) });
