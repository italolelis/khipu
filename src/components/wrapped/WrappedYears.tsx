import { ArrowRight } from "lucide-react";
import Link from "next/link";

/* ---------------------------------------------------------------------------
   One row per open Wrapped year, newest first, each a link to its story (#161).

   ONE COMPONENT FOR THE TWO PLACES THAT LIST THEM (#172): Account's Wrapped tab,
   which is the list's home now, and Insights until it leaves core. Two copies of
   a six-line list would have drifted on the first edit, and the smoke suite finds
   the rows by `data-slot="wrapped-years"` on either page.
--------------------------------------------------------------------------- */

export function WrappedYears({ years }: { years: { year: number; wrapped: boolean }[] }) {
  return (
    <ul data-slot="wrapped-years" className="flex flex-col gap-1.5">
      {years.map((w) => (
        <li key={w.year}>
          <Link href={`/account/wrapped/${w.year}`}
            className="flex items-center gap-3 rounded-lg bg-surface-2 px-3 py-2 text-[13px] hover:bg-muted">
            <span className="font-medium tnum">{w.year}</span>
            <span className="text-muted-foreground">{w.wrapped ? "Wrapped" : "Ready to wrap"}</span>
            <ArrowRight className="ml-auto size-3.5 text-muted-foreground" aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  );
}
