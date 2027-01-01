"use client";
import { useState } from "react";
import { Section } from "@/components/ui/section";
import { ViewSwitch } from "@/components/ui/view-switch";
import { PartsBar, type Part } from "@/components/charts/PartsBar";
import { RankedBars } from "@/components/charts/RankedBars";
import { SERIES_COLOR } from "@/components/ui/tone";
import { pct } from "@/lib/format";
import { overlapsRaised, type Allocation as Slot, type PortfolioSummary } from "@/lib/portfolio";

/* ---------------------------------------------------------------------------
   WHERE THE MONEY IS, as a ranked list with the answer in its heading.

   IT WAS A DONUT. Six colours handed out by rank, so "Equity ETF" was one hue as the
   biggest class and "Global" was the same hue as the biggest region, and a reader had to
   match each to a legend that already had the figures. A list of lengths in one colour
   says which is bigger and by how much, and it is the same chart every other list in the
   app is (ADR-0048).

   ONE CHART, THREE READINGS of one total: stacking them would put the reader back where
   they started, scrolling past two to reach the one they wanted.

   THE THREE ARE NOT EQUALLY TRUSTWORTHY. Broker is the only one that is recorded rather
   than inferred: the account a holding arrived on came with the import, while kind is
   guessed from an instrument name for most portfolios and region for all of them. So each
   reading carries its own provenance line rather than a shared one that would have to be
   vague enough to cover all three.
--------------------------------------------------------------------------- */

const VIEWS = [
  { key: "class", label: "Kind" },
  { key: "region", label: "Region" },
  { key: "broker", label: "Broker" },
] as const;

type Key = (typeof VIEWS)[number]["key"];

const NOTE: Record<Key, string> = {
  class: "What kind of thing you own. Read from the name where the export did not say.",
  region: "Where it is invested, guessed from each fund's name. None of it states a region.",
  broker: "Who holds it: the account each position arrived on.",
};

export function Allocation({ summary, currency }: {
  summary: PortfolioSummary; currency: string;
}) {
  const [view, setView] = useState<Key>("class");
  const rows: Slot[] = view === "class" ? summary.byAssetClass
    : view === "region" ? summary.byGeography
    : summary.byBroker;
  const first = rows[0];

  return (
    <Section
      title={!first ? "Where the money is"
        : view === "broker" ? `${pct(first.weight, 0)} is at ${first.label}` : `${pct(first.weight, 0)} is in ${first.label}`}
      description={NOTE[view]}
    >
      <RankedBars currency={currency}
        rows={rows.map((r) => ({ label: r.label, amount: r.value, meta: pct(r.weight, 0) }))} />
      <div className="mt-2"><ViewSwitch views={VIEWS} value={view} onChange={setView} label="Show it by" /></div>
    </Section>
  );
}

/* ---------------------------------------------------------------------------
   HOW MUCH RESTS ON HOW FEW, and what the count of positions hides.

   These were two tiles, "Largest position 23.2%" and "Top 3 concentration 61.4%,
   Herfindahl 1,720", and a warning line reading "1 overlapping". A bar with the three set
   apart from the rest is the same fact as a picture, and the sentence names the funds
   instead of counting them.
--------------------------------------------------------------------------- */

/** A fund's name without the wrapper words every fund carries, for a label under a bar. */
export const shortName = (name: string) =>
  name.replace(/\b(UCITS|ETF|ETC|\((Acc|Dist)\)|Acc|Dist)\b/gi, "").replace(/\(\s*\)/g, "").replace(/\s+/g, " ").trim();

/**
 * Short names for several funds at once. TWO SHARE CLASSES OF ONE FUND SHORTEN TO ONE NAME, and
 * "All-World, All-World" reads as a mistake, so a name that collides keeps what tells it apart.
 */
export const shortNames = (names: string[]) => names.map((name) => {
  const short = shortName(name);
  if (names.filter((n) => shortName(n) === short).length < 2) return short;
  const kind = /\b(Acc|Dist)\b/i.exec(name)?.[1];
  return kind ? `${short} (${kind})` : name;
});

export function Concentration({ summary }: { summary: PortfolioSummary }) {
  const ranked = [...summary.positions].sort((x, y) => y.effective - x.effective).filter((p) => p.effective > 0);
  const top = ranked.slice(0, 3);
  const rest = ranked.length - top.length;
  if (!top.length || rest === 0) return null;
  const parts: Part[] = ranked.map((p, i) => ({
    key: String(p.id ?? p.name), label: p.name, value: p.effective,
    color: i < top.length ? SERIES_COLOR.portfolio : "var(--flow-fixed)",
  }));
  /* IT COUNTS WHAT THE SIGNALS RAISE: `overlapsRaised` is the shared bar, so this cannot
     disagree with `GET /signals`. */
  const overlap = overlapsRaised(summary.overlaps)[0];
  const twice = summary.duplicates;

  return (
    <Section title={`Your top three positions are ${pct(summary.concentration.top3, 0)} of it`}
      description={`Of ${ranked.length} positions, largest first.`}>
      <PartsBar parts={parts} />
      <div className="flex justify-between gap-6 text-base text-muted-foreground">
        <span className="min-w-0 text-pretty">{shortNames(top.map((p) => p.name)).join(", ")}</span>
        <span className="shrink-0">{rest} more</span>
      </div>
      {(overlap || twice.length > 0) && (
        <p data-slot="overlap" className="max-w-[62ch] text-base text-pretty">
          {overlap && `${overlap.names.length} of them hold many of the same companies (${overlap.theme}), so you are less spread out than ${ranked.length} positions suggests.`}
          {overlap && twice.length > 0 && " "}
          {twice.length > 0 && (twice.length === 1
            ? `${shortName(twice[0]!.name)} is held at two brokers, and is one position.`
            : `${twice.length} are held at two brokers, and each is one position.`)}
        </p>
      )}
    </Section>
  );
}
