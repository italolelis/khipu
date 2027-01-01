"use client";
import type { ReactNode } from "react";

/* ---------------------------------------------------------------------------
   The overview's greeting, and the timeframe beside it — MyCFO's header, asked
   for by the owner: "Welcome back, Erin" with the months the page is about
   named under it and the picker on the right.

   ABOVE THE HERO CARD, BY NAME. The page contract allows nothing above a figure
   except on the routes in `GREETING_ROUTES` (`lib/page-contract.ts`), and this
   is the one. NOT AN `h1`: "Left over in a typical month" is the page's heading,
   and two would leave a screen reader with two answers to "what is
   this page".

   ONE QUIET LINE (ADR-0048). It was a 28px heading with a sentence under it, louder than
   the label of the figure the page is about. The picker beside it says which months.
--------------------------------------------------------------------------- */

export function Greeting({ name, aside, children }: {
  /** First name, or nothing: never an email address. */
  name?: string;
  /** One short sentence after the greeting, when the window needs one ("Sep 2026 has not closed yet."). */
  aside?: string;
  /** The timeframe picker. */
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
      <p className="text-base text-muted-foreground">
        {name ? `Welcome back, ${name}` : "Welcome back"}{aside && <>. {aside}</>}
      </p>
      {children}
    </div>
  );
}
