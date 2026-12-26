"use client";
import { Gift } from "lucide-react";
import { Empty, Section } from "@/components/ui/section";
import { WrappedYears } from "./WrappedYears";

/* ---------------------------------------------------------------------------
   Account → Wrapped's one card (#172): the years, or what happens before there
   are any.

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
        ? <WrappedYears years={years} />
        : <Empty>You have no years to wrap yet. Your first one appears here shortly before the year ends.</Empty>}
    </Section>
  );
}
