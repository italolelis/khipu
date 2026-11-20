/* ---------------------------------------------------------------------------
   `create_rule`: mirrors `POST /rules` (ADR-0012). The API adds the rule AND re-runs the
   whole ruleset over history, so the dry run is the valuable part: its answer says how
   many transactions the pattern WOULD re-file before anything is.

   ANNOTATIONS, DECIDED. destructive TRUE: the sweep re-files past transactions (a hand
   decision is never overwritten, but every other match changes category), and undoing it
   means deleting the rule and sweeping again. idempotent FALSE: a second call with the
   same arguments adds a second rule.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { categoryRef, CategoryRef, describeCategory } from "../figures.js";
import { defineWriteTool } from "../write.js";

const MATCH_FIELDS = ["DESCRIPTION", "DESCRIPTION_ONLY", "COUNTERPARTY_ONLY"] as const;

const Result = z.object({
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

export const createRule = defineWriteTool({
  name: "create_rule",
  title: "Create a categorisation rule",
  description:
    "Add a rule that files every matching Transaction under a Category, or marks it as an internal transfer, and re-runs the ruleset over ALL history. "
    + "The preview tells you how many existing transactions it would re-file; a Category set by hand is never overwritten. "
    + "The pattern is plain text matched without regard to case, or `/regular expression/flags`. Lowest `priority` wins and the first match stops the search. "
    + "Needs the khipu.rules.write Permission.",
  /* Only khipu.rules.write: it files matches under a Category that must already exist
     (`category_id`), so it never creates one and needs no categories Permission. */
  permissions: ["khipu.rules.write"],
  inputSchema: z.object({
    pattern: z.string().min(1).describe("Plain text (case-insensitive) or `/regex/flags`, e.g. `/netflix|spotify/i`."),
    match_field: z.enum(MATCH_FIELDS).optional().describe(
      "Where to look: DESCRIPTION (default, description and counterparty), DESCRIPTION_ONLY, or COUNTERPARTY_ONLY.",
    ),
    category_id: z.string().min(1).optional().describe("The Category to file matches under. Required unless marks_internal is true."),
    marks_internal: z.boolean().optional().describe("True to mark matches as internal transfers instead of filing them. Default false."),
    account_id: z.string().min(1).optional().describe("Narrow the rule to one account. Default: every account."),
    priority: z.number().int().optional().describe("Lowest number wins. Default 100."),
  }),
  resultSchema: Result,
  annotations: { destructiveHint: true, idempotentHint: false },
  async send(args, api, w) {
    const r = await api.request<Wire>((c) => c.POST("/rules", {
      params: {
        query: w.dryRun ? { dry_run: true } : {},
        header: w.idempotencyKey ? { "Idempotency-Key": w.idempotencyKey } : {},
      },
      // The generated type makes defaulted members required; these are the API's own defaults.
      body: {
        pattern: args.pattern,
        match_field: args.match_field ?? "DESCRIPTION",
        marks_internal: args.marks_internal ?? false,
        priority: args.priority ?? 100,
        ...(args.category_id !== undefined ? { category_id: args.category_id } : {}),
        ...(args.account_id !== undefined ? { account_id: args.account_id } : {}),
      },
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
