import type { Metadata } from "next";
import Link from "next/link";
import { Wordmark } from "@/components/ui/wordmark";
import { signInProvider } from "@/lib/auth/current";
import { Privacy } from "@/views/Privacy";

export const metadata: Metadata = { title: "Privacy · Khipu" };
export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   /privacy, readable without signing in. khipu-private#308.

   OUTSIDE `(dashboard)` ON PURPOSE: that layout loads the signed-in user's
   profile and would throw for a visitor with no session. This route reads
   nothing, so it is a centred column with the wordmark and no rail, and
   `proxy.ts` lets this one literal path through.

   DYNAMIC, NOT STATIC (khipu-private#394): the page names the configured sign-in provider, and
   that is read from the server's environment at start-up. Prerendered, it would
   carry whatever the BUILD's environment said — an image built without OIDC
   variables would tell an OIDC deployment's readers that Auth0 holds their email.

   The content and the code each claim was checked against are in
   `views/Privacy.tsx`.
--------------------------------------------------------------------------- */

export default function PrivacyPage() {
  return (
    <main className="mx-auto flex w-full max-w-[680px] flex-col gap-7 px-5 py-10 pb-24 sm:px-7">
      <Link href="/" aria-label="Khipu, back to the app" className="w-fit text-[22px]">
        <Wordmark />
      </Link>
      <Privacy signIn={signInProvider()} />
    </main>
  );
}
