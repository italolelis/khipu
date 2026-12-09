import type { Scope } from "@/lib/scope";
import { DEFAULT_PAGE_SIZE, PAGE_SIZES } from "@/lib/page-size";
import type { TransactionAfter, TransactionQuery, TransactionRecord } from "@/domain/store";
import { peek, windowOf } from "@/lib/pagination/cursor";

/* ---------------------------------------------------------------------------
   Finding a transaction, out of all of them.

   THE PAGE USED TO SHIP THE MOST RECENT 2,000 ROWS AND FILTER THEM IN THE
   BROWSER. On a large database that is 2,000 of 10,000 — 80% of the history was
   not merely slow to reach, it was ABSENT. Nothing before the cut-off existed in
   the UI at all, and the tab labelled "all 2000" read as a total when it was a
   cap.

   The visible symptom was the one that got reported: categorise a transaction
   and it leaves the uncategorised list, and if it is older than the cut-off
   there is nowhere left to see it. It had not gone anywhere; the window had
   never included it.

   So the filtering moves to SQL, where the whole table is in scope, and the
   filter lives in the URL so a view of "everything I filed as Groceries in 2024"
   is a link, survives a reload, and comes back with the back button.

   A CAP STILL EXISTS, because rendering 10,000 rows in a browser helps nobody.
   The difference is that it is now honest: the true match count is counted
   across the whole filter rather than taken from the window, and when a filter
   matches more than fits the reader is told how many are missing and asked to
   narrow, rather than shown a number that quietly means something else.

   ONE CLAUSE, THREE QUESTIONS — AND SINCE khipu-private#145 THE CLAUSE IS A FILE RATHER THAN
   A STRING THIS MODULE BUILT. The count, the page of rows and the SUM the footer
   prints all had to be about the same set, because the footer used to sum the
   rows it happened to be rendering under a header counting the whole filter: two
   figures, two sets, and the bold one describing the smaller. That was kept by a
   `where()` function returning one clause and one argument list for all three
   statements. It is now kept by the port: `transactionMatches` answers the count
   and the money in ONE grouped read, so the two cannot describe different sets
   even in principle, and `transactionPage` repeats the same nine predicates in
   its own `.sql` file. ADR-0004 wants these queries to be files `sqlc` can be
   pointed at, and a clause assembled at runtime is not one.

   AND THE CATEGORY SUBTREE MOVED INTO SQL WITH IT. Filtering to a Parent
   category means the parent and everything filed beneath it (khipu-private#74), which makes
   the page a smaller fraction of the set it is a page of and the disagreement
   wider. The ids used to be derived here, in TypeScript, and expanded into
   `IN (?, ?, ?)`; they are now a recursive CTE inside each of the three queries,
   which is what removed the last reason the SQL text differed per request.
   `category-subtree.sql` in each adapter carries the walk's argument, and
   `src/domain/reporting.ts` § categorySubtree says why one level would not do.
--------------------------------------------------------------------------- */

const BUCKETS = ["fixed", "variable", "invest", "income"] as const;

export type TransactionView ="all" | "uncategorised" | "internal";

export type TransactionFilter = {
  view: TransactionView;
  /** Free text over description and counterparty. */
  q?: string;
  categoryId?: string;
  accountId?: string;
  /** Inclusive ISO dates. */
  from?: string;
  to?: string;
  /** "in" | "out" */
  direction?: "in" | "out";
  /**
   * A named slice that a plain field filter cannot express.
   *
   * `dividend` is an inflow attached to a security — which is neither "income"
   * nor a trade, and is the only unbounded dividend set in the app. The payers
   * table aggregates 276 payments into 116 rows; until this existed there was
   * nowhere to see the payments themselves.
   */
  kind?: "dividend";
  /** The Bucket of the transaction's Category. See `TransactionQuery.bucket`. */
  bucket?: TransactionQuery["bucket"];
  /** Zero-based. */
  page: number;
  pageSize: number;
};

/**
 * One row of the list.
 *
 * THE PORT'S ROW UNDER THIS FILE'S NAME, SINCE khipu-private#145, and the alias is what
 * keeps `TransactionTable` from importing the domain layer. `TransactionRecord`
 * in `src/domain/reporting.ts` declares the thirteen columns and argues why the
 * three flags are booleans; there is no mapping layer between it and this, which
 * is why this is `export type … = …` and not a second declaration to keep in
 * step. The `RawRow` that used to sit beside it — "SQLite has no boolean; the
 * flags arrive as 0/1 and are widened on the way out" — is gone: that widening
 * is now the adapter's, where it can be done once per dialect instead of once
 * per caller, and where Postgres needs none of it.
 */
