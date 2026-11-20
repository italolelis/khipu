/* ---------------------------------------------------------------------------
   `list_categories` (khipu-private#272): mirrors `GET /categories`, the tree with each Bucket.

   A top-level category has `parent_id: null` on the wire; here the key is OMITTED, so no
   null reaches an agent (`dropNulls`). A Subcategory's Bucket is its parent's, which the
   API already applies, so the tool does not recompute it.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { dropNulls } from "../compact.js";
import { defineTool, success } from "../tool.js";

const Category = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  bucket: z.string(),
  parent_id: z.string().optional(),
  sort_order: z.number(),
  transaction_count: z.number(),
  rule_count: z.number(),
});

export const CategoryTree = z.object({
  items: z.array(Category.extend({ subcategories: z.array(Category) })),
});

export const listCategories = defineTool({
  name: "list_categories",
  title: "List categories",
  description:
    "Every category as a tree: top-level categories in display order, each with its Subcategories (one level deep). "
    + "Each carries its Bucket (the budgeting group it counts toward; a Subcategory's is always its parent's), how many transactions are filed "
    + "under it and how many rules point at it. A top-level category has no `parent_id` field. Needs the khipu.categories.read Permission.",
  permissions: ["khipu.categories.read"],
  inputSchema: z.object({}),
  outputSchema: CategoryTree,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(_args, api) {
    const r = await api.request<z.infer<typeof CategoryTree>>((c) => c.GET("/categories"));
    if (!r.ok) return r.result;
    const tree = dropNulls(r.data);
    const subs = tree.items.reduce((n, c) => n + c.subcategories.length, 0);
    return success(tree, `${tree.items.length} top-level categories with ${subs} subcategories.`);
  },
});
