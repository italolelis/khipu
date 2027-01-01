import { NextResponse, type NextRequest } from "next/server";
import { currentScope } from "@/lib/auth/current";
import { OperationRefused, sessionContext } from "@/services/operation";
import { bankConsentReturnUrl, BankConsentRefused, completeBankConsent, psuHeadersFrom } from "@/services/bank-connections";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   WHERE THE READER'S BANK SENDS THEM BACK (spec #73 § Consent callback, #82).
   Its URL is `APP_BASE_URL` + `/banks/callback` (`lib/aggregators/redirect.ts`),
   the exact string the reader whitelists in their application. IT DID NOT MOVE WITH
   CONNECTIONS (#116): the registered address is this route's, and only where the
   reader lands afterwards changed.

   A THIN DRIVING ADAPTER (ADR-0009): it resolves the session, reads the query the
   bank sent (`state`, `code`, or `error` and `error_description`), hands them and
   the reader's own headers to `completeBankConsent`, and redirects to Sources'
   Connections tab with a CODE (`lib/aggregators/consent-reason.ts`), never the Service's sentence: the
   page owns the wording, so a crafted link cannot put its own text on Connections. Verifying and spending the state, completing the Consent,
   storing it and starting the full-history pull are all the Service's.

   THE SESSION IS THE READER'S, NOT THE STATE'S. The bank's redirect is a top-level
   GET, so the lax session cookie comes with it, and the state is spent only
   within this reader's scope: a state from someone else's link finds nothing.
   `src/proxy.ts` sends a request with no session to sign in, as for any page.

   A CONSENT THE NATIVE APP STARTED NEVER REACHES THIS ROUTE (#192, ADR-0045): the proxy
   forwards it to the app first, whatever session the browser holds.

   A REFUSAL IS A SENTENCE ON CONNECTIONS, NEVER A 500: a reused, expired or unknown
   state, a reader who declined at the bank, a code the vendor refused. Anything
   else is a bug and propagates.
--------------------------------------------------------------------------- */

export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams;
  const ctx = sessionContext(await currentScope());
  try {
    const out = await completeBankConsent(ctx, {
      state: q.get("state"), code: q.get("code"), error: q.get("error"), errorDescription: q.get("error_description"),
      psu: psuHeadersFrom(request.headers),
    });
    return NextResponse.redirect(bankConsentReturnUrl(request.url, { reason: out.reason, sourceId: out.sourceId }));
  } catch (e) {
    if (!(e instanceof OperationRefused)) throw e;
    return NextResponse.redirect(bankConsentReturnUrl(request.url, { reason: e instanceof BankConsentRefused ? e.reason : "vendor-error" }));
  }
}
