/* ---------------------------------------------------------------------------
   KHIPU'S AI OVER HTTP (khipu-private#250). The three suggestions copy the `202` + `Location`
   shape of `requestPriceRefresh` (see jobs.ts): the Operation claims the job and
   starts the work after the claim commits, and `JobBusy` is `already-running`.
   Their RESULTS are read from `GET /jobs/{id}/result`, whose snake_case
   conversion is structural, so no mapping lives here for the proposals.

   ACCEPTANCES ARE EVENTS: `200` with counts and no `Location`, like a rule
   application. The wire names arrive as camelCase picks and proposals for the
   Service, which re-checks them rather than trusting what a client sends.
--------------------------------------------------------------------------- */
import {
  acceptCategorySuggestions as acceptCategoriesOp, acceptRuleProposals as acceptRulesOp,
  acceptStructureProposals as acceptStructureOp, availableModels as availableModelsOp,
  getAiModels as getAiModelsOp, previewPortfolioSnapshot as portfolioOp,
  previewSnapshot as snapshotOp, requestCategorySuggestions as requestCategoriesOp,
  requestRuleSuggestions as requestRulesOp, requestStructureSuggestions as requestStructureOp,
  saveAiModels as saveAiModelsOp, sortUncategorised as sortOp,
} from "@/services/ai";
import type { Operation } from "@/services/operation";
import type { JobView } from "@/services/jobs";
import { need, type Handler, type OperationId } from "../handler-types";
import { acceptedJob } from "./jobs";
import { writeCall } from "./writes";

/** The `202`. Built once because the three suggestions differ only in the Operation. */
export function starts<K extends OperationId>(op: Operation<void, JobView>): Handler<K> {
  return (async ({ request, ctx, query, headers }: Parameters<Handler<"requestRuleSuggestions">>[0]) => {
    const w = writeCall({ query, headers });
    return acceptedJob(request, w, await op(need(ctx), undefined, w.options));
  }) as unknown as Handler<K>;
}

export const requestRuleSuggestions = starts<"requestRuleSuggestions">(requestRulesOp);
export const requestCategorySuggestions = starts<"requestCategorySuggestions">(requestCategoriesOp);
export const requestStructureSuggestions = starts<"requestStructureSuggestions">(requestStructureOp);

export const acceptRuleProposals: Handler<"acceptRuleProposals"> = async ({ ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await acceptRulesOp(need(ctx), {
    proposals: body.proposals.map((p) => ({
      pattern: p.pattern, category: p.category, bucket: p.bucket, reasoning: p.reasoning ?? "",
    })),
  }, w.options);
  return {
    status: 200,
    body: {
      rules_added: out.rulesAdded, categories_created: out.categoriesCreated,
      recategorised: out.recategorised, ...w.marker(),
    },
    headers: w.headers(),
  };
};

export const acceptCategorySuggestions: Handler<"acceptCategorySuggestions"> = async ({ ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await acceptCategoriesOp(need(ctx), {
    picks: body.picks.map((p) => ({ merchant: p.merchant, categoryId: p.category_id })),
  }, w.options);
  return { status: 200, body: { filed: out.filed, ...w.marker() }, headers: w.headers() };
};

export const acceptStructureProposals: Handler<"acceptStructureProposals"> = async ({ ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await acceptStructureOp(need(ctx), { picks: body.picks }, w.options);
  return { status: 200, body: { ...out, ...w.marker() }, headers: w.headers() };
};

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

/** The model's sorting: `200` with what it wrote and what it held back. An event, so no `Location`. */
export const createUncategorisedSorting: Handler<"createUncategorisedSorting"> = async ({ ctx, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await sortOp(need(ctx), undefined, w.options);
  return {
    status: 200,
    body: {
      rules_written: out.rulesWritten, filed: out.filed,
      proposals: out.proposals.map((p) => ({
        pattern: p.pattern, category: p.category, confidence: p.confidence.toUpperCase() as "HIGH" | "MEDIUM" | "LOW",
        reasoning: p.reasoning, reason: p.reason,
      })),
      ...w.marker(),
    },
    headers: w.headers(),
  };
};
