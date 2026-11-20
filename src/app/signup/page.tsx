import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { signInVisitor } from "@/lib/auth/current";
import { handoffs } from "@/lib/auth/handoff";
import { safeReturnTo } from "@/lib/auth/passwordless-flow";
import { SignIn } from "@/views/SignIn";

export const metadata: Metadata = { title: "Create your Khipu" };
export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   /signup: the same view as /login in its sign-up wording. See `app/login` for
   why it sits outside the dashboard group and what the redirects are. khipu-private#306.
--------------------------------------------------------------------------- */

export default async function SignupPage({ searchParams }: { searchParams: Promise<{ returnTo?: string }> }) {
  if ((await signInVisitor()) !== "anonymous") redirect("/");
  const returnTo = safeReturnTo((await searchParams).returnTo);
  return <SignIn mode="signup" returnTo={returnTo} links={handoffs("signup", returnTo)} />;
}
