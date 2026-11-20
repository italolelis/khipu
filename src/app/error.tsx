"use client";

import { useEffect } from "react";
import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Digest, Failure } from "@/components/chrome/failure";

/* ---------------------------------------------------------------------------
   The chrome itself could not be built.

   WHY THIS IS A SECOND ERROR FILE. `(dashboard)/error.tsx` catches a page. It
   cannot catch `(dashboard)/layout.tsx`, because a boundary wraps its layout's
   children and not the layout — and the layout is where the three things that
   decide whether the app can render at all happen: `currentScope()`,
   `getDbStats()` and `getProfile()`. A failure there means no rail, no app bar
   and no section to go back to, so this file renders its own centred shell
   rather than assuming any of that exists.

   THE THREE WAYS TO GET HERE, and they are worth naming because the reader can
   act on two of them:

     NOT SIGNED IN     `proxy.ts` redirects an anonymous visitor to /login
                       before a page renders, so this is the narrow case where a
                       session expired between that check and this render. The
                       fix is to sign in again, and the link below does it.

     AMBIGUOUS USER    Several users in the database and no sign-in configured, so
                       `currentUserId()` refuses to guess which one is asking.
                       That refusal is the multi-tenancy design working, not
                       breaking — docs/concepts/multi-tenancy.md § The seam — and the fix is
                       configuration, not a retry.

     THE DATABASE      Missing, locked or unreadable at `data/khipu.db`.

   AND WHY THE COPY DOES NOT NAME WHICH. It cannot: in production Next replaces
   the message of a server-component throw before it reaches this component, so
   branching on `error.message` would work in development and quietly stop
   working in the build that matters. Listing the three and letting the reader
   recognise theirs is honest at both. `Digest` carries the reference that ties
   this screen to the full error in the server log.
--------------------------------------------------------------------------- */

export default function AppError({
  error, reset,
}: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);

  return (
    <div className="flex min-h-dvh items-center justify-center px-5 py-16">
      <Failure
        kind="error"
        title="Khipu could not start this page."
        actions={<>
          <Button size="sm" onClick={reset}><RotateCw /> Try again</Button>
          {/* A PLAIN ANCHOR, NOT `Link`. /login is a full-page navigation
              handled by the proxy and outside the router's world — the same
              reasoning the app bar and StatusBar already apply to /auth/logout. */}
          <Button size="sm" variant="outline" asChild><a href="/login">Sign in again</a></Button>
        </>}
      >
        <p>
          The failure is in the shell rather than in one section, so there is nothing
          underneath it to fall back to. Nothing was written — this happened while reading.
        </p>
        <p>Three things reach this screen, and two of them you can fix:</p>
        <ul className="ml-4 flex list-disc flex-col gap-1.5">
          <li><strong>Your session expired.</strong> Sign in again.</li>
          {/* NO PROVIDER IS NAMED ON A SCREEN (the owner, 2026-10-12). The variables
              to set are in the server log, under the digest below, and in docs/self-hosting/deploy.md. */}
          <li>
            <strong>Several people have data here and sign-in is not set up</strong>, so there is
            no way to tell which of them is asking and Khipu refuses to guess. Set up sign-in, or
            run it for one person.
          </li>
          <li>
            <strong>The database could not be read</strong> at{" "}
            <code className="text-[11.5px]">data/khipu.db</code>. If it is a fresh clone, run{" "}
            <code className="text-[11.5px]">npm run db:push</code>.
          </li>
        </ul>
        <Digest digest={error.digest} />
      </Failure>
    </div>
  );
}
