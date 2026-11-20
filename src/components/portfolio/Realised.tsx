"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Section, Empty } from "@/components/ui/section";
import { DataTable } from "@/components/ui/data-table";
import { FilterBar } from "@/components/ui/filter-bar";
import { coinUnits, formatDate } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { Dt } from "@/components/ui/date-text";
import { useDateFormat } from "@/components/ui/date-format";
import { TONE_TEXT } from "@/components/ui/tone";
import { DISPOSAL_ORDER, type RealisedSummary, type RefusalKind } from "@/lib/lots";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   WHAT I MADE ON WHAT I SOLD — the fifth of Portfolio's views.

   THE APP HAS KNOWN THIS ALL ALONG AND NEVER SAID IT. `buildLots` has produced a
   disposal per sale since per-lot cost basis arrived, with proceeds prorated
   when part of a sale could not be matched, and `.disposals` was read by nothing
   outside its own tests. Every other figure on this route is about what is held
   now; this is the only one about money already taken off the table.

   A VIEW RATHER THAN A SECTION, BECAUSE IT IS A DIFFERENT TENSE. `GLOSSARY.md`
   § Realised gain exists to keep two words apart that are used interchangeably
   everywhere else: an unrealised gain moves with tomorrow's price, a realised one
   never moves again. The other four views answer questions about the first kind.

   THE PAGE IS THE SERVER'S. The rows handed in ARE the page — one per sale, one
   more with every sale — so nothing here slices, sorts or searches them: doing any
   of that over one page while looking like it covered the whole record is the
   failure `ui/data-table` refuses a footer for, and the same argument retires the
   footer here. The totals in the header come from the summary and cover the
   SELECTION — every sale on record, or every sale in the chosen year. `years` is
   the one field that always covers the record, because it is the control that
   chose the year.

   AND NO TAX FIGURE ANYWHERE. Proceeds less cost is a fact; what is owed on it
   is not, and the jurisdiction packs deliberately compute no liability. The same
   discipline the holding-period column already keeps: state the date, compute
   nothing from it.
--------------------------------------------------------------------------- */

/**
 * What each kind of refusal is a quantity OF, in the reader's words.
 *
 * One word per kind, because the difference is what the reader would do about it:
 * an unmatched sale means a purchase is missing from the import, uncosted units
 * mean something arrived for free and the app will not invent a basis for it, and
 * an unpriced trade means the currency has no rate on that date.
 *
 * `transferred` is the one that is NOT a gap: the units left for no
 * consideration, so there is no gain, rather than a gain nobody can compute.
 * It is listed with the others because the reader's question is the same —
 * why is this quantity not in the total — and because the alternative was
 * booking a transfer to another broker as a sale at zero, which reported the
 * whole cost basis as a realised loss.
 */
const REFUSAL_LABEL: Record<RefusalKind, string> = {
  unmatched: "unmatched",
  uncosted: "with no cost recorded",
  unpriced: "not priced in this currency",
  transferred: "transferred out, not sold",
};

