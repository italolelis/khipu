"use client";
import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, Globe2, Landmark, Shapes } from "lucide-react";
import { Section } from "@/components/ui/section";
import { ViewSwitch } from "@/components/ui/view-switch";
import type { Slice } from "@/components/charts/Composition";
import { Donut } from "@/components/charts/Donut";
import { slot } from "@/components/ui/tone";
import { overlapsRaised, type Allocation as Slot, type PortfolioSummary } from "@/lib/portfolio";

/* ---------------------------------------------------------------------------
   WHERE THE MONEY IS — and it is a reading of its own now, the first one.

   This route used to open on two collapsed warning cards that spent three
   hundred pixels saying two lines, and the reader met their portfolio as a list
   of problems with it. The first screen is the shape of the thing: one ring, one
   glance, and the parts named underneath.

   IT SHARED A VIEW WITH THE POSITIONS TABLE UNTIL THAT VIEW MEASURED 2.8 SCREENS,
   1,461px of which was the table. The argument for keeping them together was about
   ORDER — the shape before the complaints — and order survives being two rail rows
   instead of two halves of a scroll: this one is still first. `PORTFOLIO_VIEWS` in
   `lib/navigation.ts` carries the measurement.

   ONE DONUT, NOT THREE CHARTS. It was a stacked bar, the same mark as the
   overview's, and the app had grown one look for every part of a whole. A
   donut is honest here on docs/concepts/design.md § 6's terms: the question is the shape of
   the portfolio rather than which part is bigger, the legend beside it carries
   every exact figure, and past six parts the smallest fold into a named
   "Other" — the region reading has more than six. What matters more is that the
   SAME chart answers three questions,
   because they are three readings of one total and stacking them would put the
   reader back where they started, scrolling past two to reach the one they
   wanted. Same reasoning as the Cashflow view's three readings of a month.

   THE THREE ARE NOT EQUALLY TRUSTWORTHY, and the order says so. Broker is the
   only one that is recorded rather than inferred: the account a holding arrived
   on came with the import, while asset class is guessed from an instrument name
   for most of this portfolio and geography for all of it. So each reading
   carries its own provenance line rather than a shared one that would have to
   be vague enough to cover all three.
--------------------------------------------------------------------------- */

const VIEWS = [
  { key: "class", label: "Class", icon: Shapes },
  { key: "region", label: "Region", icon: Globe2 },
  { key: "broker", label: "Broker", icon: Landmark },
] as const;

type Key = (typeof VIEWS)[number]["key"];

const NOTE: Record<Key, string> = {
  class: "Inferred from instrument names where the export did not say, so a fund that renamed "
    + "itself can land in the wrong row. Not a prospectus.",
  region: "Inferred from instrument names only — not one position here carries a geography of "
    + "its own, and a fund's name is a marketing decision rather than a statement of exposure.",
  broker: "Recorded, not inferred: this is the account each position actually arrived on. The "
    + "only one of the three you can take at face value.",
};

export function Allocation({ summary, currency }: {
  summary: PortfolioSummary; currency: string;
}) {
  const [view, setView] = useState<Key>("class");
  const rows: Slot[] = view === "class" ? summary.byAssetClass
    : view === "region" ? summary.byGeography
    : summary.byBroker;

  /* COLOUR FOLLOWS RANK WITHIN ONE READING, and is not carried between them.
     The three tabs describe different things — "Equity ETF" and "United States"
     are not the same slice seen twice — so a shared palette would imply a
     correspondence that does not exist. `slot()` is the validated categorical
     ramp; nothing here invents a colour. */
  const slices: Slice[] = rows.map((r, i) => ({
    label: r.label,
    value: r.value,
    color: slot(i),
    note: `${r.label} — ${r.count} ${r.count === 1 ? "position" : "positions"}`,
  }));

  return (
    <Section
      title="Where the money is"
      description={NOTE[view]}
      actions={
        <ViewSwitch views={VIEWS} value={view} onChange={setView} label="Allocation view" />
      }
    >
      <Donut slices={slices} currency={currency} total={summary.total} centre="invested" />
    </Section>
  );
}

/* ---------------------------------------------------------------------------
   WHAT IS WRONG WITH THE SHAPE, directly under the shape.

   MOVED HERE FROM THE POSITIONS TABLE'S FILE when Holdings split in two, and the
   move is the point rather than tidying: concentration and overlap are statements
   about the portfolio's SHAPE and not about any row, so they belong beside the chart
   that draws that shape. Left where they were, they would have been exported into a
   reading that does not render the file they lived in.

   ONE LINE, FOLDED, NOT TWO CARDS. This route used to open on two collapsed warning
   cards spending three hundred pixels to say two lines, so a reader met their
   portfolio as a list of complaints about it before seeing what they owned. The
   claim stays visible and the reasoning folds — docs/concepts/design.md's truncated pyramid.
--------------------------------------------------------------------------- */

export function Findings({ summary }: { summary: PortfolioSummary; currency: string }) {
  /* A COUNT AND WHERE TO READ IT, NOT THE FINDINGS THEMSELVES. This opened to a
     full screen — every duplicate, every overlap, its member funds and a note
     on each — restating what `/insights` ranks with everything else, under a
     reading whose job is the shape. ADR 0006: an observation belongs on the one
     surface for them. The count stays because a reader looking at the shape
     should know something about it is flagged. It counts exactly what Insights
     raises — `overlapsRaised` is the shared bar — so the pointer and the page it
     points at cannot disagree. */
  const duplicates = summary.duplicates.length;
  const overlaps = overlapsRaised(summary.overlaps).length;
  if (!duplicates && !overlaps) return null;

  const parts = [
    duplicates && `${duplicates} held at two brokers`,
    overlaps && `${overlaps} overlapping`,
  ].filter(Boolean);

  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-[12.5px] text-muted-foreground">
      <AlertTriangle className="size-3.5 text-[var(--chart-4)]" aria-hidden />
      <span className="text-foreground">{parts.join(" · ")}</span>
      <span aria-hidden>—</span>
      <Link href="/insights" className="underline decoration-dotted underline-offset-2 hover:text-foreground">
        ranked with everything else on Insights
      </Link>
    </p>
  );
}
