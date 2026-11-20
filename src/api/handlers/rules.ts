/* ---------------------------------------------------------------------------
   RULES OVER HTTP (khipu-private#246). Every handler calls the same Operation as the Rules
   screen (`src/services/rules.ts`) and only maps the wire shape: snake_case, and
   `match_field` as UPPER_SNAKE_CASE because the Zalando ruleset wants enum values
   that way while the store keeps the words the UI has always written
   (`description only`). The mapping is the pair below, one table both ways, so
   a value in one direction cannot be missing from the other.

   WHICH TOKEN MADE A RULE is the audit row's `actorId` (see the Service header);
   the wire shape carries no creator because the table has no such column.

   THE ONLY NON-OBVIOUS VERBS. `POST /rule-pattern-validations` answers a verdict
   and stores nothing, and `POST /rule-applications` is an event ("run the rules
   over history") with a count for its body. Both are nouns in the plural because
   Zalando asks for resources; neither has a `Location`, because there is nothing
   to GET afterwards. `writes.ts` says how dry runs and replays are marked.
--------------------------------------------------------------------------- */
import type { StoredRule } from "@/domain/store";
import {
  confirmRule as confirmRuleOp, createRule as createRuleOp, deleteRule as deleteRuleOp, getRuleDrift as getRuleDriftOp,
  listRules, reapplyRules, updateRule as updateRuleOp, validateRulePattern,
  type RuleFields, type RuleSaved,
} from "@/services/rules";
import { ApiProblem } from "../problem";
import { need, type Handler } from "../handler-types";
import { memberLocation, writeCall, deleted } from "./writes";
import type { components } from "../generated/openapi";

type WireRule = components["schemas"]["Rule"];
type WireMatchField = NonNullable<WireRule["match_field"]>;

const MATCH_FIELD: ReadonlyArray<readonly [WireMatchField, string]> = [
  ["DESCRIPTION", "description"],
  ["DESCRIPTION_ONLY", "description only"],
  ["COUNTERPARTY_ONLY", "counterparty only"],
];

const toStoreField = (w: string): string => {
  const hit = MATCH_FIELD.find(([wire]) => wire === w);
  if (!hit) throw new ApiProblem("refused", `match_field must be one of: ${MATCH_FIELD.map(([x]) => x).join(", ")}.`);
  return hit[1];
};
const toWireField = (s: string): WireMatchField => MATCH_FIELD.find(([, store]) => store === s)?.[0] ?? "DESCRIPTION";

export function toWire(r: StoredRule): WireRule {
  return {
    id: r.id,
    pattern: r.pattern,
    match_field: toWireField(r.matchField),
    category_id: r.categoryId,
    marks_internal: r.marksInternal,
    account_id: r.accountId,
    priority: r.priority,
    note: r.note,
    author: r.author === "model" ? "MODEL" : "READER",
    confirmed: r.confirmed,
  };
}

const written = (out: RuleSaved) => ({
  ...toWire(out.rule), recategorised: out.recategorised, already_adrift: out.alreadyAdrift,
});

export const getRules: Handler<"getRules"> = async ({ ctx }) => {
  const rules = await listRules(need(ctx), undefined);
  return { status: 200, body: { items: rules.map(toWire) } };
};

export const createRule: Handler<"createRule"> = async ({ request, ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const fields: RuleFields = {
    pattern: body.pattern,
    categoryId: body.category_id ?? null,
    priority: body.priority ?? 100,
    marksInternal: body.marks_internal ?? false,
    matchField: toStoreField(body.match_field ?? "DESCRIPTION"),
    accountId: body.account_id ?? null,
  };
  const out = await createRuleOp(need(ctx), fields, w.options);
  return {
    status: 201,
    body: { ...written(out), ...w.marker() },
    headers: { location: memberLocation(request, String(out.rule.id)), ...w.headers() },
  };
};

export const updateRule: Handler<"updateRule"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const patch: Partial<RuleFields> = {};
  if (body.pattern !== undefined) patch.pattern = body.pattern;
  if (body.match_field !== undefined) patch.matchField = toStoreField(body.match_field);
  if (body.category_id !== undefined) patch.categoryId = body.category_id;
  if (body.marks_internal !== undefined) patch.marksInternal = body.marks_internal;
  if (body.account_id !== undefined) patch.accountId = body.account_id;
  if (body.priority !== undefined) patch.priority = body.priority;
  const out = await updateRuleOp(need(ctx), { id: path.id, patch }, w.options);
  return { status: 200, body: { ...written(out), ...w.marker() }, headers: w.headers() };
};

export const confirmRule: Handler<"confirmRule"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await confirmRuleOp(need(ctx), { id: path.id }, w.options);
  return { status: 200, body: { ...toWire(out.rule), ...w.marker() }, headers: w.headers() };
};

export const deleteRule: Handler<"deleteRule"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await deleteRuleOp(need(ctx), { id: path.id }, w.options);
  return deleted(w, path.id, out, { transactions_refiled: out.recategorised });
};

export const createRulePatternValidation: Handler<"createRulePatternValidation"> = async ({ ctx, body }) => {
  const v = await validateRulePattern(need(ctx), { pattern: body.pattern });
  return { status: 200, body: { valid: v.ok, reason: v.ok ? null : v.reason } };
};

export const createRuleApplication: Handler<"createRuleApplication"> = async ({ ctx, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await reapplyRules(need(ctx), undefined, w.options);
  return { status: 200, body: { recategorised: out.recategorised, ...w.marker() }, headers: w.headers() };
};

export const getRuleDrift: Handler<"getRuleDrift"> = async ({ ctx }) => {
  const out = await getRuleDriftOp(need(ctx), undefined);
  return { status: 200, body: { drift: out.drift } };
};
