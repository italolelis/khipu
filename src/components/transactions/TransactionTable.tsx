"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Plus, Split as SplitIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ClearFilters, FilterBar, filterControl } from "@/components/ui/filter-bar";
import { CategoryPicker } from "@/components/category-picker";
import { SplitDialog } from "@/components/transactions/SplitDialog";
import { TransactionDrawer } from "@/components/transactions/TransactionDrawer";
import type { AccountKind } from "@/lib/schema";
import { NewTransactionDialog } from "@/components/transactions/NewTransactionDialog";
import { childrenOf } from "@/lib/category-tree";
import { nextQuery } from "@/lib/transactions/next-query";
import type { CurrencyTotal } from "@/lib/transactions/query";
import { bucketColor, isSpend } from "@/lib/buckets";
import { DataTable } from "@/components/ui/data-table";
import { Money, WithAmounts } from "@/components/ui/money";
import { usePrivacy } from "@/components/ui/privacy";
import { amountPattern } from "@/lib/format";
import { useRefresh } from "@/lib/use-refresh";
import { cn } from "@/lib/utils";
import { Dt } from "@/components/ui/date-text";

export type Row = {
  id: number; date: string; amount: number; currency: string;
  description: string; counterparty: string | null;
  categoryId: string | null; isInternal: boolean; manual: boolean; account: string;
  /** How many parts this payment is divided into. 0 when it is not split. */
  splitInto?: number;
  /** The Tax year of the CONFIRMED Work expense this is, or absent/null when it is not one (#58). */
  workExpenseYear?: number | null;
};
/**
 * `parentId` IS HERE SO THE PICKER CAN NAME A SUBCATEGORY AFTER ITS PARENT.
 * Optional, because a Category without one is the state nearly every row is in
 * and `null` written out on each is noise; the picker normalises the two.
 * Structural rather than `CategoryRow`, which is `lib/category-tree`'s own
 * reason: three overlapping shapes, and asking for the fields lets all three
 * through without either file importing the other.
 */
export type Cat = { id: string; name: string; bucket: string; parentId?: string | null };
export type Acct = {
  id: string; name: string; currency: string; kind: AccountKind;
  /** Display name of the bank, not the adapter id. See sources/registry. */
  institution: string;
  synced: boolean;
};

const FILTERS = ["uncategorised", "all", "internal"] as const;
type Filter = (typeof FILTERS)[number];

