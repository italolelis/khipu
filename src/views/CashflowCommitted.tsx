import { CommittedAhead } from "@/components/planning/CommittedAhead";
import { CommittedLadder } from "@/components/planning/CommittedLadder";
import { Hero } from "@/components/ui/hero";
import { Money } from "@/components/ui/money";
import { Page } from "@/components/ui/page";
import { commitmentLadder, scopesInWords } from "@/lib/planning/ladder";
import { typicalMonth, type ExpectedMonth } from "@/lib/planning/outlook";
import type { ExcludedCharge } from "@/lib/planning/types";

/* ---------------------------------------------------------------------------
   CASHFLOW'S COMMITTED TAB (ADR-0038, #106, #118): what is already spoken for ahead of today.

   THE HERO IS THE TYPICAL MONTH, A MEDIAN, AND ITS LABEL NAMES WHAT IT IS A MEDIAN OF. "Already
   committed a month" was the whole label and it covered subscriptions, other recurring costs and
   property instalments without saying so, beside a twelve-month total on the card below that
   covered the same set; on the Overview the same two words meant subscriptions alone. The label
   now lists the scopes that are in the figure, from the ladder's own rungs, so it cannot name a
   scope the figure does not hold.

   EACH FIGURE PRINTS ONCE. #106 moved the forecast card here as it was, and the card opened with
   the same typical month the hero already led with. The hero keeps the month, the ladder under it
   keeps the twelve-month total and the rungs that add up to it, and the card keeps the shape of
   the months. The ladder is `commitmentLadder` over the same list the card is drawn from, so the
   rungs sum to the total by construction and a test holds it there.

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
  const ladder = commitmentLadder(months);
  const label = `Upcoming, a typical month: ${scopesInWords(ladder.rungs)}`;
  return (
    <Page
      hero={any
        ? (
          <Hero
            label={label}
            value={<Money n={typicalMonth(months)} currency={currency} />}
            note="The median of the months ahead. None of it has happened yet."
          />
        )
        : (
          <Hero
            label={label}
            withheld={excluded.length > 0
              ? "every commitment on record was left out for want of an exchange rate, so no figure can be given; they are named below"
              : "no subscription, insurance or other recurring cost is recorded, so nothing is coming up"}
          />
        )}
    >
      <CommittedLadder ladder={ladder} months={months.length} currency={currency} />
      <CommittedAhead months={months} excluded={excluded} currency={currency} sources={sources} />
    </Page>
  );
}
