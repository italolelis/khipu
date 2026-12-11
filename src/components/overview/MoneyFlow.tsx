"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import { PiggyBank, ShoppingBag, TrendingUp, Wallet } from "lucide-react";
import { Stat } from "@/components/ui/stat";
import { Money } from "@/components/ui/money";
import { TONE_TEXT } from "@/components/ui/tone";
import { INCOME_COLOR } from "@/components/charts/MonthlyFlow";
import { bucketColor } from "@/lib/buckets";
import { pct } from "@/lib/format";
import { netSalesNote } from "@/lib/net-sales";
import { ownTransfersNote } from "@/lib/own-transfers";
import type { YearTotals } from "@/lib/baseline";
import { spanOfMonths, windowIncomeLink, windowInvestedLink } from "@/lib/income-links";
import { asPrinted, bankDataNote, moneyFlow, type MoneyFlow } from "@/lib/pillars";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   The four tiles under the score: where a month's income goes, as an equation.

     Money in  −  Spent  −  Invested  =  Left over

   BORROWED FROM MYCFO'S DASHBOARD, AND NARROWED. Its top row is five tiles of
   unrelated headline figures and, further down, a "cash flow snapshot" that
   subtracts its way to "cash left to allocate". The snapshot is the part that is
   easiest to digest — a reader checks it by subtracting — so it is promoted to
   the top row, and the unrelated tiles are not copied: five cannot lay out as one
   row (docs/concepts/design.md § The order), net worth is already in the hero, its "vs last
   year" delta has no honest history behind it here, and "taxes set aside" is a
   reserve this app has no defensible figure for.

   OVER THE WINDOW THE READER PICKS, beside the score in its card (`Page`'s
   `statsBeside`), where a row under the score had left half the card empty. The
   timeframe is in the greeting above; the score itself does not follow it. The
   default window is the score's own year, judged against the same lines
   (`moneyFlow` in `lib/pillars.ts`), so on arrival the tiles and the Monthly flow
   points agree. They replace the "Where each month's income goes" section, which
   printed these figures as meters.

   EACH TILE IS A WAY IN, not only a figure: money in opens Cashflow, spent opens
   Budget, invested opens Portfolio, and left over opens Goals, where an amount
   nobody has assigned is given a job. The − and = between them are drawn only
   when the four sit in one row; two by two beside the score they would hang off
   the grid, so there the labels carry the reading alone.
--------------------------------------------------------------------------- */

/**
 * Where each tile leads. MONEY IN AND INVESTED LEAD TO THE ALL TAB, filtered to
 * the window the tile is over (`windowIncomeLink`, `windowInvestedLink`): each is
 * one direction, or one Bucket and a direction, which is a filter the tab has.
 * SPENT AND LEFT OVER CANNOT: spent is the Fixed and Variable buckets together
 * and the tab filters one Bucket at a time; left over is a difference of sets of
 * rows. They keep the page that explains them, and a window with no closed month
 * has no span, so those too fall back to the page.
 */
const HREF = { in: "/cashflow", spent: "/budget", invested: "/portfolio", left: "/goals" } as const;

/* THE TILES WEAR THE COLOURS OF THE CHART BELOW THEM, so a tile and its series
   are one thing to the eye: income is that chart's line (`INCOME_COLOR`), not the
   income bucket's green, which beside Investment's green read as two of a kind.
   Spent is fixed and day-to-day together and takes the day-to-day colour, the
   part of it a reader can move; left over is no series at all, so it takes the
   brand colour, which nothing on this page charts. */

/* WHAT EACH NOTE SAYS, and what it used to. Every tile after the first reads as a
   share of income, so the three add up to the whole of it — exactly, because
   `asPrinted` lets left over take the rounding — and the note is the same
   sentence wherever the eye lands. A line missed is said as MONEY A MONTH,
   because that is what a reader can act on: "day-to-day €120 a month over 30%"
   is a sum to cut, where the first version's "33% day-to-day, over 30%" was a
   figure to interpret. A line kept is not mentioned at all; the owner asked for
   less, and "within" on every tile would be words that say nothing. "Closed
   months" went too: the greeting above already names the window, and the phrase
   is this app's vocabulary, not the reader's. */

/**
 * A line missed, in money a month, SAID in words because colour alone is not an
 * accessible signal (docs/concepts/design.md § Typography and colour).
 */
function Gap({ what, amount, side, line, c }: {
  what?: string; amount: number; side: "over" | "short of"; line: number; c: string;
}) {
  /* Past the line by less than a unit of currency, "€0 a month over" would read
     as a contradiction, so the sum gives way to "just" rather than rounding into one. */
  const by = Math.round(amount) >= 1 ? <><Money n={amount} currency={c} /> a month</> : "just";
  return <span className={cn("tnum", TONE_TEXT.warn)}>{what && `${what} `}{by} {side} {pct(line, 0)}</span>;
}

/* THE OPERATORS BY NAME, their glyphs here. Written as a literal minus in each
   tile's props, it sat two lines above a `Stat` — where `figure-audit.test.ts`
   looks for a dash standing in for a figure — and read as one. */
const OP = { minus: "−", equals: "=" } as const;

