"use client";

import { useEffect } from "react";
import Link from "next/link";
import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Digest, Failure } from "@/components/chrome/failure";

/* ---------------------------------------------------------------------------
   One section failed to read. The rest of the app has not.

   THE POINT IS THAT THE NAV DOES NOT GO — the same argument `loading.tsx` makes
   one file over, and for the same reason. This boundary sits inside the
   dashboard layout, so a page that throws replaces only the content: the rail,
   the app bar and every other section stay reachable. Before this file existed,
   a single failing query took the whole window to Next's default error screen,
   which is unstyled, outside the app, and offers no way back other than the
   browser's back button.

   IT DOES NOT CATCH THE LAYOUT. A boundary wraps its layout's CHILDREN, not the
   layout itself, and `(dashboard)/layout.tsx` is where `currentScope()` runs —
   so an authentication failure lands one level up, in `app/error.tsx`, which is
   why that file exists separately and carries different words.

   RETRY IS OFFERED BECAUSE IT IS OFTEN THE ANSWER. Every route here is
   `force-dynamic` and reads SQLite on each request; a write holding the database
   lock, or a sync mid-flight, produces a real failure that is gone a second
   later. `reset()` re-renders the segment without a full page load, so the cost
   of trying is one query.
--------------------------------------------------------------------------- */

export default function DashboardError({
  error, reset,
}: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    /* THE SERVER LOG IS THE RECORD, not this. In production the message here is
       already a placeholder Next substituted, so logging it clientside adds a
       line that says nothing — but in development it is the real error, and
       having it in the browser console beside the component stack is how this
       gets diagnosed without switching windows. */
    console.error(error);
  }, [error]);

  return (
    <Failure
      kind="error"
      title="This section could not be read."
      actions={<>
        <Button size="sm" onClick={reset}><RotateCw /> Try again</Button>
        <Button size="sm" variant="outline" asChild>
          <Link href="/">Back to the overview</Link>
        </Button>
      </>}
    >
      <p>
        Nothing was changed and nothing was lost — a read failed, and reads do not write.
        Your other sections are unaffected and still in the menu.
      </p>
      <Digest digest={error.digest} />
    </Failure>
  );
}
