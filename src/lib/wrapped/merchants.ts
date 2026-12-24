/* ---------------------------------------------------------------------------
   THE MERCHANT CARD'S FACTS (#155, proposal § 5, Merchant).

   A MERCHANT IS WHAT THE SUBSCRIPTIONS NORMALISER SAYS IT IS. Each spending line
   is grouped by `merchantKey(merchantSource(line))` and the group is named by
   `displayName`, the same two functions subscription detection uses, so "REWE
   Markt GmbH" and "REWE MARKT" are one place here as they are one merchant there.
   No second notion of a merchant is invented for a story.

   A VISIT IS A DAY, NOT A TRANSACTION. Three payments at a café on one afternoon
   are one visit; counting rows would crown whoever splits a bill. Only money out
   makes a visit: a refund on a card is not a trip to the shop.

   THE SPENDING IS THE MONEY CARD'S. `Reporting.windowSpend` returns the lines
   `monthlySpend` calls fixed and variable spending, so the place with the most
   spend is ranked out of the same money the story calls "spent". Each line is
   converted at its own date (`convert`), and a line with no rate is counted
   rather than dropped silently: the card says how many were left out.

   A MONTH TYPED IN BY HAND HAS NO MERCHANTS. Its covered Sources' transactions are
   drill-down detail on Cashflow; here they are the only record of where the money
   went, and ranking places by them double-counts nothing, because the aggregate is
   not a place.

   NAMES ARE THE READER'S DATA. They may be on the card's face and never on a shared
   image: `READER_NAMED` in `./facts.ts` lists the paths, and #160's allow-list is
   checked against it.
--------------------------------------------------------------------------- */
import type { Scope } from "@/lib/scope";
import type { WindowSpendLine } from "@/domain/store";
import { convert, loadFxRates } from "@/lib/money/currency";
import { merchantSource } from "@/lib/subscriptions/detect";
import { displayName, merchantKey } from "@/lib/subscriptions/normalise";
import { INVESTMENT_INSTITUTION_LIST } from "@/lib/transfers";
import type { WrappedMerchant } from "./facts";

type Group = { raws: string[]; days: Set<string>; amount: number; unconverted: number };

/** Below this a converted sum is rounding, not spending. */
const CENT = 0.005;

/** The spending lines in `[from, through]`, and the merchant facts they make, or none when nothing was spent. */
export async function merchantFacts(
  scope: Scope, base: string, from: string, through: string,
): Promise<{ facts: WrappedMerchant | undefined; lines: WindowSpendLine[] }> {
  const lines = through >= from ? await scope.store.reports.windowSpend(INVESTMENT_INSTITUTION_LIST, from, through) : [];
  if (lines.length === 0) return { facts: undefined, lines };
  const rates = await loadFxRates(scope);

  const groups = new Map<string, Group>();
  let unconverted = 0;
  for (const line of lines) {
    const raw = merchantSource(line);
    const key = merchantKey(raw);
    const g = groups.get(key) ?? { raws: [], days: new Set<string>(), amount: 0, unconverted: 0 };
    groups.set(key, g);
    g.raws.push(raw);
    if (line.spent > 0) g.days.add(line.date);
    const v = convert(line.spent, line.currency, base, line.date, rates);
    if (v === null) { unconverted++; g.unconverted++; }
    else g.amount += v;
  }

  const named = [...groups.values()].map((g) => ({
    name: displayName(g.raws), days: g.days.size, amount: g.amount, unconverted: g.unconverted,
  }));
  /* Ties are broken by the other measure, then by name, so the same rows always name the same place. */
  const byVisits = named.filter((g) => g.days > 0)
    .sort((a, b) => b.days - a.days || b.amount - a.amount || a.name.localeCompare(b.name));
  const visited = byVisits[0];
  if (!visited) return { facts: undefined, lines };

  const bySpend = named.filter((g) => g.amount > CENT)
    .sort((a, b) => b.amount - a.amount || b.days - a.days || a.name.localeCompare(b.name));
  const spent = bySpend[0];
  /* A PAYMENT WITH NO RATE AT ANOTHER PLACE COULD OUTRANK THE WINNER: its amount is
     unknown, so the ranking is. One at the winner can only widen its lead, and leaves
     it standing. This once named the winner whatever the unconverted lines were. */
  const rival = spent ? named.filter((g) => g !== spent && g.unconverted > 0).reduce((n, g) => n + g.unconverted, 0) : 0;

  return {
    lines,
    facts: {
      mostVisited: { name: visited.name, days: visited.days },
      mostSpent: spent && rival === 0
        ? { kind: "known", name: spent.name, amount: Math.round(spent.amount * 100) / 100 }
        : spent
        ? {
          kind: "withheld",
          reason: `${rival} ${rival === 1 ? "payment" : "payments"} at other places ${rival === 1 ? "is" : "are"} in a currency with no exchange rate into ${base} on ${rival === 1 ? "its" : "their"} day, `
            + "so one of them could be the place you spent the most at",
        }
        : {
          kind: "withheld",
          reason: unconverted > 0
            ? `${unconverted} of your payments are in a currency with no exchange rate into ${base} on their day, so no place can be named as the one you spent the most at`
            : "refunds were as large as the spending at every place, so no place can be named as the one you spent the most at",
        },
      unconverted,
    },
  };
}
