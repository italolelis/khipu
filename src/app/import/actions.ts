"use server";
import { revalidatePath } from "next/cache";
import { currentScope } from "@/lib/auth/current";
import type { ImportPlan } from "@/lib/sources/importer";
import { commitStagedImport, stageImport } from "@/services/imports";
import { OperationRefused, sessionContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   File import, in two steps, and the file is uploaded ONCE (khipu-private#249).

   Stage then commit, because an import is destructive in a way that is easy to
   miss: holdings are REPLACED per source, so a truncated export silently halves a
   position, and a correct price times a wrong quantity looks entirely plausible
   afterwards. Seeing the share counts move before agreeing to it is the whole
   point.

   THE BYTES STAY ON THE SERVER BETWEEN THE TWO. This file used to carry the
   argument for sending the file twice ("a cache keyed by something the client
   supplies is a worse trade"), and the cost of that choice was that the commit
   parsed whatever arrived second. A Staged Import is keyed by an id the SERVER
   made, scoped to the user, and expires in an hour (`src/services/imports.ts`);
   the client holds an id, and the commit cannot see any other bytes.

   THESE ARE THIN ADAPTERS. The adapters, the size limit and the clock are the
   Service's; this file turns an `OperationRefused` into the `{ ok: false }` the
   screen reads and revalidates what a commit changed.
--------------------------------------------------------------------------- */

export type PreviewResult =
  | { ok: true; stagedId: string; adapter: { id: string; name: string }; plan: ImportPlan }
  | { ok: false; message: string };

export type CommitResult = { ok: boolean; message: string; warnings?: string[] };

/** Step one: upload, parse and preview. Writes nothing to the ledger; keeps the bytes for step two. */
export async function stageStatement(fd: FormData): Promise<PreviewResult> {
  const scope = await currentScope();
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "No file selected." };
  // THE LIMIT IS THE SERVICE'S, so the screen and the API cannot disagree about it.
  try {
    const staged = await stageImport(sessionContext(scope), {
      fileName: file.name,
      bytes: new Uint8Array(await file.arrayBuffer()),
      sourceId: String(fd.get("sourceId") ?? ""),
    });
    return { ok: true, stagedId: staged.id, adapter: staged.source, plan: staged.preview };
  } catch (e) {
    if (e instanceof OperationRefused) return { ok: false, message: e.message };
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

/** Step two: apply exactly what step one stored. */
export async function commitStatement(stagedId: string): Promise<CommitResult> {
  const scope = await currentScope();
  try {
    const out = await commitStagedImport(sessionContext(scope), { id: stagedId });
    revalidatePath("/"); revalidatePath("/transactions"); revalidatePath("/sources/import");
    /* `/sources` TOO, because an import creates accounts and writes balances and
       last-activity — the columns the route that reports them exists to be trusted
       about. A bunq crypto import inserts an account as well. */
    revalidatePath("/sources");
    return { ok: true, message: out.message, warnings: out.warnings };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}