export type TransactionRow = TransactionRecord & {
  /**
   * The Tax year of the CONFIRMED Work expense this Transaction is, or null (#58). Read
   * beside the page from the Work expense store rather than joined into the page query:
   * the marker is one small fact about a few rows, and the page query is the hot path
   * that two dialects' `.sql` files and a parity suite keep in step. A proposal or a
   * rejected proposal is no Work expense and carries no marker.
   */
  workExpenseYear: number | null;
};

/**
 * Rows per page.
 *
 * ONE PAGE IS WHAT GOES INTO MEMORY, not a window over something larger. The
 * previous design read 2,000 rows, serialised all of them into the page and
 * filtered in the browser; this reads exactly one page and counts the rest.
 *
 * LIMIT/OFFSET for the SCREEN, deliberately (the API walks a keyset, khipu-private#243). Keyset avoids the scan
 * OFFSET does and is the right answer at millions of rows — it also cannot jump
 * to a page, which is most of what a transaction list is for. Measured against
 * this table: the deepest page of 10,000 rows returns in about a millisecond,
 * because `tx_date` covers the sort. Choosing the more complex algorithm for a
 * cost that is not there would be the wrong trade, and the measurement is in the
 * test so the day it stops being true, it fails.
 */
export const PAGE_SIZE = DEFAULT_PAGE_SIZE;


