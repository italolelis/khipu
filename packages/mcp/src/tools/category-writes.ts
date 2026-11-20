/* ---------------------------------------------------------------------------
   `create_category`, `update_category`, `merge_categories`: mirror `POST /categories`,
   `PATCH /categories/{id}` and `POST /category-merges` (ADR-0012).

   ANNOTATIONS, DECIDED.
   create_category   destructive FALSE (adds a row), idempotent FALSE (a second call
                     with the same name is refused or adds another; not a no-op).
   update_category   destructive TRUE: a re-parent or Bucket change can move PAST months
                     between Buckets, changing the fixed / variable split for history,
                     the savings rate and the runway. The preview's `bucket_move` says
                     what would move. idempotent TRUE: the same patch leaves the same state.
   merge_categories  destructive TRUE: it removes categories, moves their transactions,
                     split parts and rules, drops budgets and re-runs the rules over
                     history. idempotent FALSE: the sources are gone after the first call.

   A null the API uses for "no parent" or "no destination" becomes an absent key plus a
   boolean that says which it was, never a bare null.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { writeParams } from "../write-params.js";
import { defineWriteTool } from "../write.js";

const BUCKETS = ["fixed", "invest", "variable", "income"] as const;

const Category = z.object({
  id: z.string(),
  name: z.string(),
  bucket: z.string(),
  parent_id: z.string().optional().describe("Absent for a top-level category."),
  transaction_count: z.number().int(),
  rule_count: z.number().int(),
});

const BucketMove = z.object({
  from: z.string(),
  to: z.string(),
  transaction_count: z.number().int().describe("Transactions whose past months re-bucket."),
  moving: z.array(z.object({ id: z.string(), name: z.string(), transaction_count: z.number().int() })),
});

type CategoryWire = {
  id: string; name: string; bucket: string; parent_id: string | null; transaction_count: number; rule_count: number;
  bucket_move?: { from: string; to: string; transaction_count: number; moving: { id: string; name: string; transaction_count: number }[] } | null;
};

const project = (c: CategoryWire): z.infer<typeof Category> => ({
  id: c.id, name: c.name, bucket: c.bucket,
  ...(c.parent_id ? { parent_id: c.parent_id } : {}),
  transaction_count: c.transaction_count, rule_count: c.rule_count,
});

const where = (c: z.infer<typeof Category>) =>
  `"${c.name}" (${c.id}, ${c.bucket}${c.parent_id ? `, under ${c.parent_id}` : ", top level"})`;

export const createCategory = defineWriteTool({
  name: "create_category",
  permissions: ["khipu.categories.write"],
  title: "Create a category",
  description:
    "Add a top-level Category, or a Subcategory when `parent_id` names a top-level one. A Subcategory takes its parent's Bucket whatever `bucket` says. "
    + "A name already used among its siblings is refused. Calling it again adds another or is refused; it is not a no-op. "
    + "Needs the khipu.categories.write Permission.",
  inputSchema: z.object({
    name: z.string().min(1).max(200),
    bucket: z.enum(BUCKETS).describe("What spending here counts as. Ignored for a Subcategory."),
    parent_id: z.string().min(1).optional().describe("A top-level Category to file this one under."),
  }),
  resultSchema: z.object({ category: Category }),
  annotations: { destructiveHint: false, idempotentHint: false },
  async send(args, api, w) {
    const r = await api.request<CategoryWire>((c) => c.POST("/categories", {
      params: writeParams(w),
      body: { name: args.name, bucket: args.bucket, ...(args.parent_id !== undefined ? { parent_id: args.parent_id } : {}) },
    }));
    if (!r.ok) return r;
    return { ok: true, data: { category: project(r.data) } };
  },
  summarise: (r) => `category ${where(r.category)} is added.`,
});

export const updateCategory = defineWriteTool({
  name: "update_category",
  permissions: ["khipu.categories.write"],
  title: "Rename, re-parent or change the Bucket of a category",
  description:
    "Rename a Category, move it under a top-level one (or to the top level with `parent_id: null`), or change the Bucket of a top-level Category and its Subcategories. "
    + "Send only what changes. A re-parent or Bucket change can move PAST months between Buckets and so change the fixed / variable split, savings rate and runway for history: "
    + "`bucket_move` in the preview says how many transactions and which categories. A Subcategory's Bucket follows its parent, so changing it is refused. "
    + "Same arguments always leave the same state. Needs the khipu.categories.write Permission.",
  inputSchema: z.object({
    category_id: z.string().min(1),
    name: z.string().min(1).max(200).optional(),
    parent_id: z.string().min(1).nullable().optional().describe("A top-level Category's id, or null to promote to the top level."),
    bucket: z.enum(BUCKETS).optional(),
  }),
  resultSchema: z.object({
    category: Category,
    bucket_move: BucketMove.optional().describe("Present on a change of parent or Bucket; `from` equals `to` when nothing re-bucketed."),
  }),
  annotations: { destructiveHint: true, idempotentHint: true },
  async send(args, api, w) {
    const r = await api.request<CategoryWire>((c) => c.PATCH("/categories/{id}", {
      params: { path: { id: args.category_id }, ...writeParams(w) },
      headers: { "content-type": "application/merge-patch+json" },
      body: {
        ...(args.name !== undefined ? { name: args.name } : {}),
        ...(args.parent_id !== undefined ? { parent_id: args.parent_id } : {}),
        ...(args.bucket !== undefined ? { bucket: args.bucket } : {}),
      },
    }));
    if (!r.ok) return r;
    return {
      ok: true,
      data: { category: project(r.data), ...(r.data.bucket_move ? { bucket_move: r.data.bucket_move } : {}) },
    };
  },
  summarise: (r) =>
    `category is now ${where(r.category)}`
    + (r.bucket_move && r.bucket_move.from !== r.bucket_move.to
      ? `; ${r.bucket_move.transaction_count} transaction(s) move from ${r.bucket_move.from} to ${r.bucket_move.to} in past months.`
      : "; no past month changes Bucket."),
});

const Ref = z.object({ id: z.string(), name: z.string() });
type MergeWire = {
  from: { id: string; name: string }[]; into: { id: string; name: string } | null;
  transaction_count: number; rule_count: number;
  subcategories: { id: string; name: string; transaction_count: number; bucket: string; to_bucket: string }[];
  subcategories_into: { id: string; name: string } | null;
  subcategory_transaction_count: number;
  budgets_removed: { name: string; monthly: number }[]; budget_conflict: boolean;
  warnings: string[]; recategorised_count: number;
};

export const mergeCategories = defineWriteTool({
  name: "merge_categories",
  permissions: ["khipu.categories.write"],
  title: "Merge categories into another, or delete them",
  description:
    "Move everything filed under the `from_ids` Categories (transactions, split parts, rules) into `into_id` and REMOVE them, then re-run the rules over history. "
    + "With `into_id: null` the Categories are deleted and their transactions are left uncategorised. Their Subcategories survive: re-parented under the destination, or promoted to top level. "
    + "Budgets on removed categories go with them. It can re-bucket past months. The preview reports the whole impact; it cannot be undone by calling it again. "
    + "Needs the khipu.categories.write Permission.",
  inputSchema: z.object({
    from_ids: z.array(z.string().min(1)).min(1).describe("The Categories to remove."),
    into_id: z.string().min(1).nullable().describe("The destination Category, or null to delete them and leave their transactions uncategorised."),
  }),
  resultSchema: z.object({
    from: z.array(Ref),
    into: Ref.optional().describe("Absent when the Categories were deleted rather than merged."),
    deleted_not_merged: z.boolean(),
    transaction_count: z.number().int().describe("Transactions moved to the destination (or left uncategorised)."),
    rule_count: z.number().int(),
    subcategories: z.array(z.object({
      id: z.string(), name: z.string(), transaction_count: z.number().int(), bucket: z.string(), to_bucket: z.string(),
    })).describe("Subcategories of what goes away; they survive."),
    subcategories_into: Ref.optional().describe("Where they land. Absent means the top level."),
    subcategory_transaction_count: z.number().int(),
    budgets_removed: z.array(z.object({ name: z.string(), monthly: z.number() })),
    budget_conflict: z.boolean().describe("The destination already had a budget, so a removed one is lost."),
    warnings: z.array(z.string()),
    recategorised_count: z.number().int().describe("Transactions re-checked against the rules afterwards."),
  }),
  annotations: { destructiveHint: true, idempotentHint: false },
  async send(args, api, w) {
    const r = await api.request<MergeWire>((c) => c.POST("/category-merges", {
      params: writeParams(w),
      body: { from_ids: args.from_ids, into_id: args.into_id },
    }));
    if (!r.ok) return r;
    const m = r.data;
    return {
      ok: true,
      data: {
        from: m.from,
        ...(m.into ? { into: m.into } : {}),
        deleted_not_merged: m.into === null,
        transaction_count: m.transaction_count, rule_count: m.rule_count,
        subcategories: m.subcategories,
        ...(m.subcategories_into ? { subcategories_into: m.subcategories_into } : {}),
        subcategory_transaction_count: m.subcategory_transaction_count,
        budgets_removed: m.budgets_removed, budget_conflict: m.budget_conflict,
        warnings: m.warnings, recategorised_count: m.recategorised_count,
      },
    };
  },
  summarise: (r) =>
    `${r.from.map((c) => `"${c.name}"`).join(", ")} ${r.into ? `merge into "${r.into.name}"` : "are deleted"}: `
    + `${r.transaction_count} transaction(s) and ${r.rule_count} rule(s) move, ${r.subcategories.length} Subcategor${r.subcategories.length === 1 ? "y survives" : "ies survive"}, `
    + `${r.budgets_removed.length} budget(s) removed${r.budget_conflict ? " (the destination's own budget wins)" : ""}.`
    + (r.warnings.length ? ` Warnings: ${r.warnings.join("; ")}` : ""),
});