/** One tile as a link, with the operator that joins it to the tile before. */
function Term({ href, op, pending, children }: { href: string; op?: keyof typeof OP; pending?: boolean; children: ReactNode }) {
  return (
    <Link href={href} data-slot="flow-term" aria-busy={pending || undefined}
      /* A ONE-CELL GRID, so the tile inside fills the link and every tile in a row is
         as tall as the tallest. As a block, a tile with a one-line note sat shorter
         than its neighbour — the owner spotted it before any test did. */
      className={cn("relative grid rounded-xl outline-offset-2 transition-[box-shadow,opacity] hover:ring-1 hover:ring-border",
        pending && "opacity-50")}>
      {op && (
        <span aria-hidden
          className="absolute top-1/2 -left-[15px] z-10 hidden size-[18px] -translate-y-1/2 items-center justify-center rounded-full border border-border bg-card text-[12px] leading-none text-muted-foreground lg:flex">
          {OP[op]}
        </span>
      )}
      {children}
    </Link>
  );
}

/**
 * The tiles for one window, as a FRAGMENT FOR `StatRow` — a function, not a component.
 *
 * `StatRow` chooses its columns by counting the tiles it is handed, and it looks
 * through a fragment but not into a component: `<MoneyFlowTiles/>` is one child,
 * so the first draft drew four full-width slabs stacked down the page. Called as
 * a function, the row receives the fragment itself and counts four. It holds no
 * hooks, which is what makes calling it this way safe.
 */
export function moneyFlowTiles(
  span: { year: YearTotals } | { withheld: string }, investTarget: number, c: string,
  /** `pending`: a newer window is on its way, so these are dimmed. `operators`: draw − and = between
   *  tiles in one row; two by two beside the score they would hang off the grid, so they are left out. */
  { pending = false, operators = false }: { pending?: boolean; operators?: boolean } = {},
): ReactNode {
  /* A WINDOW WITH NO CLOSED MONTH says its own reason — "Sep 2026 is not closed
     yet" — which is more use than the flow's generic one. */
  const f: MoneyFlow = "withheld" in span ? { kind: "withheld", reason: span.withheld } : moneyFlow(span.year, investTarget);
  if (f.kind === "withheld") return <Stat label="Money in" icon={Wallet} accent={INCOME_COLOR} withheld={f.reason} />;
  const shown = asPrinted(f);
  const window = spanOfMonths("year" in span ? span.year.ids : []);
  const hrefIn = window ? windowIncomeLink(window) : HREF.in;
  const hrefInvested = window ? windowInvestedLink(window) : HREF.invested;

  return (
    <>
      <Term href={hrefIn} pending={pending}>
        <Stat label="Money in" icon={Wallet} accent={INCOME_COLOR}
          value={<Money n={shown.income} currency={c} />}
          /* A MONTH, AND THE WINDOW'S TOTAL BESIDE IT: the average is what the
             shares below are judged on, and the total is MyCFO's "total money in"
             — the one a reader picking "this year" is usually after. One month
             is its own total, so it says only that. */
          note={<>
            {f.months === 1 ? "in one month" : <>a month · <Money n={f.income * f.months} currency={c} /> in total</>}
            {/* THE DIVISOR IS NAMED: months no bank reaches are a gap in the data, left out of every average here. */}
            {f.uncovered ? <> · {bankDataNote(f.uncovered)}</> : null}
          </>} />
      </Term>
      <Term href={HREF.spent} op={operators ? "minus" : undefined} pending={pending}>
        <Stat label="Spent" icon={ShoppingBag} accent={bucketColor("variable")}
          value={<Money n={shown.spent} currency={c} />}
          /* THE SHARE IS NOT COLOURED: spending is judged in two parts against two
             lines, and 49% of income is neither over nor under anything. */
          note={<>
            <span className="tnum">{pct(shown.spentShare, 0)}</span> of income
            {!f.fixed.within && <> · <Gap what="fixed" amount={f.fixed.over} side="over" line={f.fixed.limit} c={c} /></>}
            {!f.dayToDay.within && <> · <Gap what="day-to-day" amount={f.dayToDay.over} side="over" line={f.dayToDay.limit} c={c} /></>}
          </>} />
      </Term>
      <Term href={hrefInvested} op={operators ? "minus" : undefined} pending={pending}>
        <Stat label="Invested" icon={TrendingUp} accent={bucketColor("invest")}
          value={<Money n={shown.invested} currency={c} />}
          note={<>
            {f.invested.withheld
              /* ABOVE 100% THERE IS NO SHARE TO PRINT (ADR-0028); the reason stands where it was. */
              ? f.invested.withheld
              : <>
                <span className={cn("tnum", TONE_TEXT[f.invested.met ? "pos" : "warn"])}>{pct(shown.investedShare, 0)}</span> of income ·{" "}
                {f.invested.met ? `target ${pct(f.invested.target, 0)} met`
                  : <Gap amount={f.invested.short} side="short of" line={f.invested.target} c={c} />}
              </>}
            {f.netSales ? <> · {netSalesNote(f.netSales, c)}</> : null}
            {f.ownTransfers ? <> · {ownTransfersNote(f.ownTransfers)}</> : null}
            {f.ownGapMonths
              ? <> {f.ownGapMonths === 1 ? "One month is" : `${f.ownGapMonths} months are`} left out of these figures for it.</>
              : null}
          </>} />
      </Term>
      <Term href={HREF.left} op={operators ? "equals" : undefined} pending={pending}>
        <Stat label="Left over" icon={PiggyBank} accent="var(--brand)"
          value={<Money n={shown.left} currency={c} />} tone={shown.left < 0 ? "neg" : "default"}
          note={shown.left < 0 ? "more went out than came in"
            : `${pct(shown.leftShare, 0)} of income, not spent or invested`} />
      </Term>
    </>
  );
}
