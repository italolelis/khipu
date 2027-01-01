"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ClearFilters, filterControl } from "@/components/ui/filter-bar";
import { Swatch } from "@/components/charts/PartsBar";
import { CategoryPicker } from "@/components/category-picker";
import { SplitDialog } from "@/components/transactions/SplitDialog";
import { TransactionDrawer } from "@/components/transactions/TransactionDrawer";
import type { AccountKind } from "@/lib/schema";
import { NewTransactionDialog } from "@/components/transactions/NewTransactionDialog";
import { childrenOf } from "@/lib/category-tree";
import { nextQuery } from "@/lib/transactions/next-query";
import type { CurrencyTotal } from "@/lib/transactions/query";
import { timeChoiceOf, timeChoices } from "@/lib/transactions/time-choice";
import { bucketColor, bucketLabel, isSpend } from "@/lib/buckets";
import { DataTable } from "@/components/ui/data-table";
import { Money, WithAmounts } from "@/components/ui/money";
import { usePrivacy } from "@/components/ui/privacy";
import { amountPattern, dayHeading, formatDate } from "@/lib/format";
import { useRefresh } from "@/lib/use-refresh";
import { cn } from "@/lib/utils";
import { useDateFormat } from "@/components/ui/date-format";

export type Row = {
  id: number; date: string; amount: number; currency: string;
  description: string; counterparty: string | null;
  categoryId: string | null; isInternal: boolean; manual: boolean; account: string;
  /** How many parts this payment is divided into. 0 when it is not split. */
  splitInto?: number;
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

/* THE VIEW IS ONE OF THE CATEGORY LIST'S ANSWERS, and was three buttons beside it. "Not sorted
   yet" and "between your accounts" are what a row's Category cell says when it has none, so the
   place to ask for them is where a Category is asked for. The prefix keeps them apart from ids. */
const VIEW = "view:";
const LEADING = [
  { value: "", label: "Any category" },
  { value: `${VIEW}uncategorised`, label: "Not sorted yet" },
  { value: `${VIEW}internal`, label: "Between your accounts" },
];

/** Two to a line on a phone, whatever their longest option would ask for. */
const HALF = "max-sm:min-w-0 max-sm:basis-[calc(50%-0.25rem)]";

/** The filters a link can set and no control here shows: named, so the reader can see and drop one. */
const DIRECTION = { in: "Money in only", out: "Money out only" } as const;

export function TransactionTable({
  rows, categories, counts, accounts, view, total, totals, page, pageCount, pageSize,
  accountList, query, today,
}: {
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
  /** The server's date: which year a heading may leave out, and what "last month" means. */
  today?: string;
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
  const now = today ?? rows[0]?.date ?? "";
  const setParam = (patch: Record<string, string | undefined>) => {
    const next = nextQuery(new URLSearchParams(params.toString()), patch);
    router.push(`${pathname}?${next.toString()}`);
  };
  const [toast, setToast] = useState<string | null>(null);
  const refresh = useRefresh();
  const blurred = usePrivacy();
  const df = useDateFormat();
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

  const times = now ? timeChoices(now) : [];
  const from = params.get("from") ?? undefined;
  const to = params.get("to") ?? undefined;
  const time = timeChoiceOf(times, from, to);
  const bucket = params.get("bucket");
  const direction = params.get("direction");
  const named = [
    query.kind === "dividend" && { key: "kind", label: "Dividends only" },
    bucket && { key: "bucket", label: `${bucketLabel(bucket)} only` },
    direction && direction in DIRECTION && { key: "direction", label: DIRECTION[direction as keyof typeof DIRECTION] },
  ].filter((x) => !!x);
  const narrowed = Boolean(query.q || query.category || query.account || view !== "all" || from || to || named.length);
  /* `category=none` IS AN OLDER LINK'S SPELLING of the same rows, so it is the same answer here. */
  const category = view !== "all" ? `${VIEW}${view}` : query.category === "none" ? `${VIEW}uncategorised` : query.category ?? "";

  return (
    <div className="flex flex-col gap-6">
      {/* ONE ROW, FROM THE WIDEST QUESTION TO THE NARROWEST: some words, then a Category, an
          account and a span. All of it is in the URL and all of it is answered by the server
          over the whole history, which is why the box says how many it searches. */}
      <div role="search" className="flex flex-wrap items-center gap-2">
        {counts.all > 0 && (
          <>
            <form className="min-w-[12rem] flex-[1_1_14rem]" onSubmit={(e) => {
              e.preventDefault();
              const v = new FormData(e.currentTarget).get("q");
              setParam({ q: String(v ?? "").trim() || undefined });
            }}>
              <input
                name="q" type="search" key={query.q ?? ""} defaultValue={query.q ?? ""}
                aria-label="Search all transactions"
                placeholder={`Search ${counts.all.toLocaleString()} transactions`}
                className={cn(filterControl, "w-full px-4 placeholder:text-muted-foreground")}
              />
            </form>
            {/* TWO KINDS OF ANSWER IN ONE LIST: a Category, or one of the two things a row says
                instead of one. Choosing either clears the other. */}
            <CategoryPicker
              label="Category" value={category} className={cn(filterControl, "sm:max-w-[13rem]", HALF)}
              onChange={(v) => setParam(v.startsWith(VIEW)
                ? { view: v.slice(VIEW.length), category: undefined } : { view: undefined, category: v || undefined })}
              categories={categories}
              leading={LEADING}
            />
            <select
              aria-label="Account" value={query.account ?? ""} className={cn(filterControl, "sm:max-w-[13rem]", HALF)}
              onChange={(e) => setParam({ account: e.target.value || undefined })}
            >
              <option value="">Any account</option>
              {accountList.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            {times.length > 0 && (
              <select
                aria-label="Time" value={time?.key ?? "link"} className={cn(filterControl, HALF)}
                onChange={(e) => {
                  const next = times.find((t) => t.key === e.target.value);
                  setParam({ from: next?.from, to: next?.to });
                }}
              >
                {/* A link's own dates, which are none of the list's. */}
                {!time && <option value="link">{[from && `From ${formatDate(from, df)}`, to && `to ${formatDate(to, df)}`].filter(Boolean).join(" ")}</option>}
                {times.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
              </select>
            )}
          </>
        )}
        <Button variant="outline" className={HALF} onClick={() => setAdding(true)}>Add transaction</Button>
      </div>

      {narrowed && counts.all > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-base text-muted-foreground">
          <span className="tnum" data-slot="match-count">
            {total.toLocaleString()} match{total === 1 ? "" : "es"}
          </span>
          {named.map((n) => (
            <Button key={n.key} size="sm" variant="outline" onClick={() => setParam({ [n.key]: undefined })}>
              {n.label}<X aria-hidden /><span className="sr-only">, remove</span>
            </Button>
          ))}
          <ClearFilters
            show
            onClear={() => setParam({
              q: undefined, category: undefined, account: undefined, kind: undefined, view: undefined,
              bucket: undefined, from: undefined, to: undefined, direction: undefined,
            })}
          />
        </div>
      )}

      {/* ABOVE THE TABLE AND BELOW THE CONTROL THAT CAUSED IT, so the sentence
          sits between the filter a reader just set and the figures it changed
          the meaning of. */}
      {subtree && (
        <p data-slot="subtree-note" className="max-w-[80ch] text-base text-pretty text-muted-foreground">
          <strong className="font-semibold text-foreground">{subtree.name}</strong> is a
          parent category, so this list covers what is filed on it and on its{" "}
          <strong className="font-semibold text-foreground tabular-nums">
            {subtree.children.length}
          </strong>{" "}
          {/* Agreed with the number of children, not assumed plural. The
              settings screen shipped "1 subcategory move to top level and keep
              their own bucket" past a test that only looked for the word. */}
          {subtree.children.length === 1 ? "subcategory" : "subcategories"} –{" "}
          {subtree.children.join(", ")}. The match count above and the total below describe
          that whole set; filter to a subcategory to see only its own.
        </p>
      )}

      {toast && (
        <p className="rounded-lg bg-surface-2 px-3.5 py-2 text-base text-[var(--pos)]">{toast}</p>
      )}

      {/* NOTHING IMPORTED AND NOTHING MATCHING ARE TWO ANSWERS. A search with no hits read
          "No transactions yet", beside a figure counting thousands. */}
      {counts.all === 0 && rows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border px-6 py-16 text-center text-base text-muted-foreground">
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
        empty={view === "uncategorised" ? "Everything is filed under a category." : "Nothing to show."}
        /* BY DAY, because a ledger is read as "what happened on Thursday" and the same date was
           printed on five rows running. The rows arrive newest first from the server. */
        group={{
          key: (r) => r.date,
          render: (of, edge) => <DayRow rows={of} edge={edge} year={now.slice(0, 4)} />,
        }}
        columns={[
          {
            key: "description", header: "Description", width: "38%", className: "max-w-0",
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
            render: (r) => (
              /* THE ROW OPENS THE DRAWER FROM HERE, a real button so the keyboard
                 gets what the pointer gets (khipu-private#419). Spans inside, because a button
                 holds phrasing content only. */
              <button
                type="button" onClick={() => setOpenRow(r)} aria-haspopup="dialog"
                className="block w-full text-left hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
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
                  className="block truncate font-medium"
                  title={blurred && amountPattern().test(r.description) ? undefined : r.description}
                  data-verbatim
                >
                  <WithAmounts text={r.counterparty ?? r.description} verbatim />
                </span>
                {/* ON A PHONE THE ROW IS TWO LINES: the columns beside this one are not drawn
                    there, and a row with no Category on it could not be checked. */}
                <span className="mt-1 flex items-center gap-2 text-muted-foreground sm:hidden">
                  <Filed row={r} category={r.categoryId ? catById.get(r.categoryId) : undefined} />
                </span>
              </button>
            ),
          },
          {
            key: "account", header: "Account", width: "24%", secondary: true, className: "max-w-0",
            render: (r) => <span className="block truncate text-muted-foreground">{r.account}</span>,
          },
          {
            key: "category", header: "Category", width: "22%", secondary: true, className: "max-w-0",
            render: (r) => {
              /* A LABEL, NOT A CONTROL: choosing a Category happens in the drawer, where the
                 reader also chooses how far the change reaches and sees what it does to totals.
                 The label opens it. One with no Category wears a dashed box, the mark for a
                 place something goes. */
              const open = r.categoryId || r.isInternal || r.splitInto;
              return (
                <button
                  type="button" onClick={() => setOpenRow(r)} aria-haspopup="dialog"
                  className={cn("flex max-w-full items-center gap-2 text-left",
                    open ? "hover:underline" : "-my-1 rounded-lg border border-dashed border-[var(--reference)] px-3 py-0.5 font-medium hover:bg-accent")}
                >
                  {open
                    ? <Filed row={r} category={r.categoryId ? catById.get(r.categoryId) : undefined} />
                    : "Choose"}
                </button>
              );
            },
          },
          {
            key: "amount", header: "Amount", align: "right", width: "16%",
            render: (r) => (
              <span className="font-semibold whitespace-nowrap">
                {/* To the cent: a ledger row is what was booked. Whole units read
                    a 0.38 fee as "-$0" and a 3.33 coupon as "$3". SIGNED BOTH WAYS and in
                    ink: a plus is what says money came in, and a colour alone did. */}
                <Money n={r.amount} currency={r.currency} decimals signed />
              </span>
            ),
            /* OVER EVERYTHING THE FILTER SELECTED, WHICH IT SAID AND DID NOT DO.
               The argument was right and the implementation was the rows in
               view: `DataTable` hands a footer the rows it was given, and in
               server mode the rows it was given ARE one page. So the header
               counted 1,635 matches and the bold figure under the column summed
               the fifty underneath it — and the bold one is the one that reads
               as a total. The sum now comes from SQL over the same WHERE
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
                  <span className="text-sm font-normal text-muted-foreground">
                    {totals.map((t) => t.currency).join(", ")} – no one total
                  </span>
                );
              }
              return <Money n={totals[0]!.amount} currency={totals[0]!.currency} decimals />;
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
          onClose={() => setOpenRow(null)}
          onSaved={saved}
          onSplit={(r) => setSplitFor(r)}
        />
      )}
    </div>
  );
}

/**
 * What a row is filed under, in the words the ledger uses.
 *
 * A MISSING CATEGORY IS A TASK AND AN INTERNAL ROW IS NOT SPENDING (khipu-private#107). The
 * wording is the reader's, not the schema's: "Not sorted yet" is what the figure above counts as
 * left to sort, and "Between your accounts" says why the row is in no budget. A split payment has
 * no one Category; the parts carry them.
 */
function Filed({ row: r, category: c }: { row: Row; category?: Cat }) {
  if (r.splitInto) return <span className="truncate">Split into {r.splitInto} parts</span>;
  if (r.isInternal) return <span className="truncate text-muted-foreground">Between your accounts</span>;
  if (!c) return <span className="truncate">Not sorted yet</span>;
  return (
    <>
      {/* INCOME IS OUTLINED: it is money in, and the three filled squares are where money went. */}
      {isSpend(c.bucket)
        ? <Swatch color={bucketColor(c.bucket)} />
        : <span aria-hidden className="size-3 shrink-0 rounded-[3px] border-2 border-foreground" />}
      <span className="truncate">{c.name}</span>
    </>
  );
}

/**
 * A day, and what its rows come to.
 *
 * NO SUM FOR A DAY THIS PAGE CUTS IN TWO, or for one with two currencies. Half a day's net looks
 * exactly like the day's, and nothing on the row would say which it was; so it says where the
 * rest is instead.
 */
function DayRow({ rows, edge, year }: { rows: Row[]; edge: { before: boolean; after: boolean }; year: string }) {
  const { date, currency } = rows[0]!;
  const one = rows.every((r) => r.currency === currency);
  return (
    <span className="flex items-baseline justify-between gap-4">
      <time dateTime={date} title={date} className="font-semibold">{dayHeading(date, year)}</time>
      <span className="text-right text-muted-foreground tnum">
        {edge.before ? "Continued from the page before"
          : edge.after ? "More on the next page"
          : one && <Money n={rows.reduce((n, r) => n + r.amount, 0)} currency={currency} decimals signed />}
      </span>
    </span>
  );
}
