"use server";
import { revalidatePath } from "next/cache";
import { currentScope } from "@/lib/auth/current";
import { OperationRefused, sessionContext } from "@/services/operation";
import { setManualMarketValue } from "@/services/portfolio";

/**
 * Set a position's current market value by hand, or clear it with `null`.
 *
 * A caller of the Service since khipu-private#251: what is validated, what is stored (a
 * figure marked `manual`, so the next price sync leaves it alone) and why is in
 * `services/portfolio.ts` § setManualMarketValue. This keeps `currentScope()`,
 * `revalidatePath` and the `{ ok, message }` shape the positions table reads.
 */
export async function setMarketValue(id: number, value: number | null) {
  const scope = await currentScope();
  try {
    const r = await setManualMarketValue(sessionContext(scope), { id, value });
    revalidatePath("/");
    return { ok: true as const, message: r.message };
  } catch (e) {
    if (e instanceof OperationRefused) return { ok: false as const, message: e.message };
    throw e;
  }
}
