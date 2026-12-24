"use client";
import { useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { NoData } from "@/views/NoData";
import { Stat } from "@/components/ui/stat";
import { Callout, Empty } from "@/components/ui/section";
import { TONE_TEXT } from "@/components/ui/tone";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { PORTFOLIO_NAV } from "@/lib/navigation";
import type { PortfolioReading } from "@/services/portfolio";
import { formatDate, pct } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { Dt } from "@/components/ui/date-text";
import { useDateFormat } from "@/components/ui/date-format";
import { tradingDaysBehind } from "@/lib/prices/freshness";
import {
  analysePortfolio, CONCENTRATION_WARN, CRYPTO_LABEL, inferAssetClass,
} from "@/lib/portfolio";
import { Allocation, Findings } from "@/components/portfolio/Allocation";
import { Positions } from "@/components/portfolio/Positions";
import { Today } from "@/components/portfolio/Today";
import { MonthlyReturns } from "@/components/portfolio/MonthlyReturns";
import { Dividends } from "@/components/portfolio/Dividends";
import { Performance } from "@/components/portfolio/Performance";
import { Crypto } from "@/components/portfolio/Crypto";
import { Realised } from "@/components/portfolio/Realised";
import type { Performance as Perf } from "@/lib/performance";
import type { DividendSummary } from "@/lib/dividends";
import type { FinanceData } from "@/lib/schema";
import { portfolioHoldings } from "@/lib/selectors";
import type { LotHolding, RealisedSummary } from "@/lib/lots";
import type { CryptoHoldingPeriod } from "@/lib/tax/types";

/* ---------------------------------------------------------------------------
   SEVEN QUESTIONS, NOT ONE SCROLL.

   This route used to answer "what do I own", "how has it done" and "what does
   it pay me" on a single page: six sections, two charts, eleven stat tiles and
   an AI assist, in one column. Adding anything meant a longer scroll past
   sections that described less and less — including "By geography", which
   describes none of this portfolio at all.

   So it becomes a list of readings: one hero, one notices slot, one assist, and
   exactly one body below them. THREE, THEN FIVE, NOW SEVEN — and the last step is
   the one worth reading, because it was measured rather than felt. Splitting the
   route into five left two of the five at 2.8 screens each, still several questions
   on one scroll: a split fixes the level it is applied at and says nothing about
   the level below. `PORTFOLIO_VIEWS` in `lib/navigation.ts` records what came apart
   and what deliberately did not.

   THE COUNT IS NOT LOAD-BEARING IN THIS FILE — adding a reading is a list entry
   there and a body here. It IS pinned in one place, `smoke.spec.ts`, which reads
   the list and demands a marker per reading, so a reading cannot be added without
   something asserting it renders.

   Nothing is computed differently — the route calls `analysePerformance` once in
   `app/(dashboard)/portfolio/page.tsx` and this view hands the same object down
   whichever body is showing.

   WHY THE HERO AND THE CAVEAT STAY AT PAGE LEVEL — for every reading but Crypto and Today. The priced-coverage warning
   is load-bearing: it says the figures are cost basis, not market value. Under
   a per-view arrangement it would either be repeated on every view or vanish
   from most, and the second is how a reader ends up trusting a number the app
   has already disclaimed. Same argument for the assist, and docs/concepts/design.md's rule that
   there is one AI affordance per page, in one place.

   EACH READING IS A ROUTE NOW (ADR-0030, khipu-private#410), and this file is still the one
   view that draws all eight, given the reading by the tab's page. The earlier
   argument for keeping the view in the query string, that the readings were one
   dataset and a route per reading would re-walk two thousand days to change a
   `div`, no longer holds: `getPortfolioPage` reads only what its reading draws, so
   Allocation and Positions pay for holdings and nothing else, and the 331ms
   performance walk is paid by Returns and By month alone.

   THE PROPS THAT ARE OPTIONAL ARE THE ONES A READING MAY NOT HAVE READ. A prop
   that is absent was not computed; `performance: null` means computed, and there
   are no trades. The two are different facts and the empty states below depend
   on the difference.

   THE SWITCH-VS-TAB AUDIT, recorded in docs/agents/navigation.md: the eight stay
   tabs (each is a question a reader arrives with, and each has its own empty
   state); the Returns chart's range, Dividends' by-payer/by-month switch and the
   Positions column toggle are switches inside their cards.
--------------------------------------------------------------------------- */

/**
 * What a reading built on the return index says when there is no index.
 *
 * TWO READINGS NEED IT NOW — the curve and the matrix are the same reconstruction —
 * and the sentence is load-bearing rather than decorative: it says the app declined
 * to compute something rather than that it found nothing, which are different facts
 * about a reader's portfolio.
 */
function NoTrades() {
  return (
    <Empty>
      No return history yet. Returns are reconstructed from trade history — valuing
      today&apos;s shares against past prices would be a backtest of the current
      portfolio, not a record of what happened — and no trades have been imported.
    </Empty>
  );
}

/** The part of the walk By month draws, and so all of it that route sends. */
type MonthlyPerf = Pick<Perf, "byMonth" | "tradesWithheld">;

export function Portfolio({
  reading: view, data, dividends, performance, lots, realised, hasTrades, holdingPeriod, lotsAsOf,
}: ({
  /** Which tab this is, from the route. */
  reading: "months";
  performance?: MonthlyPerf | null;
} | {
  reading: Exclude<PortfolioReading, "months">;
  /** Returns only; `null` is "no trades", absent is "not read". */
  performance?: Perf | null;
}) & {
  data: FinanceData;
  /** Income only. */
  dividends?: DividendSummary;
  /** Crypto only. `securityId` → its open lots, each with how long it has been held. */
  lots?: Record<string, LotHolding[]>;
  /**
   * One page of disposals, and the totals over every one of them.
   *
   * SLICED ON THE SERVER, so this is not the record — `realised.total` is. The
   * page is chosen by the query string and a page change is a navigation, unlike
   * the view itself.
   */
  realised?: RealisedSummary;
  /** Realised's empty-state test: whether any trade is on record. */
  hasTrades?: boolean;
  /** The reader's jurisdiction rule, absent for most of them. */
  holdingPeriod?: CryptoHoldingPeriod;
  /** The date the lots were aged against, read once on the server. */
  lotsAsOf?: string;
}) {
  const currency = data.meta.currency ?? "EUR";
  /* THE BROKER SLICE NEEDS A NAME, and the account list is the only place one
     exists. `analysePortfolio` stays pure over holdings and takes the map, so
     the two callers that never print a broker (the signals engine, the AI task)
     go on not loading it. Both the account's own name and the institution's are
     offered because neither is sufficient alone: four of these accounts are
     called Main, USD, Emergency Funds and Food and Drinks, and the brokerage
     ones are already named after their broker. */
  const accountNames = useMemo(
    () => new Map(data.accounts.map((x) => [x.id, x.name])),
    [data.accounts],
  );
  const a = useMemo(
    () => analysePortfolio(portfolioHoldings(data), accountNames),
    [data, accountNames],
  );
  const df = useDateFormat();
  /* A HOOK, SO ABOVE EVERY EARLY RETURN. */
  const askedYear = useSearchParams().get("year");
  const year = askedYear && /^\d{4}$/.test(askedYear) ? askedYear : null;
  const current = PORTFOLIO_NAV.items.find((v) => v.key === view)!;

  if (!data.holdings.length) {
    return (
      <NoData label="Portfolio" unit="holdings">
        <p>
          <a href="/sources/import" className="underline">Bring an export in</a>, or connect a
          broker under <a href="/sources/connections" className="underline">Connections</a>. Holdings are
          replaced per source on each import rather than appended, so re-importing an
          overlapping export is safe.
        </p>
        <p>
          Returns need the trade history rather than today&apos;s positions, so import as
          far back as the broker will export — valuing the shares held now against past
          prices would be a backtest of the current portfolio, not a record of what
          happened.
        </p>
      </NoData>
    );
  }

  const unpriced = a.positions.length - a.pricedCount;

  /* HOW OLD THE FIGURE IS, said out loud.
     `marketValueAsOf` has been written on every provider-valued holding since
     the day the price sync was built and has never once appeared on screen — so
     a portfolio priced last month and one priced last night looked identical,
     and a hero is the last place in the app that should be quietly out of date.
     The OLDEST of the dates, not the newest: the figure above is a sum, and a
     sum is only as current as its stalest term. */
  /* PROVIDER STAMPS ONLY. `valueHoldings` skips a holding whose value the user
     entered by hand, and one whose share count has gone to zero — so their
     `marketValueAsOf` freezes on the day it was set and no refresh will ever
     move it. Counting those, a single hand-valued position turns this line
     amber two trading days later and nothing can clear it, which is a warning
     about the feed that is not about the feed. */
  const stamps = data.holdings
    .filter((h) => h.marketValueSource !== "manual")
    .map((h) => h.marketValueAsOf)
    .filter((d): d is string => !!d)
    .sort();
  const asOf = stamps[0];
  const newest = stamps.at(-1);

  /* AMBER AT TWO TRADING DAYS, NOT ONE, and the difference is the whole value
     of the signal. These positions sit on several exchanges with several
     holiday calendars, so the oldest close in the portfolio is routinely a day
     behind the newest — and a warning that is on almost every day is one the
     reader stops seeing, which is worse than no warning. Two days behind cannot
     happen from a ragged calendar edge; it means a fetch has not run. */
  const behind = tradingDaysBehind(asOf, new Date().toISOString()) >= 2;

  /* CRYPTO LEADS WITH ITS OWN FIGURE — the one reading that does, and
     `Crypto.tsx` § THE READING'S OWN PAGE says why the argument below does not
     carry to it. Only when there are coins: the two empty answers are still
     statements about THIS portfolio and stay under its hero. */
  const crypto = (
    <Crypto
      summary={a} currency={currency}
      hasCustodyAccount={data.accounts.some((x) => x.kind === "custody")}
      lots={lots ?? {}} holdingPeriod={holdingPeriod} asOf={lotsAsOf ?? ""}
    />
  );
  if (view === "crypto" && a.positions.some((p) => inferAssetClass(p) === CRYPTO_LABEL)) return crypto;
  /* AND TODAY, FOR THE SAME REASON: its figure is the live one, and the
     portfolio's last-close total beside it was two values for one holding.
     It renders its own page, and mounts only when open — it polls. */
  if (view === "today") return <Today currency={currency} />;

  /* TWO READINGS LEAD WITH THEIR OWN FIGURE, because the portfolio total answers
     a different question from theirs (khipu-private#410): what dividends paid over the year,
     and what the sales made. Each is a figure the body below draws in full, so the
     hero is the answer and the body is the working. Both are sums the app was
     handed whole by the Service, never arithmetic done here. */
  const own = view === "income" && dividends
    ? (
      <Hero
        label="Dividends, trailing 12 months"
        value={<Money n={dividends.trailing12} currency={currency} />}
        note={<>
          <Money n={dividends.totalReceived} currency={currency} /> received since the first
          payment on record
        </>}
      />
    )
    : view === "realised" && realised
      ? (
        <Hero
          /* THE FIGURES ARE THE SELECTION'S — the record or one calendar year of it —
             so the label says which, read from the same `?year=` the Service
             parsed. A year's net under an unqualified label is the defect
             `lots.ts` § the totals' scope exists to prevent. */
          label={year ? `Realised, net, ${year}` : "Realised, net"}
          value={<Money n={realised.net} currency={currency} signed />}
          note={realised.refused.total > 0
            ? `${realised.refused.total} ${realised.refused.total === 1 ? "trade" : "trades"} the lots could not match ${realised.refused.total === 1 ? "is" : "are"} not in this net`
            : `${realised.total} ${realised.total === 1 ? "sale" : "sales"}, against the lots each one consumed`}
        />
      )
      : null;

  return (
    <Page
      /* One figure, its gain beside it, and the two the gain cannot answer.
         The concentration pair moved into the positions table's own header,
         where the reader is already looking at the positions they describe. */
      hero={own ??
        <Hero
          label={a.pricedCoverage >= 99.5 ? "Portfolio" : "Portfolio (partly priced)"}
          value={<Money n={a.total} currency={currency} />}
          /* THE GAIN'S ABSENCE IS STATED WHERE THE GAIN GOES. It used to vanish,
             with the reasoning in a `Callout` above — which is collapsible, so a
             reader who folded it saw a headline with no movement beside it and
             nothing anywhere saying why. `analysePortfolio` withholds the figure
             for one of two reasons and the sentence names both: a partly-priced
             total against a full cost base is WRONG rather than approximate, and a
             cost base of nothing makes the whole value read as gain. The callout
             keeps the long version. */
          {...(a.gain === undefined
            ? {
              deltaWithheld: a.costTotal > 0
                ? `gain needs every position priced · ${pct(a.pricedCoverage, 0)} are`
                : "gain needs a recorded cost to measure against",
            }
            : {
              delta: {
                amount: a.gain, pct: a.gainPct, currency,
                /* COST IS NET CASH INVESTED, not an average cost: after a partial sell
                   the proceeds came off the cost, so a gain already realised on the part
                   sold is inside what is shown as unrealised (DG-9). Said, not fixed. */
                of: "unrealised, against cost — cost = net cash invested; includes gains already realised on partial sells",
              },
            })}
          note={
            <>
              {/* COST BASIS, not "paid in": that phrase is the cash-flow figure on Returns, and this sum
                  is what the holdings cost, which can differ from what was paid in. */}
              {a.positions.length > 0 && a.gainExcludes.length === a.positions.length
                ? "cost basis not derivable"
                : <><Money n={a.costTotal} currency={currency} /> cost basis</>} · {a.positions.length} positions
              {a.byBroker.length > 1 && ` at ${a.byBroker.length} brokers`}, across{" "}
              {a.byAssetClass.length} asset classes
              {a.pricedCoverage < 99.5 && ` · only ${pct(a.pricedCoverage, 0)} priced`}
              {asOf && <>
                {" · "}
                <span
                  className={behind ? TONE_TEXT.warn : undefined}
                  /* THE TOOLTIP OBEYS THE READER'S FORMAT TOO. It is prose the
                     app wrote, and a tooltip is not a place the rule stops —
                     it was written raw here and the date sweep could not see
                     it, because that sweep read text nodes only. */
                  title={newest && newest !== asOf
                    ? `Positions were last priced between ${formatDate(asOf, df)} and `
                      + `${formatDate(newest, df)}. The earlier date is shown because a total `
                      + "is only as current as its oldest part."
                    : undefined}
                >
                  priced to <Dt iso={asOf} />
                </span>
              </>}
            </>
          }
        />
      }
      /* THIS USED TO SIT ABOVE THE FIGURE, hand-rolled rather than a `Callout`,
         and seventy words of methodology pushed the headline figure down to y=350 — where
         Net worth puts the same kind of number at y=222. The claim is what the
         reader needs on arrival; the reasoning is a paragraph they read once.
         So the claim stays and the paragraph folds. */
      notices={!own && (a.pricedCoverage < 99.5 || a.gainExcludes.length > 0) && (<>
        {a.pricedCoverage < 99.5 && (
          <Callout
            variant="warn"
            title={<>{unpriced} of {a.positions.length} positions have no market value — those
              figures are cost basis, and performance is not shown</>}
          >
            Broker exports carry no prices, so those positions are valued at what was paid for
            them, reconstructed from trade history. The allocation percentages are still
            meaningful — they are shares of the total either way — but comparing a partly-priced
            total against the full cost base produces a gain figure that is simply wrong, so it is
            withheld rather than estimated. Add values inline on <strong>Positions</strong>.
          </Callout>
        )}
        {/* THE GAIN SAYS WHAT IT DOES NOT COVER. A position with shares and no cost
            would otherwise count its whole value as gain; it is left out of the
            gain, still in the total, and named here. */}
        {a.gainExcludes.length > 0 && (
          <Callout
            title={<>gain excludes {a.gainExcludes.join(", ")} — cost not derivable from the
              imported history</>}
          >
            These positions arrived through an ISIN change or a spin-off whose cost the
            statements do not carry, so their cost is unknown rather than nothing. Their
            market value is in the total above; measured against no cost it would all read as
            gain, so they are left out of the gain figure.
          </Callout>
        )}
      </>)}
      /* THE CONCENTRATION PAIR BELONGS TO THE TWO READINGS ABOUT WHAT IS HELD. On
         Returns or Income it is a figure about a different question under a hero
         that is not about it (khipu-private#410). */
      stats={(view === "allocation" || view === "positions") && (<>
        <Stat
          label="Largest position" value={pct(a.concentration.top1)}
          tone={a.concentration.top1 > CONCENTRATION_WARN ? "warn" : "default"}
          note={a.positions[0]?.name.slice(0, 28)}
        />
        <Stat
          label="Top 3 concentration" value={pct(a.concentration.top3)}
          tone={a.concentration.top3 > 60 ? "warn" : "default"}
          note={`Herfindahl ${a.concentration.herfindahl.toLocaleString()}`}
        />
      </>)}
    >
      {/* THE BLURB STAYS AND THE SWITCHER DOES NOT. The rail says which readings
          exist and which one is open; this says what the open one is FOR, which is
          the half a nine-character label cannot carry. The same three classes
          `Section` gives its own description, `leading-relaxed` INCLUDED —
          dropping it is the exact drift docs/concepts/design.md records, one paragraph set at
          two line heights depending on which file it was written in. */}
      {/* `data-slot`, because a test measures where this lands. It is the last
          thing above the view body now that the switcher has gone, so its y is
          the running total of the hero, the notice, the stat row and the assist —
          which is what catches a view that renders one of those itself. */}
      <p data-slot="view-blurb" className="text-[12.5px] leading-relaxed text-muted-foreground">
        {current.blurb}
      </p>

      {/* THE SHAPE, AND WHAT IS WRONG WITH THE SHAPE. Both are statements about the
          portfolio rather than about a row, which is why the findings come with the
          bar and not with the table — and why they are one line under it rather
          than two collapsed warning cards above it, which is what this route
          opened on before it was ever split. */}
      {view === "allocation" && (
        <>
          <Allocation summary={a} currency={currency} />
          <Findings summary={a} currency={currency} />
        </>
      )}

      {view === "positions" && (
        <Positions summary={a} currency={currency} accountNames={accountNames} />
      )}


      {/* NO CURVE IS AN ANSWER, and it has to be given as one. Returns are
          reconstructed from trade history; a broker that exported positions
          without trades produces no series at all. As a section on the old
          single scroll that was invisibly absent — as a view a reader has just
          clicked, silence would read as a broken tab. */}
      {view === "returns" && (performance
        ? <Performance p={performance} currency={currency} />
        : <NoTrades />)}

      {/* THE SAME REFUSAL, FOR THE SAME REASON, and it has to be said again rather
          than shared with the curve: the matrix is drawn from the same index, so a
          reader who clicked "By month" and found nothing needs the same sentence
          the reader who clicked "Returns" gets. `MonthlyReturns` renders its own
          empty state for the different case — a portfolio with trades but no
          FINISHED month. */}
      {view === "months" && (performance
        ? performance.tradesWithheld
          /* The matrix is drawn from the return index, which a trade with no
             rate breaks; `byMonth` is empty, and the reason is said instead of
             an empty-state that would read as "no finished month yet". */
          ? <Callout variant="warn">{performance.tradesWithheld}</Callout>
          : <MonthlyReturns rows={performance.byMonth} />
        : <NoTrades />)}

      {/* Untouched by the split, empty state included — `Dividends` owns that
          rather than this view second-guessing it. */}
      {view === "income" && dividends && <Dividends d={dividends} currency={currency} />}

      {/* THE CUSTODY ACCOUNT IS THE SIGNAL, and the prop is named for it rather
          than for the import because only one direction of the inference holds.
          The crypto import creates a custody account before anything else, so
          having none means it has certainly never run — which is the empty
          state worth acting on. Settings can create one by hand, though, so its
          presence proves nothing, and a message claiming the import HAD run
          would be a confident sentence about something unknown. */}
      {view === "crypto" && crypto}

      {/* `performance` IS THE TRADE-HISTORY TEST, and it is the same one the
          Returns view above makes: the curve is reconstructed from trades, so
          there is none without them. A reader with no sales and a reader with no
          imported trades both see an empty record and need different sentences,
          and this is the only signal on hand that tells them apart. */}
      {view === "realised" && realised && (
        <Realised r={realised} currency={currency} hasTrades={hasTrades ?? false} />
      )}
    </Page>
  );
}
