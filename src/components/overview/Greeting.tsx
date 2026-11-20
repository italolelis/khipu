"use client";
import type { ReactNode } from "react";

/* ---------------------------------------------------------------------------
   The overview's greeting, and the timeframe beside it — MyCFO's header, asked
   for by the owner: "Welcome back, Erin" with the months the page is about
   named under it and the picker on the right.

   ABOVE THE HERO CARD, BY NAME. The page contract allows nothing above a figure
   except on the routes in `GREETING_ROUTES` (`lib/page-contract.ts`), and this
   is the one. NOT AN `h1`: the score card's "Financial health" is the page's
   heading, and two would leave a screen reader with two answers to "what is
   this page".

   THE SUBTITLE SAYS WHAT THE TIMEFRAME MOVES — where the money went — and not
   "your financial picture", because the score beside it does not follow the
   picker, and a sentence promising otherwise would make the score look broken
   on every other window.
--------------------------------------------------------------------------- */

export function Greeting({ name, over, aside, children }: {
  /** First name, or nothing: never an email address. */
  name?: string;
  /** The window, as words: "the last 12 months", "this year", "May–Jun 2026". */
  over: string;
  /** One short line after the sentence, when the window needs one ("Sep 2026 has not closed yet."). */
  aside?: string;
  /** The timeframe picker. */
  children: ReactNode;
}) {
  return (
    /* THE PICKER SITS ON THE TITLE'S LINE, top-aligned with "Welcome back", as
       MyCFO draws it. Aligned to the bottom of the block it floated beside the
       subtitle, and the owner read it as disconnected from the page it scopes. */
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="font-display text-[28px] leading-tight font-semibold tracking-tight sm:text-[30px]">
          {name ? `Welcome back, ${name}` : "Welcome back"}
        </p>
        <p className="text-[13px] text-muted-foreground">
          Here&apos;s where your money went over {over}.{aside && <> {aside}</>}
        </p>
      </div>
      <div className="sm:mt-1">{children}</div>
    </div>
  );
}
