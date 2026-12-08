import Link from "next/link";
import { TransactionTable } from "@/components/transactions/TransactionTable";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Assist } from "@/components/ui/assist";
import { SuggestRules } from "@/components/ai/SuggestRules";
import { SuggestCategories } from "@/components/ai/SuggestCategories";
import { SuggestStructure } from "@/components/ai/SuggestStructure";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import {
  getTransactionsContext, listTransactions, parseTransactionFilter,
} from "@/services/transactions";
import { getNeedsReview } from "@/services/review";
import { Dt } from "@/components/ui/date-text";

export const dynamic = "force-dynamic";

export default async function TransactionsPage(
  { searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> },
) {
  const scope = await currentScope();
  /* THE FILTER IS IN THE URL AND THE QUERY IS IN SQL.
   *
   * This used to select the most recent 2,000 rows and filter them in the
   * browser, which on a real database meant 80% of the history was not slow to
   * reach but ABSENT — and the uncategorised badge counted only what was inside
   * the window, so it read 67 when the true figure was 1,635. */
  const filter = parseTransactionFilter(await searchParams);
  /* THROUGH THE SERVICE SINCE khipu-private#243: the same `listTransactions` the API calls,
     asked for page N by number. The URL, the clamp and the page size behave as
     they did; only who answers changed. */
  const ctx = sessionContext(scope);
  const page = await listTransactions(ctx, {
    filter, limit: filter.pageSize, page: filter.page,
  });
  const rows = page.rows;
  /* The category list, the accounts, which rows are split, the span and whether
     AI is connected are one read: `getTransactionsContext`. A split
     transaction's own category_id is deliberately null — the parts carry the
     categories — so without the split counts every split payment reads as
     uncategorised and nags for ever about work already done; an absent key
     means "not split" rather than "zero parts". */
  const context = await getTransactionsContext(ctx, { years: [...new Set(rows.map((r) => Number(r.date.slice(0, 4))))] });
  const cats = context.categories;
  const accountRows = context.accounts;
  const accounts = new Map(accountRows.map((a) => [a.id, a.name]));
  const splitParts = new Map<number, number>(context.splitParts);
  const counts = page.counts;
  const { reviewCount } = await getNeedsReview(ctx, { countOnly: true });
  const aiOn = context.aiConnected;

  /* The span the list covers, for the hero's caption. A count with no window is
     not a fact about anything — "10,000" could be a month or a decade. */
  const span = context.span;

  return (
    <Page
      /* THIS PAGE HAD NO HERO AT ALL. Its identity lived in the app bar — a
         title and two count badges wedged beside the nav, which no other screen
         does — so Transactions was the one tab that opened with a toolbar
         instead of a figure, and the app bar was carrying page content it has no
         business knowing about. The counts are the tabs' job (they are on the
         filter bar, where they are also controls); the figure is the page's. */
      hero={
        <Hero
          label="Transactions"
          value={counts.all.toLocaleString()}
          /* THE REVIEW COUNT IS `getNeedsReview`'s `reviewCount` (uncategorised plus
             model Rules to confirm), the tab badge's and the Review hero's own figure, so the three cannot disagree. Zero is said
             in words, not left as a blank. */
          note={span.first && span.last
            ? <><Dt iso={span.first} /> to <Dt iso={span.last} /> · {reviewCount > 0
                ? <Link href="/transactions/review" className="underline underline-offset-2">
                    {reviewCount.toLocaleString()} to review
                  </Link>
                : "nothing to review"}</>
            : "Nothing imported yet"}
        />
      }
      assist={rows.length > 0 && (
        <Assist
          title="Categorise with AI" connected={aiOn} collapsible
          promise="Three tools for the filing — write reusable rules, file the one-offs, or group categories that belong together. Only category and merchant names are ever sent, and nothing is applied until you accept it."
        >
          <SuggestRules uncategorised={counts.uncategorised} />
          <SuggestCategories uncategorised={counts.uncategorised} />
          {/* Last, because it is the only one that changes nothing about a
              transaction — the two above are the reason someone opened this. */}
          <SuggestStructure categories={cats.length} />
        </Assist>
      )}
    >

      {/* ALWAYS MOUNTED, even with nothing to show.
          The empty state used to replace the whole table, which took the
          toolbar with it — so "Add transaction" did not exist on an empty
          database, which is precisely when someone wants to type one in. The
          third instance today of a control that disappears exactly when it is
          needed; the empty state lives inside the table now. */}
      <TransactionTable
        workItemKinds={context.workItemKinds}
          rows={rows.map((r) => ({
            id: r.id, date: r.date, amount: r.amount, currency: r.currency,
            description: r.description, counterparty: r.counterparty,
            categoryId: r.categoryId, isInternal: r.isInternal,
            manual: r.manualCategory, account: accounts.get(r.accountId) ?? r.accountId,
            splitInto: splitParts.get(r.id) ?? 0,
            workExpenseYear: r.workExpenseYear,
          }))}
          /* `parentId` AND DELIBERATELY NOT `sortOrder`. The picker nests a
              Subcategory under its Parent category, which it can only do if the
              parent is named — but this page sorts by name a few lines up
              rather than by the reader's arrangement, so passing the order
              column too would silently re-sort the filter and every row's
              control into an order nobody asked for here. `flatten` falls back
              to the position it was handed, which is this page's alphabetical
              order, unchanged. That the transactions screen ignores the
              arrangement made on the settings screen is a real inconsistency
              and it is older than this ticket. */
          categories={cats.map((c) => ({
            id: c.id, name: c.name, bucket: c.bucket, parentId: c.parentId,
          }))}
          counts={counts}
          view={filter.view}
          total={page.total}
          /* The count in the header and the total in the footer are two
             readings of ONE query — see `TransactionPage.totals`. The footer
             used to sum the page it was rendering, under a header counting the
             filter. */
          totals={page.totals}
          page={page.page}
          pageCount={page.pageCount}
          pageSize={page.pageSize}
          accountList={accountRows.map((a) => ({ id: a.id, name: a.name }))}
          query={{ q: filter.q, category: filter.categoryId, account: filter.accountId, kind: filter.kind }}
          /* `synced` is what warns about the double-count: an account with a
             source key that is not one this app minted has an importer behind
             it, and anything typed against it may arrive again from the bank.

             The institution comes along because the account NAME is not
             unique and often not even descriptive — four of these are bunq
             sub-accounts called Main, USD, Emergency Funds and Food and
             Drinks, and nothing on screen said which bank they belonged to. */
          accounts={accountRows}
        />
      {/* THE LIST IS RAW ROWS, AND CASHFLOW'S INVESTING IS NOT THEIR SUM. A month's
          share trades are folded there into buys, less the proceeds of sales made
          in the 31 days before each buy, so adding the buys on this page will not
          reproduce it. Said where the rows are, below
          them, since this is the one place a reader goes to check a total. */}
      <p className="text-[12px] text-muted-foreground">
        Rows are shown as imported. Cashflow offsets a share sale against purchases made within 31 days of it,
        so its investing differs from the buys listed here.
      </p>
    </Page>
  );
}
