/* ---------------------------------------------------------------------------
   CATEGORIES, AS A SERVICE (khipu-private#245). Every Category operation `app/categories/
   actions.ts` used to do itself — read the tree, add, rename, re-bucket,
   re-parent, reorder, merge — now an Operation, so the settings table and the
   API reach the same code and the same audit row. Budgets are khipu-private#252 and are not
   here; `budget-actions.ts` still calls `@/lib/categories` directly for them.

   THE THREE PREVIEWS ARE THE REAL OPERATIONS CALLED WITH `dryRun`. A merge, a
   re-parent and a Bucket change can all move past months between Buckets, so the
   reader is shown the figures before they move. Those figures were computed by
   `categoryImpact`, `reparentImpact` and `rebucketImpact`, and the commit
   recomputed them on its own; now the Operation takes the impact first, applies
   the write, returns what it took, and the wrapper puts it back on a dry run.
   The preview cannot disagree with the commit because it IS the commit, undone.

   A REFUSED PREVIEW STILL CARRIES ITS FIGURES. Refusing throws (that is what
   rolls the write back and keeps the audit log honest), yet the table shows a
   blocked merge's warnings and a refused move's sentence, not just a message.
   So the two refusals that have a shape, `MergeBlocked` and `MoveRefused`,
   subclass `OperationRefused` and carry the impact; the API sees a plain
   refusal (422) and the action reads `.impact` / `.move`.

   REFUSALS FROM `@/lib/categories` ARE PLAIN `Error`s, and an Operation turns
   them into `OperationRefused`: they were always sentences for the reader (the
   action showed `e.message`), never bugs, and a plain Error would propagate as
   a 500 over HTTP.

   ONE `updateCategory` COVERS RENAME, RE-PARENT AND BUCKET, because the API
   speaks them as one merge patch. The three are applied in that dependency
   order: the parent first (a child takes its parent's Bucket), then the Bucket
   (refused for a child, which follows its parent), then the name. A field equal
   to what is already stored is skipped, so a client that sends back the whole
   resource it just read does not trip "a subcategory's bucket follows its
   parent".
--------------------------------------------------------------------------- */
import {
  categoryImpact, createCategory as createCategoryRow, listCategories,
  mergeCategories as mergeCategoryRows, rebucketImpact, reorderCategories as reorderCategoryRows,
  reparentImpact, setParent, updateCategory as updateCategoryRow,
  type BucketMove, type CategoryImpact, type CategoryRow,
} from "@/lib/categories";
import { refile } from "@/lib/refile";
import { BUCKETS } from "@/lib/schema";
import { defineOperation, OperationNotFound, OperationRefused, type Ctx } from "./operation";

const BUCKET_LIST: readonly string[] = BUCKETS;

/** A merge that cannot go ahead, with the preview the reader was shown. */
export class MergeBlocked extends OperationRefused {
  constructor(message: string, readonly impact: CategoryImpact) { super(message); }
}

/** A re-parent or Bucket change that cannot go ahead, with the empty move the table reads. */
export class MoveRefused extends OperationRefused {
  constructor(message: string, readonly move: BucketMove) { super(message); }
}

/** Run a `@/lib` call whose plain Errors are sentences for the reader. */
async function refusing<T>(call: () => Promise<T>): Promise<T> {
  try { return await call(); } catch (e) {
    if (e instanceof OperationRefused || !(e instanceof Error)) throw e;
    throw new OperationRefused(e.message);
  }
}

const found = async (ctx: Ctx, id: string): Promise<CategoryRow> => {
  const row = (await listCategories(ctx.scope)).find((c) => c.id === id);
  if (!row) throw new OperationNotFound("No such category.");
  return row;
};

/* ---------------------------------- reads --------------------------------- */

/** Every Category with the weight of history behind it, in display order. */
export const getCategories = defineOperation({
  name: "getCategories",
  permission: "khipu.categories.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<CategoryRow[]> => listCategories(ctx.scope),
});

/* --------------------------------- writes --------------------------------- */

/** Add a Category, or a Subcategory under a top-level one (which sets its Bucket). */
export const createCategory = defineOperation({
  name: "createCategory",
  permission: "khipu.categories.write",
  kind: "write",
  target: (_in: { name: string; bucket: string; parentId?: string | null }, out: { id: string }) =>
    `category:${out.id}`,
  run: async (ctx: Ctx, input: { name: string; bucket: string; parentId?: string | null }) => {
    const parentId = input.parentId ?? null;
    if (!parentId && !BUCKET_LIST.includes(input.bucket)) {
      throw new OperationRefused(`Unknown bucket. Choose one of ${BUCKET_LIST.join(", ")}.`);
    }
    const row = await refusing(() => createCategoryRow(ctx.scope, input.name, input.bucket, parentId));
    return {
      id: row.id,
      category: row,
      message: row.parentId ? `${row.name} added as a subcategory.` : `${row.name} added.`,
    };
  },
});

type UpdateInput = {
  id: string;
  patch: { name?: string; bucket?: string; parentId?: string | null };
};
type UpdateOutput = {
  changed: boolean; message: string; category: CategoryRow;
  /** What changing the Bucket or the parent did to history; null for a rename alone. */
  move: BucketMove | null;
};

