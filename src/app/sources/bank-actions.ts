"use server";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { currentScope } from "@/lib/auth/current";
import { OperationNotFound, OperationRefused, PermissionDenied, sessionContext } from "@/services/operation";
import {
  disconnectBank as disconnectBankOp, listBanks, psuHeadersFrom, startBankConsent,
} from "@/services/bank-connections";
import { acceptBankRunningCost, confirmBankKeyRevoked, switchBankToConnection } from "@/services/bank-switch";
import type { Bank } from "@/lib/aggregators/types";

/* ---------------------------------------------------------------------------
   Settings' way to connect a bank through the Aggregator (#82; the screens are
   #83). A CALLER OF THE SERVICE, NOT THE PLACE THE WORK IS DONE (ADR-0009): each
   action resolves the session, calls an Operation, revalidates, and turns a
   refusal into `{ ok, message }`. Finishing a Consent is not here: the bank sends
   the reader to `/banks/callback`, a route handler.

   THE READER'S OWN HEADERS GO WITH A DISCONNECT, as with a sync (`./actions.ts`):
   this request is the reader present, and ending a session is a call the bank
   may want them present for.

   `currentScope()` IS CALLED IN EACH BODY, because `server-action-scope.test.ts`
   looks for it there.
--------------------------------------------------------------------------- */

export type BankActionResult = { ok: boolean; message: string };

function refused(e: unknown): BankActionResult {
  if (e instanceof OperationRefused || e instanceof OperationNotFound || e instanceof PermissionDenied) {
    return { ok: false, message: e.message };
  }
  throw e;
}

/** The banks for a country (default: the residence), for the searchable list. */
export async function listBanksFor(country?: string): Promise<BankActionResult & { country?: string; banks?: Bank[] }> {
  const ctx = sessionContext(await currentScope());
  try {
    const out = await listBanks(ctx, { country });
    return { ok: true, message: `${out.banks.length} banks in ${out.country}.`, ...out };
  } catch (e) { return refused(e); }
}

/**
 * Start a Consent and answer with the URL to send the browser to. `validDays` is
 * optional: absent is the bank's maximum, and longer is clamped to it.
 */
export async function connectBank(
  bank: { name: string; country: string }, validDays?: number,
): Promise<BankActionResult & { url?: string; validUntil?: number }> {
  const ctx = sessionContext(await currentScope());
  try {
    const validUntil = validDays === undefined ? undefined : Math.floor(Date.now() / 1000) + Math.floor(validDays) * 86_400;
    const out = await startBankConsent(ctx, { bank, validUntil });
    return { ok: true, message: `Continue at ${bank.name}.`, url: out.url ?? undefined, validUntil: out.validUntil };
  } catch (e) { return refused(e); }
}

/** End the bank's session and forget it; imported rows stay. `force` goes ahead past a session that will not end. */
export async function disconnectBank(sourceId: string, force = false): Promise<BankActionResult> {
  const ctx = sessionContext(await currentScope());
  try {
    const out = await disconnectBankOp(ctx, { sourceId, force, psu: psuHeadersFrom(await headers()) });
    revalidatePath("/settings"); revalidatePath("/accounts");
    return { ok: true, message: out.message };
  } catch (e) { return refused(e); }
}

/* ------------------------- the bunq switch (#86) ------------------------- */

/** Condition 5: the reader accepts the running cost. */
export async function acceptBankCost(sourceId: string): Promise<BankActionResult> {
  const ctx = sessionContext(await currentScope());
  try {
    await acceptBankRunningCost(ctx, { sourceId });
    revalidatePath("/settings");
    return { ok: true, message: "Running cost accepted." };
  } catch (e) { return refused(e); }
}

/** The switch. Refused, naming each failing condition, unless all five hold: the Operation reads them itself. */
export async function switchBank(sourceId: string): Promise<BankActionResult> {
  const ctx = sessionContext(await currentScope());
  try {
    const out = await switchBankToConnection(ctx, { sourceId });
    revalidatePath("/settings"); revalidatePath("/accounts"); revalidatePath("/transactions");
    return { ok: true, message: out.message };
  } catch (e) { return refused(e); }
}

/** The reader says the retired API key is revoked in the bank's own app: the reminder ends. */
export async function confirmKeyRevoked(sourceId: string): Promise<BankActionResult> {
  const ctx = sessionContext(await currentScope());
  try {
    await confirmBankKeyRevoked(ctx, { sourceId });
    revalidatePath("/settings");
    return { ok: true, message: "Marked done." };
  } catch (e) { return refused(e); }
}