export function Realised({ r, currency, hasTrades }: {
  r: RealisedSummary;
  currency: string;
  /**
   * Whether any trade history exists at all.
   *
   * A GAP IN THE DATA IS NOT A GAP IN THE FINANCES. "You have sold nothing" and
   * "this app has never been shown your trades" are the same empty table and
   * completely different facts, and only one of them has anything the reader can
   * do about it — the distinction the Crypto view already makes for a custody
   * account.
   */
  hasTrades: boolean;
}) {
  const router = useRouter();
  const df = useDateFormat();
  const params = useSearchParams();
  const pathname = usePathname();

  /* PAGING IS A QUERY, SO IT GOES THROUGH THE SERVER — the deliberate exception
     to how this route moves between views. `Portfolio` switches view with
     `history.pushState` because a view is a READING of data the client already
     holds; a page of disposals is data the client does not have, so it must be
     asked for. The URL carries it either way, which is what makes a page a link
     that survives a reload. */
  const setParam = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v); else next.delete(k);
    }
    router.push(`${pathname}?${next.toString()}`);
  };

  /* NOTHING SOLD AT ALL IS A DIFFERENT SCREEN FROM NOTHING SOLD IN 2019, and the
     difference is whether there is a control to get back. `years` is empty only
     in the first case, since it describes the whole record and ignores the
     filter — so it, not `total`, is what decides which screen this is. */
  if (!r.years.length) {
    return (
      <Empty>
        {hasTrades
          ? <>Nothing sold yet. Every position on record is still held, so there is no
              realised gain to report — this view fills in as sales arrive.</>
          : <>No trade history imported, so there are no sales to account for. A realised
              gain is a sale measured against the lots it consumed, and both come from the
              trade history rather than from a position.</>}
      </Empty>
    );
  }

  return (
    <Section
      title="Realised"
      description={
        <>
          {r.total.toLocaleString()} {r.total === 1 ? "sale" : "sales"}
          {r.year !== undefined && <> in {r.year}</>}
          {r.from && r.to && <> from <Dt iso={r.from} /> to <Dt iso={r.to} /></>} ·{" "}
          <Money n={r.proceeds} currency={currency} /> received against <Money n={r.cost} currency={currency} /> of cost.
          A sale consumes lots{" "}
          <span className="font-medium text-foreground">{DISPOSAL_ORDER}</span>.
          {/* WHAT THE COUNT ABOVE IS A COUNT OF, where it is not everything.
              `total` counts the sales that could be accounted for, and the
              history can hold trades that could not. Saying so is the difference
              between a total that is incomplete and one that is wrong, and the
              rows themselves stay correct either way because proceeds are
              prorated to what was matched. Itemising them per sale is its own
              ticket; going quiet about them is not an option.

              IT STOPPED ENUMERATING THE CAUSES, TWICE OVER. The first draft named
              one of them ("the lots on record could not account for them") and was
              false of the others; the second named two, and there are four kinds of
              refusal — a sale larger than its lots, units that arrived with no
              cost, a cost that is not a number, and a trade in a currency with no
              rate. A sentence listing some of them is a sentence that goes stale
              the next time one is added, so it points at the list instead, where
              each one carries its own kind and its own reason. */}
          {r.refused.total > 0 && <>
            {" "}
            <span className={TONE_TEXT.warn}>
              {r.refused.total} {r.refused.total === 1 ? "trade is" : "trades are"} outside
              these figures. Each one is named below, with what the ledger could not do
              with it.
            </span>
          </>}
        </>
      }
      /* THE FIGURE THE VIEW EXISTS FOR, and it is deliberately in the section
         header rather than a page-level `Stat`. Everything above the view body is
         shared by all five views and a test pins it in place; a tile that
         appeared only here would move the switcher on one view and not the
         others, which is the drift the split was tested against. */
      actions={
        <div className="text-right" data-testid="realised-net">
          <div className="text-[10.5px] font-medium tracking-wide text-muted-foreground uppercase">
            Net realised
          </div>
          <div className={`text-[19px] leading-tight font-semibold tnum ${
            r.net >= 0 ? TONE_TEXT.pos : TONE_TEXT.neg}`}
          >
            <Money n={r.net} currency={currency} signed />
          </div>
        </div>
      }
    >
      {/* THE YEARS, AS A CONTROL AND AS A READING.
          `FilterBar` because this is the shape the app already has for controls
          above a paged table — it writes to the URL and nothing else, and its own
          rule is that the summary beside it is the SERVER's count rather than the
          length of the rows in hand. "All years" is a tab rather than a Clear
          button so that the record itself is one of the readings on offer, not an
          escape from a filter. */}
      <FilterBar
        tabs={[
          { key: "all", label: "All years", count: r.years.reduce((s, y) => s + y.sales, 0) },
          ...r.years.map((y) => ({ key: String(y.year), label: String(y.year), count: y.sales })),
        ]}
        active={r.year === undefined ? "all" : String(r.year)}
        /* A YEAR CHANGE GOES BACK TO PAGE ONE. `setParam` drops the page for any
           patch that does not name it — narrowing six pages to one while sitting
           on page four would land on a page that no longer exists. Clamped on the
           server anyway, and silently confusing all the same. */
        onTab={(key) => setParam({ year: key === "all" ? undefined : key })}
        summary={r.total > 0 && <>
          {r.total.toLocaleString()} {r.total === 1 ? "sale" : "sales"} · page{" "}
          {r.page + 1} of {r.pageCount}
        </>}
      />

      {/* WAS A YEAR GOOD AT DISPOSING, or only good in aggregate — the question a
          single net cannot answer. Client-side and unpaged deliberately: this set
          is bounded by the number of years a person has been investing, which is
          the opposite of the disposals it summarises. The selected year is marked
          so the reading and the control agree about where the reader is. */}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[12.5px]" data-testid="realised-years">
          <thead>
            <tr className="text-[10.5px] tracking-wide text-muted-foreground uppercase">
              <th className="border-b border-border px-2 py-2 text-left">Year</th>
              <th className="border-b border-border px-2 py-2 text-right">Sales</th>
              <th className="hidden border-b border-border px-2 py-2 text-right sm:table-cell">Proceeds</th>
              <th className="hidden border-b border-border px-2 py-2 text-right sm:table-cell">Cost basis</th>
              <th className="border-b border-border px-2 py-2 text-right">Net realised</th>
            </tr>
          </thead>
          <tbody>
            {r.years.map((y) => (
              <tr
                key={y.year}
                className={cn("border-b border-border", y.year === r.year && "bg-surface-2")}
              >
                <td className="px-2 py-2 font-medium tnum">
                  {y.year}
                  {/* A SPACE THAT HAS TO BE WRITTEN. JSX strips the newline
                      between two expressions, so the year and the badge below ran
                      together into "202530 unmatched" — spaced by CSS for anyone
                      looking at it and read as one seven-digit number by anything
                      reading the text. The same collapse makes a filter tab's
                      accessible name "202650", which is how an assertion in the
                      suite first failed to find a control that was on screen. */}
                  {" "}
                  {/* BESIDE THE FIGURE IT AFFECTS, not only in the total above. A
                      year that lost money and could not account for two of its
                      sales is a figure resting on a gap, and this row is where the
                      reader meets that figure. Stated rather than withheld: the
                      matched sales are each correct, so the honest move is to say
                      what is missing rather than to refuse the year. */}
                  {y.refused > 0 && (
                    <span className={cn("ml-2 text-[11px] font-medium", TONE_TEXT.warn)}>
                      {y.refused} unmatched
                    </span>
                  )}
                </td>
                <td className="px-2 py-2 text-right tnum text-muted-foreground">{y.sales}</td>
                <td className="hidden px-2 py-2 text-right tnum sm:table-cell">
                  <Money n={y.proceeds} currency={currency} />
                </td>
                <td className="hidden px-2 py-2 text-right tnum text-muted-foreground sm:table-cell">
                  <Money n={y.cost} currency={currency} />
                </td>
                <td className={cn("px-2 py-2 text-right font-medium tnum",
                  y.net >= 0 ? TONE_TEXT.pos : TONE_TEXT.neg)}
                >
                  <Money n={y.net} currency={currency} signed />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* A YEAR WITH NOTHING IN IT IS AN ANSWER, and the control stays on screen
          beside it. An empty state that replaced the whole view would take the
          year tabs with it, leaving a reader who picked 2019 with no way back —
          the third instance in this app of a control that disappears exactly when
          it is needed. */}
      {r.total === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-6 py-10 text-center text-[13px] text-muted-foreground">
          {/* "NOTHING WAS SOLD IN 2019" IS FALSE WHEN A 2019 SALE WAS REFUSED, and
              the two sentences used to appear together: this one, and a list of
              that year's sales underneath it. A gap in the data is not a gap in
              the finances — the sale happened, the lots could not explain it —
              and this is the smallest possible version of that distinction. */}
          {r.refused.total > 0
            ? <>No sale in {r.year} could be matched to the lots behind it.
                {" "}{r.refused.total === 1 ? "The one below" : `The ${r.refused.total} below`}
                {" "}could not be accounted for.</>
            : <>Nothing was sold in {r.year}. The years above are the ones with a sale
                in them.</>}
        </p>
      ) : (
      /* NAMED, BECAUSE THERE ARE TWO TABLES HERE NOW. The per-year breakdown
         arrived beside the sales and every assertion that said "the table in this
         card" became ambiguous — so each one says which, the same reason
         `data-slot` exists on the primitives. */
      <div data-testid="realised-sales">
      <DataTable
        rows={r.rows}
        rowKey={(d, i) => `${d.securityId}-${d.date}-${i}`}
        /* SERVER MODE, WHICH TURNS OFF THE SEARCH BOX AND THE SORTABLE HEADERS.
           Both would operate on this page alone while looking like they covered
           a few hundred sales. The controls stay; only who answers them changes. */
        server={{
          page: r.page, pageCount: r.pageCount, total: r.total, pageSize: r.pageSize,
          onPage: (p) => setParam({ page: p ? String(p) : undefined }),
          onPageSize: (n) => setParam({ size: String(n), page: undefined }),
        }}
        /* THE ORDER, MADE CHECKABLE RATHER THAN ASSERTED. `DISPOSAL_ORDER` is
           named above the table, and a name is a claim; this is where a reader can
           verify it. Each row opens onto the lots it consumed, oldest first, each
           with its own date, quantity and unit cost — so the cost basis on the row
           is a sum the reader can add up rather than a figure to trust. `lots.ts`
           built `consumed` for exactly this and nothing had ever read it. */
        expand={{
          /* THE READER'S FORMAT REACHES THE LABEL TOO, and it did not: this printed
             `d.date` raw, so a reader who chose 11.05.2026 was read "2026-05-11" by
             their screen reader on every one of twenty-five rows. The date sweep in
             `smoke.spec.ts` walks tooltips and aria-labels for exactly this and had
             been failing on it — under `RUN_MUTATING=1`, which CI does not set, so
             nothing red was ever visible. `formatDate` rather than `<Dt>` because a
             label is a string and cannot hold an element. */
          label: (d) => `Show the lots consumed by the ${d.name} sale on ${formatDate(d.date, df)}`,
          render: (d) => (
            <div className="flex flex-col gap-1.5">
              <p className="text-[11.5px] text-muted-foreground">
                {d.consumed.length === 1 ? "One lot" : `${d.consumed.length} lots`} consumed,{" "}
                {DISPOSAL_ORDER}, for <Money n={d.cost} currency={currency} decimals /> of cost.
              </p>
              {d.consumed.map((c, i) => (
                <div
                  key={`${c.date}-${i}`}
                  className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[11.5px]"
                >
                  <span className="font-medium text-foreground">
                    bought <Dt iso={c.date} />
                  </span>
                  <span className="tnum">{coinUnits(c.quantity)}</span>
                  <span className="text-muted-foreground tnum">
                    at <Money n={c.unitCost} currency={currency} decimals />
                  </span>
                  {/* What this lot contributed to the cost above — the term of the
                      sum, so the row's cost basis can be checked term by term. */}
                  <span className="ml-auto text-muted-foreground tnum">
                    <Money n={c.quantity * c.unitCost} currency={currency} decimals />
                  </span>
                </div>
              ))}
            </div>
          ),
        }}
        columns={[
          {
            key: "date", header: "Sold",
            render: (d) => (
              <span className="tnum whitespace-nowrap text-muted-foreground"><Dt iso={d.date} /></span>
            ),
          },
          {
            key: "name", header: "Instrument",
            render: (d) => <span className="font-medium">{d.name}</span>,
          },
          {
            /* "QUANTITY", NEVER "SHARES", and formatted by magnitude. This table
               mixes funds with coins, and the positions table's four decimals
               under a "Shares" heading is what turned a real holding of
               0.00456422 BTC into 0.0046 — a sale rendered as almost nothing on
               the screen whose job is to say what left. */
            key: "quantity", header: "Quantity", align: "right", secondary: true,
            render: (d) => <span className="tnum">{coinUnits(d.quantity)}</span>,
          },
          /* TO THE CENT ON EVERY ROW, AND THE SCREENSHOT IS WHY.
             A row is ONE sale, and a real history is full of small ones — a
             broker liquidating fractional shares sells 0.008 of a share for
             about a euro. At the app's default whole euros the entire newest
             page read `+€0`, `−€0`, `+€1`: a view whose only question is what a
             sale made, answering "nothing" for most of them. This is the same
             defect `coinUnits` exists for one column to the left, arriving in
             the money columns — a true figure rounded to a false one.
             The net above stays whole: it is a five-figure headline, and cents
             on a headline is noise rather than precision. */
          {
            key: "proceeds", header: "Proceeds", align: "right",
            render: (d) => (
              <span className="tnum"><Money n={d.proceeds} currency={currency} decimals /></span>
            ),
          },
          {
            /* THE COST OF WHAT LEFT, not of the position. This is the figure a
               single average cost cannot produce, and the reason lots exist. */
            key: "cost", header: "Cost basis", align: "right",
            render: (d) => (
              <span className="tnum text-muted-foreground">
                <Money n={d.cost} currency={currency} decimals />
              </span>
            ),
          },
          {
            key: "gain", header: "Realised", align: "right",
            render: (d) => (
              <span className={`font-medium tnum ${d.gain >= 0 ? TONE_TEXT.pos : TONE_TEXT.neg}`}>
                <Money n={d.gain} currency={currency} signed decimals />
              </span>
            ),
          },
        ]}
      />
      </div>
      )}

      {/* THE SALES THE LOTS COULD NOT EXPLAIN, one line each.
          A COUNT SAYS SOMETHING IS MISSING; A ROW SAYS WHAT. The instrument, the
          date, how much went unmatched and the reason `buildLots` recorded — which
          is the difference between a reader who knows to go and fix an import and
          one who knows only that a figure is suspect. The ordinary cause is a
          partial export: sells imported without the buys that preceded them.

          NOT A `Callout`, WHICH COLLAPSES. Its body is hidden by default and this
          is the itemisation the count above promises — a promise behind a chevron
          is the asymmetry the coverage work exists to fix. */}
      {r.refused.total > 0 && (
        <div className="mt-4 flex flex-col gap-1.5" data-testid="realised-refusals">
          <p className={cn("text-[12.5px] font-medium", TONE_TEXT.warn)}>
            {r.refused.total} {r.refused.total === 1 ? "trade" : "trades"} the lots could not
            account for
            {/* A WINDOW THAT SAYS IT IS ONE. The count is every refusal in the
                selection and the list is capped, so on a badly-imported history
                this line states how many are not printed rather than letting a
                truncated list read as the whole of it. */}
            {r.refused.total > r.refused.shown.length && <>
              {" "}— the {r.refused.shown.length} most recent are listed
            </>}
          </p>
          {r.refused.shown.map((f, i) => (
            <div
              key={`${f.securityId}-${f.date}-${i}`}
              className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[11.5px]"
            >
              <span className="font-medium text-foreground"><Dt iso={f.date} /></span>
              <span className="font-medium">{f.name}</span>
              {/* THE QUANTITY IS THE FIGURE THAT MAKES IT ACTIONABLE — it says how
                  much has no purchase behind it, which is what somebody fixing an
                  import has to account for. NAMED BY KIND, because this line said
                  "unmatched" for all four kinds of refusal and three of them are
                  not matching anything: units that arrived with no cost, and a
                  trade in a currency with no rate. A wrong label sends a reader
                  hunting a missing purchase that was never missing. */}
              <span className="tnum">
                {coinUnits(f.quantity)} {REFUSAL_LABEL[f.kind]}
              </span>
              <span className="text-muted-foreground">{f.reason}</span>
            </div>
          ))}
        </div>
      )}

      {/* WHAT THIS FIGURE IS NOT, said where the figure is. `GLOSSARY.md` carries
          the wording, and both halves of it are mistakes available to anyone who
          puts these numbers near the hero's: adding a realised total to an
          unrealised one sums two different tenses, and reading a run of realised
          gains as a return answers a question it cannot — what holding instead
          would have done is the time-weighted figure's business. */}
      <p className="mt-3 text-[12.5px] leading-relaxed text-muted-foreground">
        A realised gain never moves again, so it is not added to the unrealised gain in
        the figure above — that one moves with tomorrow&apos;s price. A run of realised
        gains is not a return either: it says what was made on what was sold and nothing
        about what holding it instead would have done.{" "}
        {/* SAID BEFORE ANYBODY ASSUMES IT. A column of years beside gains is the
            shape of a tax statement, and the resemblance is the whole risk: these
            are calendar years, the app computes no charge from them, and the packs
            deliberately hold no rule that would let it. khipu-private#30's discipline for
            holding periods, one screen later — state the date, compute nothing
            from it. */}
        These are calendar years, not tax years: the app states what each sale made and
        computes nothing owed on it.
      </p>
    </Section>
  );
}
