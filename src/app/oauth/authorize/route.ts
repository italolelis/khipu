import type { NextRequest } from "next/server";
import {
  appCallback, appError, authorizeAgainPath, authorizePath, parseAuthorize, type AuthorizeRequest,
} from "@/lib/auth/app-handoff";
import {
  currentScope, currentSessionCreatedAt, currentSignInProof, EmailUnconfirmedError, NotAuthenticatedError, signInProvider,
} from "@/lib/auth/current";
import { reauthUrl } from "@/lib/auth/recent-sign-in";
import { standalonePage } from "@/lib/auth/standalone-page";
import { assertMayAuthorizeApp, authorizeAppSession } from "@/services/app-sessions";
import { sessionContext, type Ctx } from "@/services/operation";
import { SignInAgain } from "@/services/recent-sign-in";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   WHERE A NATIVE APP SENDS THE PHONE'S BROWSER TO SIGN IN (ADR-0045).

   Outside `/api`, because it reads the web session and `/api` reads no cookie. The
   proxy has already sent a visitor with no session to sign in, and brings them back
   here with the query intact; in single-user mode it has checked the host instead.

   GET ASKS AND POST LETS IN. Another app could claim the redirect's scheme, so the
   reader is asked once, naming the device, before there is a code to send anywhere
   (RFC 8252 § 8.6). Opening the address therefore changes nothing.

   THE BUTTON IS PRESSED FROM KHIPU'S OWN PAGE OR NOT AT ALL. The post must name this
   server as its `Origin`, or another site could submit the form for the reader, which in
   single-user mode needs no cookie; and the page refuses to be framed, or one could be
   laid over it and borrow the click. That is why its referrer policy is `same-origin`:
   under `no-referrer` a browser posts `Origin: null`, and the reader would be refused.

   A SIGN-IN THAT IS NOT RECENT IS REPEATED ONCE. After that the app is told
   `access_denied`, or a provider that never says when the reader signed in would send
   them round for ever.
--------------------------------------------------------------------------- */

const REFUSED_PAGE = standalonePage("Sign-in link refused", "Khipu does not know this app",
  "The link that opened this page is not one the Khipu app makes, so nobody was signed in. " +
  "Open the Khipu app and sign in from there.", { href: "/", label: "Go to Khipu" });

const NOT_OURS_PAGE = standalonePage("Sign-in refused", "Khipu could not tell who asked",
  "This sign-in was not sent from Khipu's own page, so nobody was signed in. " +
  "Open the Khipu app and sign in from there.", { href: "/", label: "Go to Khipu" });

/* A code is in the address: neither the browser's cache nor a later page's Referer may keep it. */
const HEADERS = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
/* A relative Location is the address the browser used, whatever a reverse proxy calls this server. */
const to = (location: string) => new Response(null, { status: 302, headers: { ...HEADERS, location } });
const page = (status: number, html: string) => new Response(html, {
  status, headers: {
    ...HEADERS, "referrer-policy": "same-origin", "content-type": "text/html; charset=utf-8",
    "content-security-policy": "frame-ancestors 'none'", "x-frame-options": "DENY",
  },
});

const askPage = (request: AuthorizeRequest) => standalonePage("Sign in to the Khipu app",
  `Sign in on ${request.deviceName}?`,
  "The Khipu app on this device will be able to see and change everything in your Khipu. " +
  "You can sign it out under Profile. If you did not just open the app to sign in, close this page.",
  { postTo: authorizePath(request), label: "Sign in" });

/** Whether the form was sent from a page of this server, by the name the browser used for it. */
function fromOwnPage(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin || !URL.canParse(origin)) return false;
  /* A chain of proxies lists each name it saw; the first is the browser's. */
  const forwarded = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwarded || (request.headers.get("host") ?? request.nextUrl.host);
  return new URL(origin).host === host.toLowerCase();
}

type Proof = {
  signIn: Awaited<ReturnType<typeof currentSignInProof>>;
  sessionCreatedAt: Awaited<ReturnType<typeof currentSessionCreatedAt>>;
};

/** Reads the request and the sign-in behind it, then answers; every refusal is the same for both methods. */
async function handle(
  request: NextRequest, answer: (ctx: Ctx, asked: AuthorizeRequest, proof: Proof) => Promise<Response>,
): Promise<Response> {
  const parsed = parseAuthorize(new URL(request.url).searchParams);
  if (parsed.kind === "page") return page(400, REFUSED_PAGE);
  if (parsed.kind === "redirect") return to(parsed.to);

  const { state, reauthenticated } = parsed.request;
  const denied = (description: string) => to(appError({ error: "access_denied", description }, state));
  try {
    return await answer(sessionContext(await currentScope()), parsed.request, {
      signIn: await currentSignInProof(), sessionCreatedAt: await currentSessionCreatedAt(),
    });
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

export const GET = (request: NextRequest): Promise<Response> =>
  handle(request, async (ctx, asked, proof) => {
    assertMayAuthorizeApp(ctx, proof);
    return page(200, askPage(asked));
  });

export async function POST(request: NextRequest): Promise<Response> {
  if (!fromOwnPage(request)) return page(403, NOT_OURS_PAGE);
  return handle(request, async (ctx, { codeChallenge, deviceName, state }, proof) => {
    const { code } = await authorizeAppSession(ctx, { codeChallenge, deviceName, mode: signInProvider().mode, ...proof });
    return to(appCallback({ code }, state));
  });
}