export function TransactionTable({
  rows, categories, counts, accounts, view, total, totals, page, pageCount, pageSize,
  accountList, query, workItemKinds = {},
}: {
  /** The pack's closed list of Work expense item kinds, for the drawer's picker (#62). */
  /** The pack's item kinds by Tax year of the purchase, for the drawer (#62). */
  workItemKinds?: Record<number, Array<{ key: string; label: string; hint: string }>>;
  rows: Row[]; categories: Cat[]; counts: Record<string, number>; accounts: Acct[];
  /** The server-side filter this page was rendered for. */
  view: string;
  /** How many match it in the whole history, not how many were sent. */
  total: number;
  /**
   * What they come to, one entry per currency — the footer's figure.
   *
   * FROM THE SERVER, BECAUSE THE ROWS HERE ARE ONE PAGE. This column's footer
   * summed `rs` and printed the result in the same bold a real total gets,
   * under a header counting the whole filter: two figures, two sets, and the
   * bold one describing the smaller. khipu-private#74 is where that stopped being tolerable
   * — a parent filter makes the page a smaller fraction of the set it is a page
   * of — but the gap predates it and this closes it rather than widening it.
   *
   * In currency order, which the query does, so the "no one total" line names
   * them the same way twice running.
   */
  totals: CurrencyTotal[];
  /** Zero-based page in view, how many there are, and how big each one is. */
  page: number;
  pageCount: number;
  pageSize: number;
  accountList: Array<{ id: string; name: string }>;
  /** Active search term and category, so the controls show the current state. */
  query: { q?: string; category?: string; account?: string; kind?: string };
}) {
  /* THE FILTER LIVES IN THE URL, not in component state.
   *
   * It was local state over a fixed 2,000-row window, which is why a categorised
   * transaction seemed to vanish: it left the uncategorised tab, and anything
   * older than the window was not in "all" either. Now the server answers the
   * filter, so the whole history is reachable — and a filtered view is a link
   * that survives a reload and comes back with the back button. */
  const router = useRouter();
  const params = useSearchParams();
  const pathname = usePathname();
  const filter = view as Filter;

  const setParam = (patch: Record<string, string | undefined>) => {
    const next = nextQuery(new URLSearchParams(params.toString()), patch);
    router.push(`${pathname}?${next.toString()}`);
  };
  const [toast, setToast] = useState<string | null>(null);
  const refresh = useRefresh();
  const blurred = usePrivacy();
  const [openRow, setOpenRow] = useState<Row | null>(null);
  const [splitFor, setSplitFor] = useState<Row | null>(null);
  const [adding, setAdding] = useState(false);

  const catById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  /* WHICH SET THE FIGURES ON THIS PAGE ARE ABOUT, when the answer is not the
     obvious one.

     Filtering to a Parent category returns everything filed beneath it (khipu-private#74),
     which is what the reader who made the grouping wanted and is invisible in
     the result: "148 matches" against a Category they filed twelve things on
     reads as a number that is wrong rather than one that is wider. So the page
     names the parent and its Subcategories, and does it only when there are
     any — a Category with no children behaves exactly as it did, down to the
     absence of a sentence about a subtree it does not have.

     `parentId` NORMALISED FIRST, as the picker does: absent and null are one
     answer, and callers should not have to write `parentId: null` on rows that
     never had one. */
  const subtree = useMemo(() => {
    const id = query.category;
    // `none` is a predicate wearing an id's clothes — the uncategorised set has
    // no parent and no children, whatever a category of that name would have.
    if (!id || id === "none") return null;
    const parent = catById.get(id);
    if (!parent) return null;
    const kids = childrenOf(categories.map((c) => ({ ...c, parentId: c.parentId ?? null })), id);
    return kids.length ? { name: parent.name, children: kids.map((c) => c.name) } : null;
  }, [query.category, categories, catById]);

  /* Offer only the categories that make sense for the SIGN of the row.
   *
   * A credit can only be income or a refund; an outgoing can only be spending.
   * Showing all twenty-four in both cases invites the mistake that is hardest
   * to see afterwards — a salary filed under Groceries moves the amount to the
   * wrong side of the cashflow entirely, and the transaction itself still
   * looks perfectly ordinary in the list.
   *
   * Split once, not per row: this list is rendered for every visible
   * transaction. */
  const [incomeCats, spendCats] = useMemo(() => [
    categories.filter((c) => !isSpend(c.bucket)),
    categories.filter((c) => isSpend(c.bucket)),
  ], [categories]);

  // No slice. The old cap of 400 was a workaround for having no pagination,
  // and it silently hid rows: a total computed over "the first 400" is wrong
  // and looks right.
  /* No second filtering pass. The server has answered the filter in SQL, and
     re-applying it here would silently disagree with it — the browser copy did
     not know about splits, so every split payment counted as uncategorised. */
  const visible = rows;


  /* The drawer's saves: a message, then the refetch a server action cannot do
     itself (see lib/use-refresh.ts). */
  const saved = (message: string) => {
    setToast(message);
    refresh();
    setTimeout(() => setToast(null), 4000);
  };

  return (
    <div className="flex flex-col gap-4">
      <FilterBar
        tabs={rows.length > 0 || counts.all > 0
          ? FILTERS.map((f) => ({ key: f, label: f, count: counts[f] ?? counts.all }))
          : undefined}
        active={filter}
        onTab={(f) => setParam({ view: f === "all" ? undefined : f })}
        actions={
          <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>
            <Plus className="size-3.5" /> Add transaction
          </Button>
        }
        summary={
          <>
            {total.toLocaleString()} match{total === 1 ? "" : "es"}
            {pageCount > 1 && ` · page ${page + 1} of ${pageCount}`}
          </>
        }
      >
        {counts.all > 0 && (
          <>
            {/* A named slice arrives from elsewhere — a link from the Payers
                table — so it has to be visible and removable here, or the reader
                is looking at a filtered list with no sign that it is one. */}
            {query.kind === "dividend" && (
              <button
                onClick={() => setParam({ kind: undefined })}
                className="flex items-center gap-1.5 rounded-full border border-foreground bg-foreground px-3 py-1 text-[12px] font-semibold text-background"
              >
                Dividends only ✕
              </button>
            )}
            {/* TWO LEADING ANSWERS, WHICH NO OTHER PICKER HAS. "Any category" is
                the absence of a filter and "Uncategorised" is a filter; folding
                them together would be the one surface this component could not
                serve. */}
            <CategoryPicker
              label="Category" value={query.category ?? ""} className={filterControl}
              onChange={(v) => setParam({ category: v || undefined })}
              categories={categories}
              leading={[
                { value: "", label: "Any category" },
                { value: "none", label: "Uncategorised" },
              ]}
            />

            <select
              aria-label="Account" value={query.account ?? ""} className={filterControl}
              onChange={(e) => setParam({ account: e.target.value || undefined })}
            >
              <option value="">Any account</option>
              {accountList.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>

            <form onSubmit={(e) => {
              e.preventDefault();
              const v = new FormData(e.currentTarget).get("q");
              setParam({ q: String(v ?? "").trim() || undefined });
            }}>
              {/* Searches the whole history in SQL. There is no second search
                  box over the page in view — two of them, one covering 10,000
                  rows and one covering 50, is a question with two answers. */}
              <input
                name="q" defaultValue={query.q ?? ""} placeholder="Search all history…"
                className={cn(filterControl, "w-56")}
              />
            </form>

            <ClearFilters
              /* THE FILTERS A LINK CAN CARRY WITH NO CONTROL OF THEIR OWN (an Overview
                 figure's bucket, window and direction) are read from the address bar
                 and cleared with the rest: a filter nobody can see or remove would
                 leave a reader on a set they cannot explain. */
              show={Boolean(query.q || query.category || query.account || query.kind
                || ["bucket", "from", "to", "direction"].some((k) => params.get(k)))}
              onClear={() => setParam({
                q: undefined, category: undefined, account: undefined, kind: undefined,
                bucket: undefined, from: undefined, to: undefined, direction: undefined,
              })}
            />
          </>
        )}
      </FilterBar>

      {/* ABOVE THE TABLE AND BELOW THE CONTROL THAT CAUSED IT, so the sentence
          sits between the filter a reader just set and the figures it changed
          the meaning of. */}
      {subtree && (
        <p
          data-slot="subtree-note"
          className="rounded-lg bg-surface-2 px-3.5 py-2 text-[12.5px] text-muted-foreground"
        >
          <strong className="font-semibold text-foreground">{subtree.name}</strong> is a
          parent category, so this list covers what is filed on it and on its{" "}
          <strong className="font-semibold text-foreground tabular-nums">
            {subtree.children.length}
          </strong>{" "}
          {/* Agreed with the number of children, not assumed plural. The
              settings screen shipped "1 subcategory move to top level and keep
              their own bucket" past a test that only looked for the word. */}
          {subtree.children.length === 1 ? "subcategory" : "subcategories"} —{" "}
          {subtree.children.join(", ")}. The match count above and the total below describe
          that whole set; filter to a subcategory to see only its own.
        </p>
      )}

      {toast && (
        <p className="rounded-lg bg-surface-2 px-3.5 py-2 text-[12.5px] text-[var(--pos)]">{toast}</p>
      )}

      {rows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border px-6 py-16 text-center text-[13px] text-muted-foreground">
          No transactions yet.{" "}
          <Link href="/sources/import" className="underline">Bring a statement in</Link>, connect a
          source under <Link href="/sources/connections" className="underline">Connections</Link> and hit
          Sync, or add one by hand.
        </div>
      ) : (
      <DataTable
        rows={visible}
        rowKey={(r) => String(r.id)}
        server={{
          page, pageCount, total, pageSize,
          onPage: (p) => setParam({ page: p ? String(p) : undefined }),
          onPageSize: (n) => setParam({ size: String(n), page: undefined }),
        }}
        initialSort={{ key: "date", dir: "desc" }}
        searchPlaceholder="Search merchant or description…"
        empty={filter === "uncategorised" ? "Everything is categorised — nice." : "Nothing to show."}
        columns={[
          {
            key: "date", header: "Date", sort: (r) => r.date,
            render: (r) => <span className="tnum whitespace-nowrap text-muted-foreground"><Dt iso={r.date} /></span>,
          },
          {
            key: "description", header: "Description",
            /* THE FOOTER SAYS WHAT IT TOTALS (khipu-private#107). The figure under the
               amount column is the server's sum over the whole filter, and a reader
               on page 1 of 37 cannot tell that from the page's own: "Net of all 906
               matches" names the set, from the same `total` the header counts. Net,
               because the rows run both ways and the sum is money in less money out. */
            total: () => (
              <span data-slot="footer-scope" className="font-normal text-muted-foreground">
                {total === 1 ? "Net of this match" : `Net of all ${total.toLocaleString()} matches`}
              </span>
            ),
            sort: (r) => r.counterparty ?? r.description,
            search: (r) => `${r.description} ${r.counterparty ?? ""} ${r.account}`,
            render: (r) => (
              /* THE ROW OPENS THE DRAWER FROM HERE, a real button so the keyboard
                 gets what the pointer gets (khipu-private#419). Spans inside, because a button
                 holds phrasing content only. */
              <button
                type="button" onClick={() => setOpenRow(r)} aria-haspopup="dialog"
                className={cn("block w-full text-left hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none", r.isInternal && "opacity-55")}
              >
                {/* `data-verbatim`: the tooltip is the BANK's description, echoed
                    whole so a truncated row can still be read in full. It often
                    contains a date in the bank's own spelling, and the date
                    sweep would otherwise ask this to obey the reader's format —
                    which would mean rewriting somebody else's free text.

                    IT CARRIES AMOUNTS TOO — "Card transaction of 58.00 EUR" —
                    which privacy mode has to hide like any other (khipu-private#377; the
                    sweep found it). A tooltip cannot hold a blurred marker, so
                    under privacy one with an amount in it is dropped; the text
                    goes through `WithAmounts verbatim`, which marks the amount
                    and leaves the bank's words and dates as written. */}
                <span
                  className="block max-w-[26rem] truncate"
                  title={blurred && amountPattern().test(r.description) ? undefined : r.description}
                  data-verbatim
                >
                  <WithAmounts text={r.counterparty ?? r.description} verbatim />
                </span>
                <span className="block text-[10.5px] text-muted-foreground">
                  {r.account}
                  {r.workExpenseYear != null && (
                    <span title="You marked this as a Work expense. It stays in your spending." data-slot="work-expense-marker">
                      {" "}&middot; Work expense {r.workExpenseYear}
                    </span>
                  )}
                </span>
              </button>
            ),
          },
          {
            key: "amount", header: "Amount", align: "right", sort: (r) => r.amount,
            render: (r) => (
              <span className={cn("font-semibold whitespace-nowrap", r.amount > 0 && "text-[var(--pos)]")}>
                {/* To the cent: a ledger row is what was booked. Whole units read
                    a 0.38 fee as "-$0" and a 3.33 coupon as "$3". */}
                <Money n={r.amount} currency={r.currency} decimals />
              </span>
            ),
            /* OVER EVERYTHING THE FILTER SELECTED, WHICH IT SAID AND DID NOT DO.
               The argument was right and the implementation was the rows in
               view: `DataTable` hands a footer the rows it was given, and in
               server mode the rows it was given ARE one page. So the header
               counted 1,635 matches and the bold figure under the column summed
               the fifty underneath it — and the bold one is the one that reads
               as a total. It is the same defect as the tab labelled "all 2000",
               one column over, and khipu-private#74 is where it became untenable: a Parent
               category filter makes the page a smaller fraction of the set it
               is a page of, so the two figures diverge further the more useful
               the filter is. The sum now comes from SQL over the same WHERE
               clause as the count, and `rs` is deliberately ignored.

               AND ONLY WHEN THEY ARE ALL IN ONE CURRENCY. This summed raw
               amounts and stamped the FIRST row's symbol on the result, so a
               filter spanning a euro account and a Brazilian one produced a
               number that was neither — the same 1:1 assumption that put
               R$10,000 on the cashflow chart as €10,000, on the very screen it
               was found from. Asked of the whole filtered set rather than of
               the page, that guard also stops being defeatable by a page that
               happens to be all one currency.

               NOT CONVERTED, DELIBERATELY. Converting would mean shipping the FX
               table to the browser, which `property/present.ts` refuses for the
               same reason. A row already carries its own currency correctly;
               what cannot be honestly stated is a single total across several,
               so it is not stated. */
            total: () => {
              if (totals.length === 0) return null;
              if (totals.length > 1) {
                return (
                  <span className="text-[11px] font-normal text-muted-foreground">
                    {totals.map((t) => t.currency).join(", ")} — no one total
                  </span>
                );
              }
              return <Money n={totals[0]!.amount} currency={totals[0]!.currency} decimals />;
            },
          },
          {
            key: "category", header: "Category",
            sort: (r) => (r.categoryId ? catById.get(r.categoryId)?.name ?? "" : "~"),
            render: (r) => {
              /* A LABEL, NOT A CONTROL: choosing a Category now happens in the
                 drawer, where the reader also chooses how far the change
                 reaches and sees what it does to totals. The label opens it. A
                 split payment has no single category — the parts carry them. */
              if (r.splitInto) {
                return (
                  <button
                    type="button" onClick={() => setOpenRow(r)} aria-haspopup="dialog"
                    className="flex items-center gap-1.5 text-[12px] text-muted-foreground hover:text-foreground"
                  >
                    <SplitIcon className="size-3" aria-hidden />
                    Split into {r.splitInto} parts
                  </button>
                );
              }
              /* A MISSING CATEGORY IS A TASK AND AN INTERNAL ROW IS NOT SPENDING
                 (khipu-private#107). The wording is the reader's, not the schema's:
                 "Not sorted yet" is what the band above counts as left to sort, and
                 "Between your accounts" says why the row is in no budget. Both stay
                 buttons, because the drawer is where either is settled. */
              if (r.isInternal) {
                return (
                  <button
                    type="button" onClick={() => setOpenRow(r)} aria-haspopup="dialog"
                    className="text-left text-[12px] text-muted-foreground hover:underline"
                  >
                    Between your accounts
                  </button>
                );
              }
              const c = r.categoryId ? catById.get(r.categoryId) : null;
              return (
                <div className="flex items-center gap-1.5">
                  {c && <span className="size-2 shrink-0 rounded-[2px]" style={{ background: bucketColor(c.bucket) }} />}
                  <button
                    type="button" onClick={() => setOpenRow(r)} aria-haspopup="dialog"
                    className={cn(
                      "max-w-[13rem] truncate text-left text-[12px] hover:underline",
                      !r.categoryId && "text-[var(--chart-4)]",
                    )}
                  >
                    {c ? c.name : "Not sorted yet"}
                  </button>
                  {r.manual && <Badge variant="secondary" className="font-normal">manual</Badge>}
                </div>
              );
            },
          },
        ]}
      />
      )}

      {adding && (
        <NewTransactionDialog
          accounts={accounts} categories={categories}
          onClose={() => setAdding(false)} onSaved={(m) => { setToast(m); refresh(); }}
        />
      )}

      {splitFor && (
        <SplitDialog
          row={splitFor}
          /* Only categories that match the SIGN, for the same reason the
             per-row picker filters: a part of a payment cannot be income. */
          categories={splitFor.amount > 0 ? incomeCats : spendCats}
          onClose={() => setSplitFor(null)}
          onSaved={(m) => { setToast(m); refresh(); }}
        />
      )}

      {openRow && (
        <TransactionDrawer
          row={openRow}
          categories={categories}
          workItemKinds={workItemKinds}
          onClose={() => setOpenRow(null)}
          onSaved={saved}
          onSplit={(r) => setSplitFor(r)}
        />
      )}
    </div>
  );
}
