"use server";
import { revalidatePath } from "next/cache";
import { currentScope } from "@/lib/auth/current";
import {
  createAccount, deleteAccount as deleteAccountOp, updateAccount as updateAccountOp,
} from "@/services/accounts";
import { OperationRefused, sessionContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   The Accounts screen's way in. A CALLER OF THE SERVICE, NOT THE PLACE THE WORK
   IS DONE (ADR-0009): it resolves the session, calls an Operation, revalidates,
   and turns a refusal into the `{ ok, message }` the table reads. Validation,
   the transaction, the dry run and the audit row all live in
   `src/services/accounts.ts` and its wrapper, so none of them can be forgotten
   here — and `services/__tests__/import-graph.test.ts` fails if this file
   starts reaching past the Service again.

   `currentScope()` IS CALLED IN EACH BODY, not hidden in a helper, because
   `server-action-scope.test.ts` looks for it there: an exported action is a
   public endpoint, and the first line is where it says who is asking.
--------------------------------------------------------------------------- */

const paths = () => {
  revalidatePath("/"); revalidatePath("/transactions"); revalidatePath("/accounts");
};

/** A refusal is an answer to the reader; anything else is a bug and propagates. */
function refused(e: unknown) {
  if (e instanceof OperationRefused) return { ok: false as const, message: e.message };
  throw e;
}

/** An account nothing syncs into — a wallet, a foreign bank with no export. */
export async function createManualAccount(name: string, kind: string, currency: string) {
  const ctx = sessionContext(await currentScope());
  try {
    const out = await createAccount(ctx, { name, kind, currency });
    paths();
    return { ok: true as const, message: out.message, id: out.id };
  } catch (e) { return refused(e); }
}

/** Rename an account, or change what kind of thing it is. */
export async function updateAccount(
  id: string, patch: { name?: string; kind?: string; currency?: string },
) {
  const ctx = sessionContext(await currentScope());
  try {
    const out = await updateAccountOp(ctx, { id, patch });
    if (out.changed) paths();
    return { ok: true as const, message: out.message };
  } catch (e) { return refused(e); }
}

/**
 * What deleting would take with it: the real delete, run and rolled back.
 * Always called before `deleteAccount`. Null when there is no such account.
 */
export async function previewDeleteAccount(id: string) {
  const ctx = sessionContext(await currentScope());
  try {
    return (await deleteAccountOp(ctx, { id }, { dryRun: true })).impact;
  } catch (e) {
    if (e instanceof OperationRefused) return null;
    throw e;
  }
}

/** Delete an account and everything hanging off it, if its transaction count is still what the reader confirmed. */
export async function deleteAccount(id: string, expectTransactions: number) {
  const ctx = sessionContext(await currentScope());
  try {
    const out = await deleteAccountOp(ctx, { id, expectTransactions });
    paths();
    return { ok: true as const, message: out.message };
  } catch (e) { return refused(e); }
}
