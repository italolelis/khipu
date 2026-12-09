"use server";
import { revalidatePath } from "next/cache";
import { currentScope } from "@/lib/auth/current";
import { sessionContext, OperationRefused } from "@/services/operation";
import {
  generateBankApplicationKey, getBankApplicationPublicKey, removeBankApplication, rotateBankApplicationKey,
  saveBankApplicationId, testBankApplication,
} from "@/services/bank-application";

/* ---------------------------------------------------------------------------
   SETTINGS' WAY TO THE BANK-CONNECTIONS APPLICATION (#81; the card is #83). A CALLER
   OF THE SERVICE, NOT THE PLACE THE WORK IS DONE (ADR-0009): it resolves the
   session, calls an Operation, revalidates, and turns a refusal into the
   `{ ok, message }` the buttons read.

   THE PRIVATE KEY NEVER REACHES THIS FILE. What a generate or a rotate returns is
   the PUBLIC half, for the reader to download; `downloadApplicationPublicKey`
   reads it again later. A refusal's message is a sentence the Service wrote, and
   none of them can contain a key.

   `currentScope()` IS CALLED IN EACH BODY, not hidden in a helper, because
   `server-action-scope.test.ts` looks for it there.
--------------------------------------------------------------------------- */

export type ApplicationActionResult = { ok: boolean; message: string };
export type ApplicationKeyResult = ApplicationActionResult & { publicKey?: string };

/** A refusal is an answer to the reader; anything else is a bug and propagates. */
function refused(e: unknown): ApplicationActionResult {
  if (e instanceof OperationRefused) return { ok: false, message: e.message };
  throw e;
}

const PATHS = ["/settings", "/settings/providers"] as const;
const refresh = () => PATHS.forEach((p) => revalidatePath(p));

export async function generateApplicationKey(): Promise<ApplicationKeyResult> {
  const ctx = sessionContext(await currentScope());
  try {
    const out = await generateBankApplicationKey(ctx, undefined);
    refresh();
    return { ok: true, message: "Key made. Download the public half and upload it in the vendor's console.", publicKey: out.publicKey };
  } catch (e) { return refused(e); }
}

export async function rotateApplicationKey(): Promise<ApplicationKeyResult> {
  const ctx = sessionContext(await currentScope());
  try {
    const out = await rotateBankApplicationKey(ctx, undefined);
    refresh();
    return { ok: true, message: out.application.stateDetail ?? "New key made.", publicKey: out.publicKey };
  } catch (e) { return refused(e); }
}

/** The public half again, for a reader who lost the download. Never the private one. */
export async function downloadApplicationPublicKey(): Promise<ApplicationKeyResult> {
  const ctx = sessionContext(await currentScope());
  try {
    const key = await getBankApplicationPublicKey(ctx, undefined);
    return { ok: true, message: `${key.keyType} public key.`, publicKey: key.publicKey };
  } catch (e) { return refused(e); }
}

export async function saveApplicationId(appId: string): Promise<ApplicationActionResult> {
  const ctx = sessionContext(await currentScope());
  try {
    await saveBankApplicationId(ctx, { appId });
    refresh();
    return { ok: true, message: "Application id saved. Press Test to check it." };
  } catch (e) { return refused(e); }
}

/** Test the application. `redirectUrl` is the URL Settings shows for the reader to whitelist. */
export async function testApplication(country?: string, redirectUrl?: string): Promise<ApplicationActionResult> {
  const ctx = sessionContext(await currentScope());
  try {
    const out = await testBankApplication(ctx, { country, redirectUrl });
    refresh();
    return { ok: out.ok, message: out.detail };
  } catch (e) { return refused(e); }
}

export async function removeApplication(force = false): Promise<ApplicationActionResult> {
  const ctx = sessionContext(await currentScope());
  try {
    const out = await removeBankApplication(ctx, { force });
    refresh(); revalidatePath("/");
    return { ok: true, message: out.message };
  } catch (e) { return refused(e); }
}
