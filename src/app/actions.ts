"use server";
import { revalidatePath } from "next/cache";
import { currentScope } from "@/lib/auth/current";
import { OperationRefused, sessionContext } from "@/services/operation";
import { updateTransaction } from "@/services/transactions";

/**
 * Set a category by hand. Marks the row so rule re-runs never overwrite it.
 *
 * khipu-private#244, khipu-private#258: THE SAME OPERATION AS `categorise`, NOT A SECOND IMPLEMENTATION.
 * The body (ownership of the category, `reclassify`, the manual-category mark,
 * the audit row) is `updateTransaction` in `src/services/transactions.ts`. This
 * used to import the sibling action to reach it, which is an adapter calling an
 * adapter; it now calls the Service itself and keeps the reply shape.
 */
export async function setCategory(transactionId: number, categoryId: string | null) {
  const scope = await currentScope();
  try {
    const out = await updateTransaction(sessionContext(scope), {
      id: transactionId, patch: { categoryId: categoryId || null },
    });
    revalidatePath("/"); revalidatePath("/transactions");
    return { ok: true as const, message: out.message };
  } catch (e) {
    if (e instanceof OperationRefused) return { ok: false as const, message: e.message };
    throw e;
  }
}
