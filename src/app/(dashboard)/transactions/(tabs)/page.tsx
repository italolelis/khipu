import { Transactions } from "@/views/Transactions";
import { currentScope } from "@/lib/auth/current";
import { accountLabel, transactionsLead } from "@/lib/transactions/lead";
import { sessionContext } from "@/services/operation";
import {
  getTransactionsContext, listTransactions, parseTransactionFilter,
} from "@/services/transactions";
import { getNeedsReview } from "@/services/review";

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
  const counts = page.counts;

  /* WHAT THE BAND LEADS WITH IS DECIDED BY THE QUEUE'S ROW COUNT (khipu-private#107),
     which `counts.uncategorised` already answers for free. Only a queue with rows
     pays for its groups and its total: the groups to work the card, and the
     queue's money from the SAME grouped sum the footer uses (`listTransactions`
     asked for the `uncategorised` view, one row), because summing the groups
     would be the biggest fifty merchants and not the queue. An empty queue costs
     the one scalar the tab strip reads. */
  const queueOpen = counts.uncategorised > 0;
  /* The category list, the accounts, which rows are split, the span and whether
     AI is connected are one read: `getTransactionsContext`. A split
     transaction's own category_id is deliberately null — the parts carry the
     categories — so without the split counts every split payment reads as
     uncategorised and nags for ever about work already done; an absent key
     means "not split" rather than "zero parts". */
  const [context, review, queueTotals] = await Promise.all([
    getTransactionsContext(ctx, { years: [...new Set(rows.map((r) => Number(r.date.slice(0, 4))))] }),
    getNeedsReview(ctx, queueOpen ? {} : { countOnly: true }),
    queueOpen ? listTransactions(ctx, { filter: { view: "uncategorised" }, limit: 1 }) : null,
  ]);
  const cats = context.categories;
  const accountRows = context.accounts;
  /* THE INSTITUTION IS PART OF THE NAME A ROW CARRIES: two accounts called "EUR"
     at two banks are the same row to a reader otherwise. */
  const accounts = new Map(accountRows.map((a) => [a.id, accountLabel(a.institution, a.name)]));
  const splitParts = new Map<number, number>(context.splitParts);

  const lead = transactionsLead({
    queueRows: counts.uncategorised,
    queueMerchants: review.groupCount ?? 0,
    queueTotals: queueTotals?.totals ?? [],
    matches: page.total,
    matchTotals: page.totals,
  });

  return (
    <Transactions
      lead={lead}
      span={context.span}
      reviewCount={review.reviewCount}
      groups={review.groups}
      categories={cats}
      aiConnected={context.aiConnected}
      table={{
        workItemKinds: context.workItemKinds,
        rows: rows.map((r) => ({
          id: r.id, date: r.date, amount: r.amount, currency: r.currency,
          description: r.description, counterparty: r.counterparty,
          categoryId: r.categoryId, isInternal: r.isInternal,
          manual: r.manualCategory, account: accounts.get(r.accountId) ?? r.accountId,
          splitInto: splitParts.get(r.id) ?? 0,
          workExpenseYear: r.workExpenseYear,
        })),
        /* `parentId` AND DELIBERATELY NOT `sortOrder`. The picker nests a
            Subcategory under its Parent category, which it can only do if the
            parent is named — but this page sorts by name rather than by the
            reader's arrangement, so passing the order column too would silently
            re-sort the filter and every row's control into an order nobody asked
            for here. `flatten` falls back to the position it was handed, which is
            this page's alphabetical order, unchanged. That the transactions screen
            ignores the arrangement made on the settings screen is a real
            inconsistency and it is older than this ticket. */
        categories: cats.map((c) => ({
          id: c.id, name: c.name, bucket: c.bucket, parentId: c.parentId,
        })),
        counts,
        view: filter.view,
        total: page.total,
        /* The count in the header and the total in the footer are two readings of
           ONE query — see `TransactionPage.totals`. The footer used to sum the page
           it was rendering, under a header counting the filter. */
        totals: page.totals,
        page: page.page,
        pageCount: page.pageCount,
        pageSize: page.pageSize,
        accountList: accountRows.map((a) => ({ id: a.id, name: accountLabel(a.institution, a.name) })),
        query: { q: filter.q, category: filter.categoryId, account: filter.accountId, kind: filter.kind },
        /* `synced` is what warns about the double-count: an account with a source
           key that is not one this app minted has an importer behind it, and
           anything typed against it may arrive again from the bank.

           The institution comes along because the account NAME is not unique and
           often not even descriptive — four of these are bunq sub-accounts called
           Main, USD, Emergency Funds and Food and Drinks, and nothing on screen said
           which bank they belonged to. */
        accounts: accountRows,
      }}
    />
  );
}
