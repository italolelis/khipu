import { CommittedAhead } from "@/components/planning/CommittedAhead";
import { Hero } from "@/components/ui/hero";
import { Money } from "@/components/ui/money";
import { Page } from "@/components/ui/page";
import { typicalMonth, type ExpectedMonth } from "@/lib/planning/outlook";
import type { ExcludedCharge } from "@/lib/planning/types";

/* ---------------------------------------------------------------------------
   CASHFLOW'S COMMITTED TAB (ADR-0038, #106): what is already spoken for ahead of today.

   THE CARD IS THE ONE THE MONTH TAB USED TO OPEN WITH, MOVED AS IT WAS. It sat first on Month,
   above a figure of the past, and a forecast above the actuals made the page open on a number
   that has not happened yet. It is a tab of its own now, so the figure it leads with is the one
   it always carried (the typical month, a median) and the card below keeps its bars, its
   heaviest month and the commitments the forecast could not convert. Naming the scope of each
   figure and the ladder that adds them up is #118's, on this tab.

   A FIGURE THAT IS NOT THERE SAYS WHY. With no month carrying a total the hero is withheld,
   and the reason depends on which case it is: nothing recorded, or everything left out for
   want of an exchange rate. A zero would say the second about the first.
--------------------------------------------------------------------------- */

export function CashflowCommitted({
  currency, months, excluded, sources,
}: {
  currency: string;
  months: ExpectedMonth[];
  excluded: ExcludedCharge[];
  sources: string[];
}) {
  const any = months.some((m) => m.total > 0);
  return (
    <Page
      hero={any
        ? (
          <Hero
            label="Already committed a month"
            value={<Money n={typicalMonth(months)} currency={currency} />}
            note="the median of the months ahead; none of it has happened yet"
          />
        )
        : (
          <Hero
            label="Already committed a month"
            withheld={excluded.length > 0
              ? "every commitment on record was left out for want of an exchange rate, so no figure can be given; they are named below"
              : "no subscription, insurance or other recurring cost is recorded, so nothing is committed ahead"}
          />
        )}
    >
      <CommittedAhead months={months} excluded={excluded} currency={currency} sources={sources} />
    </Page>
  );
}
