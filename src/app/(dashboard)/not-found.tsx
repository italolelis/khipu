import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Failure } from "@/components/chrome/failure";

/* ---------------------------------------------------------------------------
   A record that is not there, or is not yours.

   THIS IS THE BODY `notFound()` HAS BEEN RENDERING ALL ALONG — except that
   until this file existed, the nearest boundary was Next's built-in one, which
   is an unstyled page outside the app shell with no way back into it. Both call
   sites are records reached by id: `property/[id]` and `equity/[id]`.

   NOT FOUND AND NOT YOURS ARE THE SAME SCREEN, deliberately. Both routes look
   the record up WITHIN the reader's own scope, so an id belonging to somebody
   else is indistinguishable from an id belonging to nobody — which is the point.
   Answering "that exists, but not for you" would confirm the row exists, and
   `requireOwned` in lib/scope.ts already takes the same line on the write path:
   "Not found, or not yours."

   THE STATUS IS 200 AND THAT IS KNOWN. Measured, not assumed — /nosuchpage
   returns a real 404 while /property/9999 returns 200 with this body, because
   the route group has a `loading.tsx`, which makes a Suspense boundary, so Next
   flushes the shell before the page component runs and the status is committed
   before `notFound()` is called. Removing the shared loading state to fix a
   status code nothing in a single-user self-hosted app reads would be the wrong
   trade. Recorded here as well as at the call sites, because this is where
   somebody investigating the status would look.
--------------------------------------------------------------------------- */

export default function DashboardNotFound() {
  return (
    <Failure
      kind="missing"
      title="That record is not here."
      actions={
        <Button size="sm" variant="outline" asChild>
          <Link href="/">Back to the overview</Link>
        </Button>
      }
    >
      <p>
        Either it never existed, or it was deleted, or the link belongs to a different
        account. Khipu does not distinguish between those — saying which would confirm
        something about a record you cannot see.
      </p>
      <p>Everything else is still in the menu.</p>
    </Failure>
  );
}
