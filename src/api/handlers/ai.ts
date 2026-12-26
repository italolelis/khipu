/* ---------------------------------------------------------------------------
   KHIPU'S AI OVER HTTP (khipu-private#250). What is left after #178 removed the rule,
   category and structure suggestions, their acceptances and the model's sorting: the
   model settings, after #179 removed the snapshot previews and the budget plan; #180
   removes the rest.
--------------------------------------------------------------------------- */
import {
  availableModels as availableModelsOp, getAiModels as getAiModelsOp, saveAiModels as saveAiModelsOp,
} from "@/services/ai";
import { need, type Handler } from "../handler-types";
import { writeCall } from "./writes";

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

