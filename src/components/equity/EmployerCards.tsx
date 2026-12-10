"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Logo } from "@/components/ui/logo";
import { TONE_TEXT } from "@/components/ui/tone";
import { Money } from "@/components/ui/money";
import { cn } from "@/lib/utils";
import type { EquityPresentation } from "@/lib/equity-present";

/* ---------------------------------------------------------------------------
   The same total, split by company, above the chart it belongs to.

   A SINGLE FIGURE ANSWERS "HOW MUCH" AND NOT "FROM WHERE". A reader with grants
   from three employers is looking at three different guesses of very different
   quality — one priced by a round last week, one by a figure they typed in 2023,
   one not priced at all — and one number cannot say which. A card each can.

   AND IT IS WHERE THE MISSING PRICE BECOMES VISIBLE. An employer with nothing on
   file simply vanished from a total; here it keeps its card and says what is
   missing, which is the difference between a gap and an invitation.

   THE LOGO IS FETCHED FROM THAT COMPANY'S OWN DOMAIN AND NOWHERE ELSE. See
   `lib/subscriptions/logo.ts`: a third-party logo service would mean handing a
   list of where the reader has worked to a company they have no relationship
   with, and an employment history is a more sensitive list than a subscription
   one. The letter mark is the DEFAULT rather than a failure state — most
   employers will never have a site on file, and a row where two cards carry
   artwork and three carry holes reads as a loading error.

   NO PERCENTAGE CHANGE, WHICH THE COMPARABLE PUTS HERE. Its card reads
   "$1.7M +100.0% ▲", and a hundred per cent against what is the question: a
   private valuation has no series to move along, so the change is against the
   day the reader first typed a price. That is a fact about their data entry
   dressed as a fact about the company.
--------------------------------------------------------------------------- */

export function EmployerCards({ data }: { data: EquityPresentation }) {
  const { byEmployer, only, total, baseCurrency } = data;
  const pathname = usePathname();
  const params = useSearchParams();

  /* THE LINK KEEPS EVERY OTHER PARAMETER. The rail's reading is in the query
     too, so building the href from scratch would silently send a reader on the
     Employers reading back to Grants. */
  const href = (id: number | null) => {
    const next = new URLSearchParams(params.toString());
    if (id === null) next.delete("employer"); else next.set("employer", String(id));
    const q = next.toString();
    return q ? `${pathname}?${q}` : pathname;
  };

  /* ONE COMPANY NEEDS NO BREAKDOWN. The hero already states the total, and a row
     containing "All of it" and one card that equals it is the same number twice —
     nor is there anywhere to filter to. */
  if (byEmployer.length < 2) return null;

  return (
    <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar" data-slot="employer-cards">
      {/* THE WAY BACK OUT, and it is the first thing in the row rather than a
          "clear" control somewhere else. A filtered page whose only escape is the
          back button is a door that locks behind you. */}
      <Card
        name="All of it"
        href={href(null)}
        selected={only === null}
        figure={total === null ? null : <Money n={total} currency={baseCurrency} />}
        note={`${byEmployer.length} companies`}
      />
      {byEmployer.map((e) => (
        <Card
          key={e.id}
          name={e.name}
          website={e.website}
          settled={e.settled}
          href={href(e.id)}
          selected={only === e.id}
          figure={e.total === null ? null : <Money n={e.total} currency={baseCurrency} />}
          note={e.total === null
            ? e.withheld!
            /* A NOUGHT NEEDS ITS REASON HERE MORE THAN ANYWHERE. "€0 · 2 grants"
               beside a company that paid out a settlement reads as a loss; what
               happened is that there is nothing left to price. */
            : e.settled
              ? "nothing still running here"
              : `${e.grants} grant${e.grants === 1 ? "" : "s"}`}
        />
      ))}
    </div>
  );
}

function Card({ name, website, figure, note, href, selected, settled = false }: {
  name: string;
  website?: string | null;
  /** Null is a withheld figure, and `note` is then the reason. */
  figure: ReactNode;
  note: string;
  /** Scopes the page to this company. A real link, so it can be opened in a tab. */
  href: string;
  selected: boolean;
  /** Every grant here has ended. The card goes quiet rather than disappearing. */
  settled?: boolean;
}) {
  return (
    /* ---------------------------------------------------------------------
       A PAST EMPLOYER GOES QUIET, IT DOES NOT GO AWAY.

       Its history is the point — this section exists to keep the grants that
       came to nothing as well as the ones that paid — but a row where the closed
       companies and the live ones look identical makes the reader read every
       figure to find the two that still matter.

       DIMMED, NOT GREYED TO ILLEGIBILITY, and the figure keeps its full weight
       inside the dimmed card. What is being said is "nothing here is still
       running", not "this number is less true".
    --------------------------------------------------------------------- */
    <Link
      href={href}
      aria-current={selected ? "true" : undefined}
      data-settled={settled || undefined}
      className={cn(
        "flex min-w-[10.5rem] shrink-0 flex-col gap-2 rounded-xl border px-3.5 py-3",
        "transition-colors hover:border-[var(--brand)]",
        settled
          ? "border-dashed border-border bg-transparent opacity-60"
          : "border-border bg-surface-2",
        /* THE SELECTED CARD IS THE PAGE'S SUBJECT, so it stops looking like an
           offer. Ring rather than a fill, which would fight the settled state for
           the same surface. */
        selected && "ring-1 ring-[var(--brand)] ring-inset opacity-100",
      )}
    >
      <span className="flex items-center gap-2">
        {website !== undefined && (
          /* THE LOGO DIMS TOO. A full-colour brand mark on a card the rest of
             which has receded is the one thing left shouting. */
          <Logo
            name={name} domain={website} size={20}
            className={settled ? "grayscale" : undefined}
          />
        )}
        <span className="truncate text-[12.5px] font-medium" title={name}>{name}</span>
      </span>
      {figure === null ? (
        /* A FIGURE THAT IS NOT THERE SAYS WHY, and the reason takes the figure's
           place rather than sitting under a dash. */
        <span className={`text-[12px] leading-snug ${TONE_TEXT.warn}`}>{note}</span>
      ) : (
        <span className="flex flex-col gap-0.5">
          <span className="font-display text-[19px] leading-none tnum">{figure}</span>
          <span className="text-[11px] text-muted-foreground">{note}</span>
        </span>
      )}
    </Link>
  );
}
