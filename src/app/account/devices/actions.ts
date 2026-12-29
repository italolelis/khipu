"use server";
import { currentScope } from "@/lib/auth/current";
import { endAppSession } from "@/services/app-sessions";
import { readerMessage, sessionContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   Signing a device out from the account page (ADR-0045). A caller of the
   `app-sessions` Service; the list is read by the page itself.

   `currentScope()` IS CALLED IN THE BODY for `server-action-scope.test.ts`, and
   there is no `revalidatePath`: the list refreshes through `useRefresh()`.
--------------------------------------------------------------------------- */

export async function signOutDevice(id: string): Promise<{ ok: boolean; message: string }> {
  const ctx = sessionContext(await currentScope());
  try {
    await endAppSession(ctx, { id });
    return { ok: true, message: "Signed out." };
  } catch (e) {
    return { ok: false, message: readerMessage(e) };
  }
}
