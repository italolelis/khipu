import Link from "next/link";
import { OwnedBars } from "@/components/charts/OwnedBars";
import { Section } from "@/components/ui/section";
import { Money } from "@/components/ui/money";
import type { Overview } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   WHAT YOU ARE WORTH, with the figure as the heading and what it is made of under it
   (#105, ADR-0048).

   NOT A TIMEFRAME CARD. What you own is now, so it does not follow the picker. THE SAME
   TWO BARS OPEN THE NET WORTH PAGE (`charts/OwnedBars`), so following the link lands on
   the picture the reader left, larger.
--------------------------------------------------------------------------- */

export function Owned({ data }: { data: Overview }) {
  const c = data.currency;
  const nw = data.netWorth;
  return (
    <Section
      title={<>You are worth <span data-slot="net-worth"><Money n={nw.net} currency={c} /></span></>}
      description="Everything you own, less everything you owe, as of today."
      actions={<Link href="/networth" className="text-base underline decoration-border underline-offset-4 hover:decoration-foreground">Net worth</Link>}
    >
      <OwnedBars currency={c} owned={{
        cash: nw.liquid, investments: nw.investmentsValue, property: nw.property, pension: nw.pensions, owed: nw.liabilities,
      }} />
    </Section>
  );
}
