import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ProviderSignIn } from "@/views/ProviderSignIn";
import { signInVisitor, signInProvider } from "@/lib/auth/current";
import { handoffs } from "@/lib/auth/handoff";
import { LINK_NOTICE_COOKIE, LINK_NOTICE_VALUE, LINK_REFUSED_SIGNED_OUT } from "@/lib/auth/link-google";
import { safeReturnTo } from "@/lib/auth/passwordless-flow";
import { SignIn } from "@/views/SignIn";

export const metadata: Metadata = { title: "Sign in · Khipu" };
export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   /login, outside the dashboard group on purpose: that layout resolves a Scope
   and a visitor with no session has none. `proxy.ts` lets this one literal path
   through with no session. khipu-private#306.

   SELF-HOSTED MODE HAS NO SUCH PAGE: with no sign-in provider configured (Auth0 or
   OIDC) there is nothing to sign in to, so the route sends the visitor to the app, which signs them in as it
   always has. A VISITOR WITH A SESSION IS SENT HOME too, and the dashboard says
   whether they are waiting for an email to be confirmed.
--------------------------------------------------------------------------- */

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ returnTo?: string }> }) {
  if ((await signInVisitor()) !== "anonymous") redirect("/");
  const returnTo = safeReturnTo((await searchParams).returnTo);
  if (signInProvider().mode === "oidc") return <ProviderSignIn returnTo={returnTo} />;
  /* The text is ours; the cookie only says whether to show it. */
  const refused = (await cookies()).get(LINK_NOTICE_COOKIE)?.value === LINK_NOTICE_VALUE;
  return <SignIn mode="login" returnTo={returnTo} links={handoffs("login", returnTo)}
    notice={refused ? LINK_REFUSED_SIGNED_OUT : undefined} />;
}
