"use client";
import Link from "next/link";
import { Section } from "@/components/ui/section";
import { Money } from "@/components/ui/money";
import { Composition } from "@/components/charts/Composition";
import { slot } from "@/components/ui/tone";
import type { Overview } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   WHAT YOU OWN, AS A COMPOSITION BAR (#105).

   It was a donut beside a month-by-month chart, with net worth a line inside the
   score card. The parts of a whole are compared by LENGTH, which a reader judges
   accurately and an angle they do not (`charts/Composition.tsx` says why), so the
   card is net worth as its figure and one bar under it, each kind of asset a
   length, with a legend that carries every amount. Net worth moved here from the
   score card, which no longer holds a second figure.

   NOT A TIMEFRAME CARD. What you own is now, so it does not follow the picker, and
   a debt is drawn as a claim on the bar rather than a slice of it
   (`Composition`'s `debt`), so the gap between assets and net worth is on screen.
--------------------------------------------------------------------------- */

export function Owned({ data }: { data: Overview }) {
  const c = data.currency;
  const nw = data.netWorth;
  return (
    <Section title="What you own" badges={<span className="text-[12px] text-muted-foreground">by kind</span>}>
      <div className="flex flex-col gap-3">
        <div>
          <Link href="/networth" className="text-[12px] text-muted-foreground underline-offset-2 hover:underline">Net worth</Link>
          <div data-slot="net-worth" className="text-[28px] leading-tight font-semibold tracking-tight tnum">
            <Money n={nw.net} currency={c} />
          </div>
          {data.portfolioChange && (
            <p className="text-[12px] text-muted-foreground">
              <span className="tnum"><Money n={data.portfolioChange.amount} currency={c} signed /></span> portfolio, past year
            </p>
          )}
        </div>
        <Composition currency={c} debt={nw.liabilities}
          slices={data.assets.map((a, i) => ({ label: a.label, value: a.value, color: slot(i) }))} />
      </div>
    </Section>
  );
}
