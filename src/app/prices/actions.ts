"use server";
import { revalidatePath } from "next/cache";
import { currentScope } from "@/lib/auth/current";
import { OperationRefused, sessionContext } from "@/services/operation";
import { getBenchmark, getSecurities, setBenchmark as setBenchmarkOp, setSecuritySymbol as setSymbolOp } from "@/services/prices";

export type PriceActionResult = { ok: boolean; message: string };

/** Correct a mapping the provider got wrong. Verified before it is stored. */
export async function setSecuritySymbol(securityId: string, symbol: string): Promise<PriceActionResult> {
  const scope = await currentScope();
  try {
    const r = await setSymbolOp(sessionContext(scope), { id: securityId, symbol });
    revalidatePath("/settings"); revalidatePath("/");
    return { ok: true, message: r.message };
  } catch (e) {
    if (e instanceof OperationRefused) return { ok: false, message: e.message };
    throw e;
  }
}

export async function securitiesView() {
  const scope = await currentScope();
  return (await getSecurities(sessionContext(scope), undefined)).securities;
}

/** Which index the growth chart compares against. */
export async function setBenchmark(symbol: string, label: string): Promise<PriceActionResult> {
  const scope = await currentScope();
  try {
    const r = await setBenchmarkOp(sessionContext(scope), { symbol, label });
    revalidatePath("/");
    return { ok: true, message: r.message };
  } catch (e) {
    if (e instanceof OperationRefused) return { ok: false, message: e.message };
    throw e;
  }
}

/**
 * Global market data — the benchmark list is the same for everyone.
 *
 * IT STILL RESOLVES A SCOPE, AND THAT IS THE WHOLE POINT OF THE CALL. This was
 * the one export in this file that did not, because the answer depends on no
 * user, so it answered a caller with no session at all. "Every action here
 * resolves a scope first" is a property of the file a reader can check once;
 * one export short of it is a property nobody can check without reading every
 * export. `server-action-scope.test.ts` and `benchmark-options.test.ts` hold it.
 */
export async function benchmarkOptions() {
  const scope = await currentScope();
  return (await getBenchmark(sessionContext(scope), undefined)).available;
}
