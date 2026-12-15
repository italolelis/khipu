import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { currentSessionClaims } from "@/lib/auth/current";
import { LINK_COOKIE, LINK_NOTICE_COOKIE, LINK_NOTICE_VALUE, intentSpent, linkDestination } from "@/lib/auth/link-google";
import { completeGoogleLink } from "@/services/sign-in-methods";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   WHERE AUTH0 SENDS THE BROWSER ONCE GOOGLE HAS ANSWERED (khipu-private#310). A route handler
   and not a page: a page would resolve the session to a Khipu user before this
   ran, and the session here is Google's, which names nobody yet. Resolving it
   first would mint an empty Khipu for it. The Service redeems the one-time intent
   held in the cookie, and only then is the Google login attached, to whoever
   STARTED the link.

   THE COOKIE IS CLEARED WHEN ITS INTENT WAS SPENT, so a secret is never offered twice, and
   NOT when the session was not Google's (X-edc7a27576): that GET can come from any site, and
   clearing the cookie for it would let a page the person opened cancel their own link. On
   success the person goes to /account, now signed in with Google and still in
   their own Khipu. With NO intent to finish (a direct visit, or a top-level GET from
   another site) nothing is changed and the session is left alone: a quiet message on
   /account. After a SPENT intent that is refused, the Google session is ended: left
   alone, the next page would sign it in as a brand-new empty Khipu, and the person
   would think their data had gone. `linkDestination` is that decision.
--------------------------------------------------------------------------- */

export async function GET(request: NextRequest) {
  const jar = await cookies();
  const secret = jar.get(LINK_COOKIE)?.value ?? null;

  const claims = await currentSessionClaims();
  const back = (to: string) => NextResponse.redirect(new URL(to, request.url));
  if (!claims) return back("/auth/login");

  const outcome = await completeGoogleLink({ kind: "SESSION" }, { secret, ...claims });
  if (intentSpent(outcome)) jar.delete({ name: LINK_COOKIE, path: "/account" });
  const { to, signOut } = linkDestination(outcome);
  if (signOut) {
    jar.set({ name: LINK_NOTICE_COOKIE, value: LINK_NOTICE_VALUE, path: "/login", maxAge: 120, httpOnly: true, sameSite: "lax" });
  }
  return back(to);
}
