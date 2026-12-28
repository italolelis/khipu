/* ---------------------------------------------------------------------------
   WHERE THE BANK'S ANSWER GOES WHEN A NATIVE APP STARTED THE CONSENT (#192, ADR-0045).

   Every Consent comes back to `/banks/callback`, the one address the reader whitelisted.
   For one an app started, the browser that lands there is the phone's: it may hold no
   Khipu session, or another reader's. So this is asked by `proxy.ts` BEFORE it looks for a
   session, and the answer is forwarded to the app's fixed address, where the app completes
   it as its own reader.

   IT ONLY FORWARDS. The state is not spent and the bank is not asked: that is
   `completeBankConsent`, inside the caller's scope, so whoever ends up holding the link can
   do nothing with it in a Khipu that is not the starter's. A state no app started, and one
   nobody issued, get the same null, and the request goes on as it always did.

   A MODULE OF ITS OWN because the proxy runs on every request and imports it:
   `./bank-connections.ts` would bring the importer and every Source adapter along.
--------------------------------------------------------------------------- */
import { createHash } from "node:crypto";
import { CONSENT_CALLBACK_PATH } from "@/lib/aggregators/redirect";
import { appCallback } from "@/lib/auth/app-handoff";
import { globalScope } from "@/lib/scope";

/** What is stored of a state. The raw value is only ever in the redirect. */
export const hashConsentState = (state: string): string => createHash("sha256").update(state, "utf8").digest("hex");

/* An OAuth error code, as the bank sends one. Anything else is somebody's text, and no text
   travels to the app: `error_description` is dropped for the same reason. */
const ERROR_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * Where to send a request instead: the app's address with `state` and `code` (or `error`).
 * Null for any address but the callback's, asking the store nothing, and for a state no app started.
 */
export async function appConsentReturn(
  { pathname, searchParams: query }: { pathname: string; searchParams: URLSearchParams },
): Promise<string | null> {
  if (pathname !== CONSENT_CALLBACK_PATH) return null;
  /* Trimmed as `completeBankConsent` trims it, so both look for the same row. */
  const state = query.get("state")?.trim();
  if (!state) return null;
  /* scope-audit: reaches the client directly because the browser may hold no session, or
     another reader's: a read by hash equality of one yes or no, never of whose it is (ADR-0045). */
  if (!(await globalScope().shared.consentReturns.startedByApp(hashConsentState(state)))) return null;
  const error = query.get("error");
  const code = query.get("code");
  if (error) return appCallback({ error: ERROR_CODE.test(error) ? error : "server_error" }, state);
  return appCallback(code ? { code } : {}, state);
}
