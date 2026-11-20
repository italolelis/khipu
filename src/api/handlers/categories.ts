/* ---------------------------------------------------------------------------
   THE CATEGORY ENDPOINTS (khipu-private#245), over the SAME Operations the settings table
   calls (`src/services/categories.ts`), so the screen and an agent cannot
   disagree about what a merge or a re-parent does.

   THE TREE IS BUILT HERE, not in the Operation: the Operation answers the flat
   rows the table draws, and the wire nests them one level (categories nest no
   deeper), keeping the display order inside each group.

   PATCH IS A MERGE PATCH WHERE `parent_id: null` MEANS "PROMOTE". The generated
   body type has the member absent, a string or null, and `undefined` — absent —
   must reach the Operation as absent, which `"parent_id" in body` tells apart
   from `null`. Everything else about dry runs and replays is `writes.ts`.

   A MERGE IS `200` WITH NO `Location`: it is an action whose result cannot be
   read back, so there is nothing for a header to point at.
--------------------------------------------------------------------------- */
import type { BucketMove, CategoryImpact, CategoryRow } from "@/lib/categories";
import {
  createCategory as createCategoryOp, getCategories as getCategoriesOp,
  mergeCategories as mergeCategoriesOp, reorderCategories as reorderCategoriesOp,
  updateCategory as updateCategoryOp,
} from "@/services/categories";
import { need, type Handler } from "../handler-types";
import { memberLocation, writeCall } from "./writes";
import type { components } from "../generated/openapi";

type WireCategory = components["schemas"]["Category"];

function toWire(c: CategoryRow): WireCategory {
  return {
    id: c.id, name: c.name, slug: c.slug, bucket: c.bucket, parent_id: c.parentId,
    sort_order: c.sortOrder, transaction_count: c.transactions, rule_count: c.rules,
  };
}

const moveToWire = (m: BucketMove): components["schemas"]["BucketMove"] => ({
  from: m.from, to: m.to, transaction_count: m.transactions,
  moving: m.moving.map((r) => ({ id: r.id, name: r.name, transaction_count: r.transactions })),
});

function impactToWire(i: CategoryImpact, recategorised: number): components["schemas"]["CategoryMergeResult"] {
  return {
    from: i.from, into: i.into, transaction_count: i.transactions, rule_count: i.rules,
    subcategories: i.children.map((c) => ({
      id: c.id, name: c.name, transaction_count: c.transactions, bucket: c.bucket, to_bucket: c.toBucket,
    })),
    subcategories_into: i.childrenInto,
    subcategory_transaction_count: i.childTransactions,
    budgets_removed: i.budgetsRemoved,
    budget_conflict: i.budgetConflict,
    warnings: i.warnings,
    recategorised_count: recategorised,
  };
}

export const getCategories: Handler<"getCategories"> = async ({ ctx }) => {
  const rows = await getCategoriesOp(need(ctx), undefined);
  const byParent = new Map<string, CategoryRow[]>();
  for (const r of rows) {
    if (r.parentId) byParent.set(r.parentId, [...(byParent.get(r.parentId) ?? []), r]);
  }
  const items = rows.filter((r) => !r.parentId).map((r) => ({
    ...toWire(r), subcategories: (byParent.get(r.id) ?? []).map(toWire),
  }));
  return { status: 200, body: { items } };
};

export const createCategory: Handler<"createCategory"> = async ({ request, ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await createCategoryOp(
    need(ctx), { name: body.name, bucket: body.bucket, parentId: body.parent_id ?? null }, w.options,
  );
  return {
    status: 201,
    body: { ...toWire(out.category), ...w.marker() },
    headers: { location: memberLocation(request, out.id), ...w.headers() },
  };
};

export const updateCategory: Handler<"updateCategory"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const patch = {
    name: body.name, bucket: body.bucket,
    ...("parent_id" in body ? { parentId: body.parent_id ?? null } : {}),
  };
  const out = await updateCategoryOp(need(ctx), { id: path.id, patch }, w.options);
  return {
    status: 200,
    body: {
      ...toWire(out.category),
      ...(out.move ? { bucket_move: moveToWire(out.move) } : {}),
      ...w.marker(),
    },
    headers: w.headers(),
  };
};

export const reorderCategories: Handler<"reorderCategories"> = async ({ ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  await reorderCategoriesOp(need(ctx), { ids: body.ids }, w.options);
  return { status: 204, headers: w.headers() };
};

export const createCategoryMerge: Handler<"createCategoryMerge"> = async ({ ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await mergeCategoriesOp(
    need(ctx), { fromIds: body.from_ids, intoId: body.into_id }, w.options,
  );
  return {
    status: 200,
    body: { ...impactToWire(out.impact, out.recategorised), ...w.marker() },
    headers: w.headers(),
  };
};
