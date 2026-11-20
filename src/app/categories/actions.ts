"use server";
import { revalidatePath } from "next/cache";
import { currentScope } from "@/lib/auth/current";
import type { BucketMove, CategoryImpact, CategoryRow } from "@/lib/categories";
import {
  createCategory, getCategories, MergeBlocked, mergeCategories, MoveRefused,
  reorderCategories, updateCategory,
} from "@/services/categories";
import { OperationNotFound, OperationRefused, sessionContext, type Ctx } from "@/services/operation";

/* ---------------------------------------------------------------------------
   The Categories table's way in. A CALLER OF THE SERVICE (ADR-0009): it resolves
   the session, calls an Operation, revalidates, and turns a refusal into the
   `{ ok, message }` the table reads. The budget actions that used to share this
   file are in `budget-actions.ts`, on their own Service since khipu-private#252.

   THE THREE PREVIEWS ARE THE REAL OPERATIONS WITH `dryRun`: merge, re-parent and
   Bucket change run, return the figures they took, and are rolled back. A
   refusal that has figures (`MergeBlocked`, `MoveRefused`) hands them back so
   the table shows what it always showed.

   `currentScope()` IS CALLED IN EACH BODY, because `server-action-scope.test.ts`
   looks for it there.
--------------------------------------------------------------------------- */

type Result = { ok: true; message: string } | { ok: false; message: string };

/** A refusal is an answer to the reader; anything else is a bug and propagates. */
function refused(e: unknown): Result {
  if (e instanceof OperationRefused) return { ok: false, message: e.message };
  throw e;
}

const paths = () => {
  revalidatePath("/");
  revalidatePath("/settings");
  revalidatePath("/transactions");
};

/** The shape of a move that did not happen, for the table's `refused` branch. */
const noMove = (message: string): BucketMove =>
  ({ refused: message, from: "", to: "", moving: [], transactions: 0 });

export async function categories(): Promise<CategoryRow[]> {
  return getCategories(sessionContext(await currentScope()), undefined);
}

/**
 * What a delete or merge would do. Always call this first and show it.
 *
 * The whole point of splitting the operation in two is that the destructive
 * half is never the first thing a click does.
 */
export async function previewMerge(fromIds: string[], intoId: string | null): Promise<CategoryImpact> {
  const ctx = sessionContext(await currentScope());
  try {
    return (await mergeCategories(ctx, { fromIds, intoId }, { dryRun: true })).impact;
  } catch (e) {
    if (e instanceof MergeBlocked) return e.impact;
    if (e instanceof OperationNotFound) {
      return {
        from: [], into: null, transactions: 0, rules: 0, children: [], childrenInto: null,
        childTransactions: 0, budgetsRemoved: [], budgetConflict: false,
        blocked: true, warnings: ["Those categories no longer exist."],
      };
    }
    throw e;
  }
}

export async function addCategory(
  name: string, bucket: string, parentId: string | null = null,
): Promise<Result> {
  const ctx = sessionContext(await currentScope());
  try {
    const out = await createCategory(ctx, { name, bucket, parentId });
    paths();
    return { ok: true, message: out.message };
  } catch (e) { return refused(e); }
}

/**
 * What a re-parent or a re-bucket would do to history. Show it, then apply.
 *
 * The same two-step the destructive operations on this screen already keep, for
 * the same reason: both of these can move past months between buckets, so the
 * fixed / variable split changes for history and the reader has to see the
 * figure before it does.
 */
async function previewMove(
  ctx: Ctx, id: string, patch: { parentId: string | null } | { bucket: string },
): Promise<BucketMove> {
  try {
    const out = await updateCategory(ctx, { id, patch }, { dryRun: true });
    return out.move ?? noMove("");
  } catch (e) {
    if (e instanceof MoveRefused) return e.move;
    if (e instanceof OperationRefused) return noMove(e.message);
    throw e;
  }
}

export async function previewParent(id: string, parentId: string | null): Promise<BucketMove> {
  return previewMove(sessionContext(await currentScope()), id, { parentId });
}

export async function previewBucket(id: string, bucket: string): Promise<BucketMove> {
  return previewMove(sessionContext(await currentScope()), id, { bucket });
}

export async function reparent(id: string, parentId: string | null): Promise<Result> {
  const ctx = sessionContext(await currentScope());
  try {
    const out = await updateCategory(ctx, { id, patch: { parentId } });
    paths();
    return { ok: true, message: out.message || (parentId ? "Moved." : "Promoted to top level.") };
  } catch (e) { return refused(e); }
}

export async function renameCategory(
  id: string, patch: { name?: string; bucket?: string },
): Promise<Result> {
  const ctx = sessionContext(await currentScope());
  try {
    const out = await updateCategory(ctx, { id, patch });
    paths();
    return { ok: true, message: out.message || "Saved." };
  } catch (e) { return refused(e); }
}

export async function reorder(orderedIds: string[]): Promise<Result> {
  const ctx = sessionContext(await currentScope());
  try {
    const out = await reorderCategories(ctx, { ids: orderedIds });
    paths();
    return { ok: true, message: out.message };
  } catch (e) { return refused(e); }
}

/** Delete or merge, then re-run the rules over history. The Operation says why. */
export async function applyMerge(fromIds: string[], intoId: string | null): Promise<Result> {
  const ctx = sessionContext(await currentScope());
  try {
    const out = await mergeCategories(ctx, { fromIds, intoId });
    paths();
    return { ok: true, message: out.message };
  } catch (e) { return refused(e); }
}
