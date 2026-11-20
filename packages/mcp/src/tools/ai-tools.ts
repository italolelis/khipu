/* ---------------------------------------------------------------------------
   THE AI TOOLS (khipu-private#275): `suggest_rules` and `suggest_categories` START a model job;
   `accept_rule_suggestions` and `accept_category_suggestions` COMMIT proposals from one.
   The model proposes and a person disposes (AGENTS.md): nothing a suggestion job
   produces is stored until an accept tool is confirmed.

   SUGGEST IS A JOB, NOT A PREVIEWED WRITE. It writes nothing but it bills the owner, so
   the API refuses a second while one runs (a retry cannot bill twice) and this names the
   running job. With no model connected the API answers 422 and starts no job; that is
   an isError whose text says what to connect. PERMISSIONS ARE THE API'S: ai.write to
   start, plus transactions.read and categories.read because the proposals carry
   merchant labels and category names. ANNOTATIONS: destructive FALSE, idempotent FALSE
   (each call starts, and bills, another job).

   ACCEPT USES `defineWriteTool`: the API's dry run does everything and rolls it back,
   so the preview carries the real counts. They need no ai.write (they call no model).
   accept_rule_suggestions   destructive TRUE: the rule sweep re-files past
                             transactions (a hand decision is never overwritten); it can
                             also create a Category. idempotent FALSE: a second accept
                             adds a second rule.
   accept_category_suggestions destructive FALSE: it files only transactions that have
                             no Category, so it overwrites nothing; idempotent TRUE: the
                             second call finds none left and files 0.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { dropNulls } from "../compact.js";
import { defineTool, success } from "../tool.js";
import { writeParams } from "../write-params.js";
import { defineWriteTool } from "../write.js";
import { Job } from "./job.js";
import { namedBusy } from "./job-tools.js";

type JobWire = z.infer<typeof Job>;

const SUGGEST_PERMISSIONS = ["khipu.ai.write", "khipu.transactions.read", "khipu.categories.read"] as const;

function suggestTool(o: { name: string; title: string; path: "/rule-suggestions" | "/category-suggestions"; kind: string; description: string; next: string }) {
  return defineTool({
    name: o.name,
    title: o.title,
    description: `${o.description} Returns the job at once; follow it with wait_for_job, whose result holds the proposals. The model only PROPOSES: nothing is stored until the owner accepts a proposal with ${o.next}. `
      + "It costs the owner model usage, so start one only when asked. Refused with an error when OpenRouter is not connected or there is nothing to work on, and while one is already running. "
      + "Needs the khipu.ai.write, khipu.transactions.read and khipu.categories.read Permissions.",
    permissions: [...SUGGEST_PERMISSIONS],
    inputSchema: z.object({}),
    outputSchema: z.object({ job: Job }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(_args, api) {
      const r = await api.request<JobWire>((c) => c.POST(o.path, { params: {} }));
      if (!r.ok) return namedBusy(api, r.result, (j) => j.kind === o.kind);
      const job = dropNulls(r.data);
      return success({ job }, `Started job ${job.id} (${job.label}). Follow it with wait_for_job (id ${job.id}); its result holds the proposals.`);
    },
  });
}

export const suggestRules = suggestTool({
  name: "suggest_rules", title: "Suggest categorisation rules", path: "/rule-suggestions", kind: "ai-rules",
  next: "accept_rule_suggestions",
  description: "Ask the model to propose rules that would file the uncategorised tail. Only merchant strings leave the machine, never amounts, dates or account names.",
});

export const suggestCategories = suggestTool({
  name: "suggest_categories", title: "Suggest categories for merchants", path: "/category-suggestions", kind: "ai-categories",
  next: "accept_category_suggestions",
  description: "Ask the model which existing Category each uncategorised merchant belongs in. The sign of every suggestion is checked in code, not trusted from the model.",
});

const RuleAcceptResult = z.object({
  rules_added: z.number().int(),
  categories_created: z.number().int().describe("Categories the rules created because they did not exist."),
  recategorised: z.number().int().describe("Transactions the sweep re-files (would re-file, on a preview)."),
});

export const acceptRuleSuggestions = defineWriteTool({
  name: "accept_rule_suggestions",
  title: "Accept suggested rules",
  description:
    "Create a rule for each proposal from a finished suggest_rules job (pass `pattern`, `category` and `bucket` exactly as the proposal has them) and re-run the ruleset over ALL history. "
    + "A Category that does not exist is created with the given bucket; one that does is never changed. A Category set by hand is never overwritten. The preview says how many rules, Categories and transactions it would touch. "
    + "Needs the khipu.rules.write and khipu.categories.write Permissions.",
  permissions: ["khipu.rules.write", "khipu.categories.write"],
  inputSchema: z.object({
    proposals: z.array(z.object({
      pattern: z.string().min(1).describe("As in the proposal: plain text or `/regex/i`."),
      category: z.string().min(1).describe("The Category's name, existing or new."),
      bucket: z.enum(["fixed", "invest", "variable", "income"]).describe("Names the Bucket only of a Category that does not exist yet."),
      reasoning: z.string().optional().describe("Stored on the rule's note, prefixed with AI."),
    })).min(1).max(200),
  }),
  resultSchema: RuleAcceptResult,
  annotations: { destructiveHint: true, idempotentHint: false },
  async send(args, api, w) {
    const r = await api.request<z.infer<typeof RuleAcceptResult>>((c) => c.POST("/rule-suggestion-acceptances", {
      params: writeParams(w), body: { proposals: args.proposals },
    }));
    if (!r.ok) return r;
    return { ok: true, data: { rules_added: r.data.rules_added, categories_created: r.data.categories_created, recategorised: r.data.recategorised } };
  },
  summarise: (r) =>
    `adds ${r.rules_added} rule(s), creates ${r.categories_created} Category(ies), and the sweep re-files ${r.recategorised} transaction(s).`,
});

const CategoryAcceptResult = z.object({ filed: z.number().int().describe("Uncategorised transactions filed (that would be filed, on a preview).") });

export const acceptCategorySuggestions = defineWriteTool({
  name: "accept_category_suggestions",
  title: "Accept suggested categories",
  description:
    "File every uncategorised Transaction of each merchant named under the Category chosen for it (pass `merchant` and `category_id` as the proposal has them), marked as set by hand so a later rule run cannot undo it. "
    + "Only transactions with no Category are touched. A Category that is not the owner's refuses the whole call. Needs the khipu.transactions.write Permission.",
  permissions: ["khipu.transactions.write"],
  inputSchema: z.object({
    picks: z.array(z.object({
      merchant: z.string().min(1),
      category_id: z.string().min(1),
    })).min(1).max(200),
  }),
  resultSchema: CategoryAcceptResult,
  annotations: { destructiveHint: false, idempotentHint: true },
  async send(args, api, w) {
    const r = await api.request<z.infer<typeof CategoryAcceptResult>>((c) => c.POST("/category-suggestion-acceptances", {
      params: writeParams(w), body: { picks: args.picks },
    }));
    if (!r.ok) return r;
    return { ok: true, data: { filed: r.data.filed } };
  },
  summarise: (r) => `files ${r.filed} uncategorised transaction(s) under the chosen Categories.`,
});