/**
 * Rename a Category, move it under another (or to the top), or change its Bucket.
 *
 * `move` is the same answer the preview always gave, taken inside the write: on
 * a dry run it is what the reader is shown, on a real one it is what was done.
 */
export const updateCategory = defineOperation<UpdateInput, UpdateOutput>({
  name: "updateCategory",
  permission: "khipu.categories.write",
  kind: "write",
  target: (i) => `category:${i.id}`,
  changed: (out) => out.changed,
  run: async (ctx, input) => {
    const { scope } = ctx;
    const { patch } = input;
    const me = await found(ctx, input.id);

    if (patch.bucket !== undefined && !BUCKET_LIST.includes(patch.bucket)) {
      throw new OperationRefused(`Unknown bucket. Choose one of ${BUCKET_LIST.join(", ")}.`);
    }
    if (patch.name !== undefined && !patch.name.trim()) {
      throw new OperationRefused("A category needs a name.");
    }
    if (patch.parentId) await found(ctx, patch.parentId);

    let move: BucketMove | null = null;
    let moved = false;

    if (patch.parentId !== undefined && patch.parentId !== me.parentId) {
      move = await reparentImpact(scope, input.id, patch.parentId);
      if (move.refused) throw new MoveRefused(move.refused, move);
      await refusing(() => setParent(scope, input.id, patch.parentId!));
      moved = true;
    }

    const afterParent = await found(ctx, input.id);
    if (patch.bucket !== undefined && patch.bucket !== afterParent.bucket) {
      const bucketMove = await rebucketImpact(scope, input.id, patch.bucket);
      if (bucketMove.refused) throw new MoveRefused(bucketMove.refused, bucketMove);
      move = bucketMove;
      await refusing(() => updateCategoryRow(scope, input.id, { bucket: patch.bucket }));
      moved = true;
    }

    const name = patch.name?.trim();
    let renamed = false;
    if (name !== undefined && name !== me.name) {
      await refusing(() => updateCategoryRow(scope, input.id, { name }));
      renamed = true;
    }

    const changed = moved || renamed;
    const category = await found(ctx, input.id);
    const message = !changed ? ""
      : moved && patch.parentId !== undefined && !renamed
        ? (patch.parentId ? "Moved." : "Promoted to top level.")
        : "Saved.";
    return { changed, message, category, move };
  },
});

/** Persist a new display order. Ids not listed keep their place at the end. */
export const reorderCategories = defineOperation({
  name: "reorderCategories",
  permission: "khipu.categories.write",
  kind: "write",
  target: () => "categories",
  run: async (ctx: Ctx, input: { ids: string[] }) => {
    /* AN ID THAT IS NOT THE OWNER'S IS REFUSED RATHER THAN IGNORED over the API.
       The repository ignores one that has gone (a drag the other tab already
       deleted), which is right for a screen and would let a client believe it had
       ordered something that is not there. */
    const known = new Set((await listCategories(ctx.scope)).map((c) => c.id));
    const unknown = input.ids.find((id) => !known.has(id));
    if (unknown !== undefined) throw new OperationNotFound(`No such category: ${unknown}.`);
    await reorderCategoryRows(ctx.scope, input.ids);
    return { message: "Order saved." };
  },
});

type MergeOutput = {
  impact: CategoryImpact; recategorised: number; message: string;
};

/**
 * Delete or merge, then re-run the rules over history.
 *
 * Re-running matters: merging moves the rules to the destination, and without a
 * re-run the transactions they match keep whatever they had until the next
 * import. The reader would see the merge half-applied and reasonably conclude it
 * had not worked. `intoId: null` deletes and leaves the transactions
 * uncategorised.
 */
export const mergeCategories = defineOperation<
  { fromIds: string[]; intoId: string | null }, MergeOutput
>({
  name: "mergeCategories",
  permission: "khipu.categories.write",
  kind: "write",
  target: (i) => `category:${i.fromIds.join(",")}`,
  run: async (ctx, input) => {
    const { scope } = ctx;
    if (!input.fromIds.length) throw new OperationRefused("Choose a category to merge.");
    const impact = await categoryImpact(scope, input.fromIds, input.intoId);
    if (impact.blocked) {
      throw new MergeBlocked(impact.warnings[0] ?? "That merge cannot be applied.", impact);
    }
    if (!impact.from.length) throw new OperationNotFound("No such category.");
    if (input.intoId && !impact.into) throw new OperationNotFound("No such destination category.");

    await refusing(() => mergeCategoryRows(scope, input.fromIds, input.intoId));
    const recategorised = await refile(scope);

    const where = impact.into ? `into ${impact.into.name}` : "to uncategorised";
    /* THE SUBCATEGORIES GET THEIR OWN CLAUSE, because the preview promised
       something about them and a confirmation that omits it reads as though it
       did not happen. Silent when there were none, which is nearly always. */
    const kids = impact.children.length;
    const landed = impact.childrenInto ? `under ${impact.childrenInto.name}` : "to top level";
    const message =
      `${impact.from.map((c) => c.name).join(", ")} ${where} · ` +
      `${impact.transactions} transactions, ${impact.rules} rules moved` +
      (kids ? ` · ${kids} subcategor${kids === 1 ? "y" : "ies"} moved ${landed}` : "") +
      (recategorised ? ` · ${recategorised} re-checked against the rules` : "");
    return { impact, recategorised, message };
  },
});
