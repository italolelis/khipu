import type { NextRequest } from "next/server";
import { appCallback, appError, authorizeAgainPath, parseAuthorize } from "@/lib/auth/app-handoff";
import {
  currentScope, currentSessionCreatedAt, currentSignInProof, EmailUnconfirmedError, NotAuthenticatedError, signInProvider,
} from "@/lib/auth/current";
import { reauthUrl } from "@/lib/auth/recent-sign-in";
import { standalonePage } from "@/lib/auth/standalone-page";
import { authorizeAppSession } from "@/services/app-sessions";
import { sessionContext } from "@/services/operation";
import { SignInAgain } from "@/services/recent-sign-in";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   WHERE A NATIVE APP SENDS THE PHONE'S BROWSER TO SIGN IN (ADR-0045).

   Outside `/api`, because it reads the web session and `/api` reads no cookie. The
   proxy has already sent a visitor with no session to sign in, and brings them back
   here with the query intact; in single-user mode it has checked the host instead.

   IT ANSWERS WITH A REDIRECT AND ASKS NOTHING. There is no consent page: the redirect
   is a link only the app can claim, so another site opening this address gets nothing
   back (RFC 8252 § 8.6), and the code it caused is useless without the verifier.

   A SIGN-IN THAT IS NOT RECENT IS REPEATED ONCE. After that the app is told
   `access_denied`, or a provider that never says when the reader signed in would send
   them round for ever.
--------------------------------------------------------------------------- */

const REFUSED_PAGE = standalonePage("Sign-in link refused", "Khipu does not know this app",
  "The link that opened this page is not one the Khipu app makes, so nobody was signed in. " +
  "Open the Khipu app and sign in from there.", { href: "/", label: "Go to Khipu" });

/* A code is in the address: neither the browser's cache nor a later page's Referer may keep it. */
const HEADERS = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
/* A relative Location is the address the browser used, whatever a reverse proxy calls this server. */
const to = (location: string) => new Response(null, { status: 302, headers: { ...HEADERS, location } });

export async function GET(request: NextRequest): Promise<Response> {
  const parsed = parseAuthorize(new URL(request.url).searchParams);
  if (parsed.kind === "page") {
    return new Response(REFUSED_PAGE, {
      status: 400, headers: { ...HEADERS, "content-type": "text/html; charset=utf-8" },
    });
  }
  if (parsed.kind === "redirect") return to(parsed.to);

  const { codeChallenge, deviceName, state, reauthenticated } = parsed.request;
  const denied = (description: string) => to(appError({ error: "access_denied", description }, state));
  try {
    const { code } = await authorizeAppSession(sessionContext(await currentScope()), {
      codeChallenge, deviceName, mode: signInProvider().mode,
      signIn: await currentSignInProof(), sessionCreatedAt: await currentSessionCreatedAt(),
    });
    return to(appCallback({ code }, state));
  } catch (e) {
    if (e instanceof EmailUnconfirmedError) return denied("Confirm your email address first, then sign in again.");
    if (e instanceof SignInAgain || e instanceof NotAuthenticatedError) {
      return reauthenticated
        ? denied("The sign-in provider did not confirm a recent sign-in.")
        : to(reauthUrl(authorizeAgainPath(parsed.request)));
    }
    console.error("app sign-in failed:", e);
    return to(appError({ error: "server_error", description: "Khipu could not sign this device in." }, state));
  }
}
