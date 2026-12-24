/* ---------------------------------------------------------------------------
   THE MODEL SIDE OF PROPOSING WORK EXPENSES (#62, ADR-0037, ADR-0031): the facts the
   pack's prompt is filled from, how a batch of purchases is shown, and the one call.
   No Transaction is read and nothing is written here; `src/services/
   work-expense-proposals.ts` decides what is sent and what becomes a proposal.

   A MODEL PROPOSES, IT NEVER DECIDES. The schema is closed: a Transaction id, a Form
   line key and an item kind key, each an enum of what the pack declares, and one
   sentence. There is no field for an amount, a share, a life or a deduction, so a
   figure has nowhere to arrive from (AGENTS.md: arithmetic is never done by a model).
   The caller re-checks every answer against the batch and the lists regardless:
   strict output is a request to the provider, not a guarantee.

   A PURCHASE IS ONE JSON LINE. A merchant string comes from a bank and is
   attacker-shaped data; `JSON.stringify` escapes its newlines and quotes, so it cannot
   end its own line and begin a fake one. It is capped in length for the same reason a
   prompt is: a 5,000-character description is a cost, not information.

   THE OCCUPATION IS THE ONE FREE-TEXT FACT, and it is the reader's own word about
   themselves, not an instruction. It is flattened to one short line before it is placed
   (a `{{x}}` in it is not re-expanded: `prompt-template.ts` fills in one pass).
--------------------------------------------------------------------------- */

import { chatJson } from "./client";
import { definePromptTemplate, type PromptTemplate, type PromptValues, type RunCall } from "./prompt-template";
import type { WorkExpenseCandidate } from "@/domain/reporting";
import type { FormLine, WorkExpensePrompt, WorkItemKind } from "@/lib/tax/types";

/** The longest merchant or description sent, in characters. Longer is cut, never summarised. */
const FIELD_MAX = 120;
/** The longest occupation placed in the prompt; the settings field allows the same. */
const OCCUPATION_MAX = 120;
/**
 * The token budget of one batch's answer. A reasoning model spent a smaller one entirely on thinking
 * in the classification task (`CLASSIFICATION_BATCH`); a batch of ~200 names few candidates, each a short line.
 */
const BATCH_MAX_TOKENS = 8000;

export type WorkExpenseProposal = { transactionId: number; formLine: string; itemKind: string; basis: string };

const oneLine = (s: string, max: number) => s.replace(/\s+/g, " ").trim().slice(0, max);

export function workExpenseTemplate(prompt: WorkExpensePrompt): PromptTemplate {
  return definePromptTemplate({ name: "work-expenses", prefix: prompt.prefix, tail: prompt.tail });
}

/** The prefix's variables, from facts the code holds. `limit` is already worded ("800 EUR", or that none is declared). */
export function workExpenseFacts(f: {
  country: string; year: number; currency: string; limit: string;
  kinds: WorkItemKind[]; lines: Array<Pick<FormLine, "key" | "plain">>; occupation: string;
}): PromptValues {
  return {
    country: f.country,
    taxYear: String(f.year),
    currency: f.currency,
    limit: f.limit,
    itemKinds: f.kinds.map((k) => `- ${k.key}: ${k.label} (${k.hint})`).join("\n"),
    formLines: f.lines.map((l) => `- ${l.key}: ${l.plain}`).join("\n"),
    occupation: oneLine(f.occupation, OCCUPATION_MAX),
  };
}

/** What a model is shown of one purchase: merchant, description, amount, date and Category, and the id it answers with. */
export function showPurchase(c: WorkExpenseCandidate): string {
  return JSON.stringify({
    id: c.id,
    date: c.date,
    merchant: c.merchant === null ? null : oneLine(c.merchant, FIELD_MAX),
    description: oneLine(c.description, FIELD_MAX),
    /* What was paid, positive: a purchase is stored negative and the model is not asked to reason about a sign. */
    amount: Math.abs(c.amount),
    currency: c.currency,
    category: c.category === null ? null : oneLine(c.category, FIELD_MAX),
  });
}

export async function proposeWorkExpenseBatch(opts: {
  apiKey: string;
  models: string[];
  call: RunCall;
  /** The pack's keys: the only values the model may answer with. */
  itemKinds: string[];
  formLines: string[];
}) {
  const schema = {
    name: "work_expense_proposals",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["proposals"],
      properties: {
        proposals: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["transactionId", "formLine", "itemKind", "basis"],
            properties: {
              transactionId: { type: "integer", description: "Exactly the id shown for the purchase" },
              formLine: { type: "string", enum: opts.formLines },
              itemKind: { type: "string", enum: opts.itemKinds },
              basis: { type: "string", description: "One sentence on why it fits the occupation" },
            },
          },
        },
      },
    },
  };
  const r = await chatJson<{ proposals: WorkExpenseProposal[] }>({
    apiKey: opts.apiKey, models: opts.models, ...opts.call, schema, temperature: 0, maxTokens: BATCH_MAX_TOKENS,
  });
  return {
    proposals: r.data.proposals ?? [],
    model: r.model, promptTokens: r.promptTokens, completionTokens: r.completionTokens, costUsd: r.costUsd,
    cachedTokens: r.cachedTokens, cacheWriteTokens: r.cacheWriteTokens,
  };
}
