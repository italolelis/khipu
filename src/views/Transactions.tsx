"use client";

import type { ComponentProps } from "react";
import Link from "next/link";
import { Assist } from "@/components/ui/assist";
import { Callout } from "@/components/ui/section";
import { Dt } from "@/components/ui/date-text";
import { Hero } from "@/components/ui/hero";
import { Money } from "@/components/ui/money";
import { Page } from "@/components/ui/page";
import { SuggestCategories } from "@/components/ai/SuggestCategories";
import { SuggestRules } from "@/components/ai/SuggestRules";
import { SuggestStructure } from "@/components/ai/SuggestStructure";
import { ReviewCard, useReviewQueue, type ReviewCat, type ReviewGroupView } from "@/components/transactions/ReviewCard";
import { TransactionTable } from "@/components/transactions/TransactionTable";
import { transactionsLead, type LeadMoney } from "@/lib/transactions/lead";
import type { CurrencyTotal } from "@/lib/transactions/query";

/* ---------------------------------------------------------------------------
   The Transactions ledger, the All tab (khipu-private#107, ADR-0039).

   IT OPENS ON THE TASK IT ASKS OF THE READER. The hero used to be the ledger's
   row count, which the page can never be wrong about and which asks for
   nothing. While the Review queue has rows the band leads with them, as a total
   and a count, and the Review card works inline underneath: one merchant, a
   category, "These and future ones", "Just these" and Skip, so the reader sorts
   without changing tab. When the queue is empty the band leads with the
   filtered set (its count and its net), so the page still opens on a figure.
   WHICH ONE IS DECIDED BY `transactionsLead`, a pure function over the two
   counts, so the switch is asserted at exactly zero without a database.

   THE QUEUE IS THE REVIEW TAB'S, NOT A SECOND ONE. The card is the same
   component and settles through the same Operation, so a Rule written here is
   the Rule the Review tab would have written, by the same author.

   THE BAND IS THE CURRENT `Hero`. The ink band is its own slice (#115) and
   replaces the hero for every route at once; this view passes the same props
   and does not shape the band itself.
--------------------------------------------------------------------------- */

/** A set's money as one line of the band's meta: a net, or why there is none. */
function Net({ money }: { money: LeadMoney }) {
  if (money.kind === "one") return <>net <Money n={money.amount} currency={money.currency} decimals /></>;
  if (money.kind === "many") return <>{money.currencies.join(", ")}, no one net</>;
  return <>nothing matches</>;
}

export function Transactions({
  queue: wholeQueue, span, reviewCount, groups, categories, aiConnected, table,
}: {
  /** The whole Review queue, not the window of groups below: its rows, merchants and money per currency. */
  queue: { rows: number; merchants: number; totals: CurrencyTotal[] };
  /** The span the history covers, for the filtered band's caption. A count with no window is not a fact. */
  span: { first: string | null; last: string | null };
  /** Uncategorised Transactions plus model Rules to confirm: the Review tab's figure. */
  reviewCount: number;
  /** The queue's biggest merchant groups; empty when the queue is. */
  groups: ReviewGroupView[];
  categories: ReviewCat[];
  aiConnected: boolean;
  /** Everything the ledger table takes; the view adds nothing to it. */
  table: ComponentProps<typeof TransactionTable>;
}) {
  const queue = useReviewQueue(groups, categories);
  const { flash } = queue;
  const { counts, rows } = table;
  /* DECIDED HERE, FROM THE SAME NUMBERS THE TABLE'S HEADER AND FOOTER PRINT
     (`table.total` and `table.totals`), so the band and the footer cannot describe
     different sets. */
  const lead = transactionsLead({
    queueRows: wholeQueue.rows, queueMerchants: wholeQueue.merchants, queueTotals: wholeQueue.totals,
    matches: table.total, matchTotals: table.totals,
  });

  const hero = lead.kind === "queue" ? (
    lead.money.kind === "one" ? (
      <Hero
        label="Left to sort"
        value={<Money n={lead.money.amount} currency={lead.money.currency} />}
        note={<>
          {lead.count.toLocaleString()} {lead.count === 1 ? "transaction" : "transactions"} at{" "}
          {lead.merchants.toLocaleString()} {lead.merchants === 1 ? "merchant" : "merchants"} in no budget or trend until filed
        </>}
      />
    ) : (
      /* SEVERAL CURRENCIES: THE COUNT LEADS, BECAUSE THE MONEY CANNOT. A euro and a
         real do not add, so there is no one figure of money left to sort, and the
         band says which currencies instead of printing one of them. */
      <Hero
        label="Left to sort"
        value={lead.count.toLocaleString()}
        note={<>
          {lead.count === 1 ? "transaction" : "transactions"} at {lead.merchants.toLocaleString()}{" "}
          {lead.merchants === 1 ? "merchant" : "merchants"} · <Net money={lead.money} />
        </>}
      />
    )
  ) : (
    <Hero
      label="Transactions"
      value={lead.count.toLocaleString()}
      /* THE REVIEW COUNT IS `getNeedsReview`'s `reviewCount`, the tab badge's own
         figure, so the two cannot disagree. Here the queue has no rows, so what it
         can still hold is model Rules awaiting the reader; zero is said in words,
         not left as a blank. */
      note={counts.all === 0 || !span.first || !span.last
        ? "Nothing imported yet"
        : <><Net money={lead.money} /> · <Dt iso={span.first} /> to <Dt iso={span.last} /> · {reviewCount > 0
            ? <Link href="/transactions/review" className="underline underline-offset-2">
                {reviewCount.toLocaleString()} to review
              </Link>
            : "nothing to review"}</>}
    />
  );

  return (
    <Page
      hero={hero}
      notices={flash ? <Callout variant={flash.ok ? "info" : "warn"}>{flash.message}</Callout> : undefined}
      assist={rows.length > 0 && (
        <Assist
          title="Categorise with AI" connected={aiConnected} collapsible
          promise="Three tools for the filing — write reusable rules, file the one-offs, or group categories that belong together. Only category and merchant names are ever sent, and nothing is applied until you accept it."
        >
          <SuggestRules uncategorised={counts.uncategorised} />
          <SuggestCategories uncategorised={counts.uncategorised} />
          {/* Last, because it is the only one that changes nothing about a
              transaction — the two above are the reason someone opened this. */}
          <SuggestStructure categories={table.categories.length} />
        </Assist>
      )}
    >
      {/* THE QUEUE'S CARD, ONLY WHILE THE QUEUE HAS ROWS: it is what the band above
          is about, and an empty queue has no merchant to put on it. */}
      {lead.kind === "queue" && groups.length > 0 && <ReviewCard queue={queue} compact />}

      {/* ALWAYS MOUNTED, even with nothing to show.
          The empty state used to replace the whole table, which took the
          toolbar with it — so "Add transaction" did not exist on an empty
          database, which is precisely when someone wants to type one in. */}
      <TransactionTable {...table} />

      {/* THE LIST IS RAW ROWS, AND CASHFLOW'S INVESTING IS NOT THEIR SUM. A month's
          share trades are folded there into buys, less the proceeds of sales made
          in the 31 days before each buy, so adding the buys on this page will not
          reproduce it. Said where the rows are, below them, since this is the one
          place a reader goes to check a total. */}
      <p className="text-[12px] text-muted-foreground">
        Rows are shown as imported. Cashflow offsets a share sale against purchases made within 31 days of it,
        so its investing differs from the buys listed here.
      </p>
    </Page>
  );
}
