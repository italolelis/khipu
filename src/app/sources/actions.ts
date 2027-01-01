"use server";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { currentScope } from "@/lib/auth/current";
import { sessionContext, OperationRefused } from "@/services/operation";
import { psuHeadersFrom } from "@/services/bank-connections";
import {
  connectSource as connectSourceOp, disconnectSource as disconnectSourceOp, JobBusy,
  requestSync, requestSyncAll, testConnection, type SyncRange,
} from "@/services/sources";

/* ---------------------------------------------------------------------------
   Settings' and the Sources page's way to Sources. A CALLER OF THE SERVICE, NOT THE
   PLACE THE WORK IS DONE (ADR-0009, khipu-private#248): it resolves the session, calls an
   Operation, revalidates, and turns a refusal into the `{ ok, message }` the
   buttons read. `services/__tests__/import-graph.test.ts` fails if this file
   starts reaching past the Service again.

   NO ACTION HERE WAITS FOR A PULL. `syncSource` and `syncAll` blocked the request
   for the whole fetch — over two minutes for a first backfill, which is longer
   than the browser waits — and are gone. A sync claims a job and answers; the app
   bar reads progress from the job row. `connectSource` used to run its first sync
   inline for the same reason it does not now.

   `currentScope()` IS CALLED IN EACH BODY, not hidden in a helper, because
   `server-action-scope.test.ts` looks for it there.
--------------------------------------------------------------------------- */

export type ActionResult = { ok: boolean; message: string };
export type { SyncRange };

/** A refusal is an answer to the reader; anything else is a bug and propagates. */
function refused(e: unknown): ActionResult {
  if (e instanceof OperationRefused || e instanceof JobBusy) return { ok: false, message: e.message };
  throw e;
}

/** Save credentials and immediately verify them. Never echoes the secret back. */
export async function connectSource(sourceId: string, fd: FormData): Promise<ActionResult> {
  const ctx = sessionContext(await currentScope());
  const credentials: Record<string, string> = {};
  for (const [k, v] of fd.entries()) if (typeof v === "string") credentials[k] = v;

  let detail: string;
  try {
    ({ detail } = await connectSourceOp(ctx, { sourceId, credentials }));
  } catch (e) { return refused(e); }

  // Connecting without importing leaves the user staring at an empty dashboard,
  // so pull the recent window straight away. A failure to START is not a
  // connection failure — the credentials are already verified and saved.
  let first: string;
  try {
    await requestSync(ctx, { sourceId });
    first = "first sync started";
  } catch (e) {
    const r = refused(e);
    first = `connected, but the first sync could not start: ${r.message}`;
  }
  revalidatePath("/sources/connections"); revalidatePath("/");
  return { ok: true, message: `${detail} · ${first}` };
}

export async function testSource(sourceId: string): Promise<ActionResult> {
  const ctx = sessionContext(await currentScope());
  try {
    const r = await testConnection(ctx, { sourceId });
    revalidatePath("/sources/connections");
    return { ok: r.ok, message: r.detail };
  } catch (e) { return refused(e); }
}

/**
 * Start a sync and return immediately; a second one while it runs is refused. The
 * reader's own headers go with it (#82): this request is the reader pressing Sync,
 * and a bank read through the Aggregator treats it as user-present (ADR-0017). A
 * bank on its own API ignores them.
 */
export async function startSync(sourceId: string, range: SyncRange = "recent"): Promise<ActionResult> {
  const ctx = sessionContext(await currentScope());
  try {
    const job = await requestSync(ctx, { sourceId, range, psu: psuHeadersFrom(await headers()) });
    revalidatePath("/"); revalidatePath("/sources/connections");
    return { ok: true, message: `Syncing ${job.label}…` };
  } catch (e) { return refused(e); }
}

export async function disconnectSource(sourceId: string): Promise<ActionResult> {
  const ctx = sessionContext(await currentScope());
  try {
    await disconnectSourceOp(ctx, { sourceId });
    revalidatePath("/sources/connections");
    return { ok: true, message: "Disconnected. Imported data was kept." };
  } catch (e) { return refused(e); }
}

/**
 * Start every connected source, as one job each, then prices once they settle. The
 * "get the latest" control: it re-imports, and the dashboard totals follow because
 * periods are computed on read. Stays on the routine window.
 */
export async function startSyncAll(range: SyncRange = "recent"): Promise<ActionResult> {
  const ctx = sessionContext(await currentScope());
  try {
    const out = await requestSyncAll(ctx, { range, withPrices: true, psu: psuHeadersFrom(await headers()) });
    revalidatePath("/"); revalidatePath("/sources/connections");
    const names = out.skipped.join(", ");
    const started = out.jobs.length;
    if (!started) {
      /* ALREADY RUNNING IS NOT A FAILURE: the running refresh is doing the thing
         that was asked for, and reporting it in red would say otherwise. */
      return { ok: true, message: out.prices === "already-running" ? "Prices are already refreshing." : "Refreshing prices…" };
    }
    const andPrices = out.prices === "after-sources" ? ", then prices" : "";
    return {
      ok: true,
      message: out.skipped.length
        ? `Syncing ${started} source${started === 1 ? "" : "s"}${andPrices} · ${names} already running.`
        : `Syncing ${started} source${started === 1 ? "" : "s"}${andPrices}…`,
    };
  } catch (e) { return refused(e); }
}
