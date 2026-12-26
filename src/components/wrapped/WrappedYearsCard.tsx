"use client";
import { ArrowRight, Gift } from "lucide-react";
import Link from "next/link";
import { Empty, Section } from "@/components/ui/section";

/* ---------------------------------------------------------------------------
   Account → Wrapped's one card (#172): one row per open Wrapped year, newest
   first, each a link to its story (#161), or what happens before there are any.

   THE LIST IS INLINE. It was its own component while two pages listed the years,
   Account's Wrapped tab and Insights; Insights left core (#172) and Account is the
   only host, so a second file bought nothing. The smoke suite finds the rows by
   `data-slot="wrapped-years"`.

   A CLIENT FILE ONLY BECAUSE `Section` IS ONE. Its `icon` is a component, and a
   server page cannot pass a function to a client component: the first version
   built `<Section icon={Gift}>` in the page and the route failed to render with
   "Functions cannot be passed directly to Client Components". The icon is chosen
   here, on the client side of the boundary, and the page passes plain data.
--------------------------------------------------------------------------- */

export function WrappedYearsCard({ years }: { years: { year: number; wrapped: boolean }[] }) {
  return (
    <Section
      icon={Gift}
      title="Wrapped"
      description="Your year in money, one card at a time. Open a year to play it or share a card as an image."
    >
      {years.length > 0
        ? (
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
        )
        : <Empty>You have no years to wrap yet. Your first one appears here shortly before the year ends.</Empty>}
    </Section>
  );
}