/** Only what a caller may filter on, so a stray query string cannot reach SQL. */
export function parseFilter(params: Record<string, string | string[] | undefined>): TransactionFilter {
  const one = (k: string) => {
    const v = params[k];
    return (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
  };
  const view = one("view");
  const kind = one("kind");
  const direction = one("direction");
  const date = (k: string) => {
    const v = one(k);
    return v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined;
  };
  const page = Number(one("page") ?? 0);
  /* The rows-per-page control has to reach the query or it is a control that
     lies: it would change a number on screen while the server kept sending the
     same page. Bounded, because it is a URL parameter and `?size=1000000` is a
     way to ask the browser to render the whole table. */
  const size = Number(one("size") ?? PAGE_SIZE);
  return {
    pageSize: PAGE_SIZES.includes(size) ? size : PAGE_SIZE,
    page: Number.isInteger(page) && page >= 0 ? page : 0,
    view: view === "uncategorised" || view === "internal" ? view : "all",
    kind: kind === "dividend" ? "dividend" : undefined,
    q: one("q"),
    categoryId: one("category"),
    accountId: one("account"),
    from: date("from"),
    to: date("to"),
    direction: direction === "in" || direction === "out" ? direction : undefined,
    /* A CLOSED SET, because this reaches a WHERE clause (bound, but a stray value
       would silently match nothing). The Overview's chain links by Bucket. */
    bucket: BUCKETS.find((b) => b === one("bucket")),
  };
}

/**
 * The filter, as the reporting port receives it.
 *
 * `undefined` BECOMES `null`, WHICH IS THE WHOLE OF WHAT THIS FUNCTION DOES AND
 * IS NOT BUSYWORK. `parseFilter` reads a URL, where an absent parameter is
 * `undefined`; the port binds parameters, and `undefined` is not a bindable
 * value in either driver — `better-sqlite3` refuses it outright and `pg` sends
 * it as SQL NULL, so one adapter would throw where the other silently filtered.
 * `TransactionQuery` therefore declares `null`, and this is the one place the
 * two spellings meet. `?? null` per field rather than a loop, so adding a filter
 * to `TransactionFilter` and forgetting it here is a type error.
 *
 * `page` AND `pageSize` ARE DELIBERATELY NOT IN IT. They are paging and not
 * filtering, and the port takes them as separate arguments on
 * `transactionPage` alone — which is what stops `transactionMatches` and
 * `transactionViewCounts` being handed a window they must not narrow by.
 */
const portQuery = (f: TransactionFilter): TransactionQuery => ({
  view: f.view,
  q: f.q ?? null,
  categoryId: f.categoryId ?? null,
  accountId: f.accountId ?? null,
  from: f.from ?? null,
  to: f.to ?? null,
  direction: f.direction ?? null,
  kind: f.kind ?? null,
  bucket: f.bucket ?? null,
});

/** What one currency's worth of the filtered set adds up to. */
export type CurrencyTotal = { currency: string; amount: number };

export type TransactionPage = {
  rows: TransactionRow[];
  /** How many match the filter across the whole history. */
  total: number;
  /**
   * What they come to, one entry per currency, over the same filtered set.
   *
   * THE HEADER AND THE FOOTER USED TO DESCRIBE DIFFERENT SETS. The header has
   * always said "1,635 matches" for the whole filter; the footer summed the
   * fifty rows that happened to be rendered and printed the result in the same
   * bold as a real total. `DataTable`'s own header says totals belong to the
   * filtered set and never the visible page — which is true of every caller
   * that hands it all its rows, and was false here from the day this table went
   * server-paged. khipu-private#74 widens the gap rather than opening it: a parent filter
   * makes the page a smaller fraction of the set it is a page of.
   *
   * GROUPED RATHER THAN SUMMED, because a single figure across currencies is
   * the 1:1 assumption that put R$10,000 on the cashflow chart as €10,000. One
   * entry is a total the footer can print; more than one is a fact it has to
   * report instead. Not converted: the FX table has no business in the browser,
   * and this is a page of rows that each already carry their own currency.
   */
  totals: CurrencyTotal[];
  /** Zero-based, clamped to what exists. */
  page: number;
  pageCount: number;
  /** Echoed back, so the control can show the size actually used. */
  pageSize: number;
  /** Tab counts, each a real COUNT rather than the length of a window. */
  counts: { all: number; uncategorised: number; internal: number };
  /** Where the next page starts, or null on the last one. The API turns it into a cursor. */
  next: TransactionAfter | null;
};

/**
 * `after` SWITCHES FROM PAGE NUMBERS TO A KEYSET: the rows strictly after that
 * (date, id), `page` ignored and reported as 0. The API walks this way (khipu-private#243) -
 * see `src/lib/pagination/cursor.ts`; the screen passes none and pages by
 * number, as it always did. Either way one extra row is read to learn whether a
 * next page exists, and `total`/`totals` are over the whole filtered set.
 */
export async function queryTransactions(
  scope: Scope, f: TransactionFilter, pageSize = f.pageSize ?? PAGE_SIZE,
  after: TransactionAfter | null = null,
): Promise<TransactionPage> {
  const query = portQuery(f);

  /* THE COUNT AND THE FOOTER TOTAL ARE ONE READ, SINCE khipu-private#145. They were two
     statements over one hand-built clause, which was better than the footer
     summing the page it was rendering and was still two places for a predicate
     to be edited into one of. Grouped by currency, `total` is the SUM of these
     counts — so the header's figure and the footer's cannot describe different
     sets even in principle. `src/domain/reporting.ts` § CurrencyMatch argues it,
     and `transaction-matches.sql` in each adapter's `sql` directory is where it
     happens. */
  const matches = await scope.store.reports.transactionMatches(query);

  const total = matches.reduce((n, m) => n + m.transactions, 0);
  const totals: CurrencyTotal[] = matches.map(
    ({ currency, amount }) => ({ currency, amount }),
  );

  /* Clamped, so a hand-edited `?page=999` lands on the last real page rather
     than on a convincing-looking empty list. */
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = after ? 0 : Math.min(Math.max(f.page, 0), pageCount - 1);

  /* THE PAGE AND THE TAB COUNTS GO TOGETHER, BECAUSE NEITHER NEEDS THE OTHER'S
     ANSWER. On Postgres a sequential pair is two round trips where one will do,
     and on SQLite the `Promise.all` costs nothing because both resolve
     already-computed values. `getProfile` in `src/lib/profile.ts` makes the same
     call for the same reason.

     THE TAB COUNTS IGNORE EVERY OTHER FILTER, and since khipu-private#145 the SIGNATURE is
     what enforces it rather than a convention: `transactionViewCounts()` takes
     no query at all. A tab is a place to go, and a count that changed as the
     reader typed in the search box would be a count of something its own label
     does not describe. */
  const [peeked, counts] = await Promise.all([
    scope.store.reports.transactionPage(query, peek(pageSize), after ? 0 : page * pageSize, after),
    scope.store.reports.transactionViewCounts(),
  ]);

  const { items: window, next } = windowOf(
    peeked, pageSize, (r): TransactionAfter => ({ date: r.date, id: r.id }),
  );
  const marked = new Map(
    (await scope.store.workExpenses.confirmedAmong(window.map((r) => r.id))).map((m) => [m.transactionId, m.year]),
  );
  const rows: TransactionRow[] = window.map((r) => ({ ...r, workExpenseYear: marked.get(r.id) ?? null }));

  return {
    rows,
    next,
    total,
    totals,
    page,
    pageCount,
    pageSize,
    counts,
  };
}
