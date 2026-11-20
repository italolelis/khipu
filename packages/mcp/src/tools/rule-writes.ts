/* ---------------------------------------------------------------------------
   `update_rule`, `delete_rule`, `reapply_rules`: mirror `PATCH /rules/{id}`,
   `DELETE /rules/{id}` and `POST /rule-applications` (ADR-0012). Each re-runs the
   ruleset over ALL history, so each preview says how many transactions it would move.

   ANNOTATIONS, DECIDED.
   update_rule    destructive TRUE (the sweep re-files history); idempotent TRUE (the same
                  patch leaves the same rule and the same filing).
   delete_rule    destructive TRUE (the rule is gone and what it filed is released);
                  idempotent FALSE (a second call finds no rule and is refused).
   reapply_rules  destructive TRUE (re-files every drifted transaction; a hand decision
                  is never touched); idempotent TRUE (a second sweep finds nothing).
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { categoryRef, CategoryRef, describeCategory } from "../figures.js";
import { deletedResult, DeletedResult, describeEffects, writeParams } from "../write-params.js";
import { defineWriteTool } from "../write.js";

const MATCH_FIELDS = ["DESCRIPTION", "DESCRIPTION_ONLY", "COUNTERPARTY_ONLY"] as const;

const Rule = z.object({
  rule_id: z.number().int(),
  pattern: z.string(),
  match_field: z.string(),
  category: CategoryRef,
  marks_internal: z.boolean(),
  account_id: z.string().optional().describe("Present when the rule is narrowed to one account."),
  priority: z.number().int(),
  recategorised: z.number().int().describe("Transactions the sweep re-files (would re-file, on a preview)."),
  already_adrift: z.number().int().describe("How many of those the ruleset already owed before this change."),
});

type Wire = {
  id: number; pattern: string; match_field: string; category_id: string | null; marks_internal: boolean;
  account_id: string | null; priority: number; recategorised: number; already_adrift: number;
};

export const updateRule = defineWriteTool({
  name: "update_rule",
  permissions: ["khipu.rules.write"],
  title: "Change a categorisation rule",
  description:
    "Change a rule's pattern, match field, Category, internal-transfer flag, account or priority (send only what changes; `category_id` and `account_id` may be null to clear), and re-run the ruleset over ALL history. "
    + "The preview says how many existing transactions would be re-filed; a Category set by hand is never overwritten. Same arguments always leave the same state. "
    + "Needs the khipu.rules.write Permission.",
  inputSchema: z.object({
    rule_id: z.number().int().positive(),
    pattern: z.string().min(1).optional(),
    match_field: z.enum(MATCH_FIELDS).optional(),
    category_id: z.string().min(1).nullable().optional().describe("The Category to file under, or null for none."),
    marks_internal: z.boolean().optional(),
    account_id: z.string().min(1).nullable().optional().describe("Narrow to one account, or null for every account."),
    priority: z.number().int().optional().describe("Lowest number wins."),
  }),
  resultSchema: Rule,
  annotations: { destructiveHint: true, idempotentHint: true },
  async send(args, api, w) {
    const { rule_id, ...patch } = args;
    const body = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    const r = await api.request<Wire>((c) => c.PATCH("/rules/{id}", {
      params: { path: { id: rule_id }, ...writeParams(w) },
      headers: { "content-type": "application/merge-patch+json" },
      body,
    }));
    if (!r.ok) return r;
    const x = r.data;
    return {
      ok: true,
      data: {
        rule_id: x.id, pattern: x.pattern, match_field: x.match_field,
        category: categoryRef(x.category_id, x.marks_internal ? "it marks internal transfers" : "no category"),
        marks_internal: x.marks_internal,
        ...(x.account_id ? { account_id: x.account_id } : {}),
        priority: x.priority, recategorised: x.recategorised, already_adrift: x.already_adrift,
      },
    };
  },
  summarise: (r) =>
    `rule ${r.rule_id} "${r.pattern}" (${r.match_field}) ${r.marks_internal ? "marks internal transfers" : `files under ${describeCategory(r.category)}`}, priority ${r.priority}; `
    + `the sweep re-files ${r.recategorised} transaction(s), ${r.already_adrift} of which the ruleset already owed.`,
});

export const deleteRule = defineWriteTool({
  name: "delete_rule",
  permissions: ["khipu.rules.write"],
  title: "Delete a categorisation rule",
  description:
    "Delete a rule and re-run the ruleset, so the transactions it was filing are released or taken by a lower-priority rule. "
    + "The preview shows what the deletion would remove and its effects. A Category set by hand is untouched. "
    + "Needs the khipu.rules.write Permission.",
  inputSchema: z.object({ rule_id: z.number().int().positive() }),
  resultSchema: z.object({ deleted: DeletedResult }),
  annotations: { destructiveHint: true, idempotentHint: false },
  async send(args, api, w) {
    const r = await api.request<Parameters<typeof deletedResult>[0]>((c) => c.DELETE("/rules/{id}", {
      params: { path: { id: args.rule_id }, ...writeParams(w) },
    }));
    if (!r.ok) return r;
    return { ok: true, data: { deleted: deletedResult(r.data) } };
  },
  summarise: (r) => `rule ${r.deleted.id} is removed.${describeEffects(r.deleted)}`,
});

export const reapplyRules = defineWriteTool({
  name: "reapply_rules",
  permissions: ["khipu.rules.write"],
  title: "Re-apply the rules to history",
  description:
    "Run every rule over every transaction and re-file whatever has drifted. A Category set by hand is never touched. "
    + "The preview gives the count that would be re-filed. Needs the khipu.rules.write Permission.",
  inputSchema: z.object({}),
  resultSchema: z.object({ recategorised: z.number().int().describe("Transactions re-filed (would be, on a preview).") }),
  annotations: { destructiveHint: true, idempotentHint: true },
  async send(_args, api, w) {
    const r = await api.request<{ recategorised: number }>((c) => c.POST("/rule-applications", { params: writeParams(w) }));
    if (!r.ok) return r;
    return { ok: true, data: { recategorised: r.data.recategorised } };
  },
  summarise: (r) => `${r.recategorised} transaction(s) are re-filed by the rules.`,
});
