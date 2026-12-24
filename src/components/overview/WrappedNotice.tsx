"use client";
import Link from "next/link";
import { useState } from "react";
import { Gift, X } from "lucide-react";
import { Section } from "@/components/ui/section";
import { Button } from "@/components/ui/button";
import { TONE_TINT } from "@/components/ui/tone";
import { dismissWrappedNoticeAction } from "@/app/insights/wrapped/actions";

/* ---------------------------------------------------------------------------
   THE OVERVIEW'S ONE WRAPPED NOTICE (#161, proposal § 12).

   WHETHER IT SHOWS IS THE SERVICE'S DECISION (`getWrappedYears`): from the day
   after the Wrapped cutoff, for the newest open year, until the reader wraps it or
   dismisses it. This draws a year it was handed and nothing else.

   UNDER THE FIGURES AND OUTSIDE THE LEAD CARD. The owner moved every notice out of
   the score card ("way too verbose"), and the page contract puts nothing above the
   figure. It is a card of its own, one line, in the cockpit's middle column (see
   `Overview`), so it costs the 160-word budget about seven words and no figure moves.

   DISMISS HIDES IT AT ONCE AND WRITES THE DISMISSAL. No refresh: re-rendering the
   whole Overview to take one card away would be the cost AGENTS.md § Performance
   warns about. A failed write still hides it here; the next visit shows it again,
   which is the honest outcome of a dismissal that was not stored.
--------------------------------------------------------------------------- */

export function WrappedNotice({ year }: { year: number }) {
  const [gone, setGone] = useState(false);
  if (gone) return null;
  const dismiss = () => {
    setGone(true);
    void dismissWrappedNoticeAction(year);
  };
  return (
    <div data-slot="wrapped-notice">
      <Section
        title={`Your ${year} is ready to wrap`}
        icon={Gift} iconTone="pos"
        className={TONE_TINT.brand}
        actions={
          <>
            <Button asChild size="sm">
              <Link href={`/insights/wrapped/${year}`}>Open</Link>
            </Button>
            <Button size="sm" variant="ghost" onClick={dismiss}>
              <X className="size-3.5" aria-hidden /> Dismiss
            </Button>
          </>
        }
      />
    </div>
  );
}
