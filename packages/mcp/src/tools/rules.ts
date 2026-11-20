/* ---------------------------------------------------------------------------
   `list_rules` and `get_rule_drift` (khipu-private#272): the categorisation rules and how far history
   has drifted from them. Both are reads; nothing here re-files a transaction.

   A rule that marks an internal transfer has `category_id: null` on the wire. The key is
   omitted here and `marks_internal` says what it does instead, so an agent never reads a
   null as "uncategorised".
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { dropNulls } from "../compact.js";
import { defineTool, success } from "../tool.js";

export const RuleList = z.object({
  items: z.array(z.object({
    id: z.number(),
    pattern: z.string(),
    match_field: z.string(),
    category_id: z.string().optional(),
    marks_internal: z.boolean(),
    account_id: z.string().optional(),
    priority: z.number(),
    note: z.string().optional(),
    author: z.string(),
    confirmed: z.boolean(),
  })),
});

export const RuleDrift = z.object({ drift: z.number() });

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export const listRules = defineTool({
  name: "list_rules",
  title: "List rules",
  description:
    "The categorisation rules in the order they apply: reader rules before model rules, then lowest `priority` first, and the first match wins. `author` says who wrote a rule and `confirmed` whether the reader has acted on it. A rule matches a transaction's "
    + "description or counterparty (`match_field`) and either files it under `category_id` or, when `marks_internal` is true, marks it as an internal "
    + "transfer and has no `category_id` field. A rule with no `account_id` applies to every account. Needs the khipu.rules.read Permission.",
  permissions: ["khipu.rules.read"],
  inputSchema: z.object({}),
  outputSchema: RuleList,
  annotations: READ_ONLY,
  async run(_args, api) {
    const r = await api.request<z.infer<typeof RuleList>>((c) => c.GET("/rules"));
    if (!r.ok) return r.result;
    const rules = dropNulls(r.data);
    const internal = rules.items.filter((x) => x.marks_internal).length;
    return success(rules, `${rules.items.length} rules, ${internal} marking internal transfers.`);
  },
});

export const getRuleDrift = defineTool({
  name: "get_rule_drift",
  title: "Get rule drift",
  description:
    "How many transactions the ruleset would re-file if it ran over history right now. It is not usually zero: a rule added months ago may never "
    + "have been run over the transactions it describes. This only counts; it changes nothing. Needs the khipu.rules.read Permission.",
  permissions: ["khipu.rules.read"],
  inputSchema: z.object({}),
  outputSchema: RuleDrift,
  annotations: READ_ONLY,
  async run(_args, api) {
    const r = await api.request<z.infer<typeof RuleDrift>>((c) => c.GET("/rule-drift"));
    if (!r.ok) return r.result;
    return success(r.data, `${r.data.drift} transactions would be re-filed if the rules ran now.`);
  },
});
