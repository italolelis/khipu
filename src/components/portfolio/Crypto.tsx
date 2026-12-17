"use client";
import { useMemo, useState } from "react";
import { Layers } from "lucide-react";
import { Empty, ExpandableRow, Callout } from "@/components/ui/section";
import { coinUnits, elapsedLabel, pct } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { PORTFOLIO_NAV } from "@/lib/navigation";
import { coinRows, coinTotals, listNames } from "@/lib/coin-view";
import { useLiveFeed } from "./use-live-feed";
import { Dt } from "@/components/ui/date-text";
import { DISPOSAL_ORDER, ledgerOverHolding, type LotHolding } from "@/lib/lots";
import type { CryptoHoldingPeriod } from "@/lib/tax/types";
import {
  CRYPTO_LABEL, inferAssetClass, type PortfolioSummary, type Position,
} from "@/lib/portfolio";
import { LiveCoins, StatusMark } from "./LiveCoins";

/* ---------------------------------------------------------------------------
   WHAT COINS ARE HELD — the fourth of Portfolio's views.

   INSIDE THE PORTFOLIO, NOT BESIDE IT. Every decision behind crypto here puts a
   coin in the portfolio's own total: it is a Security, it is a Holding, it is in
   net worth and the allocation bar and the concentration figures. A sibling
   route would therefore need a second hero quoting a figure that overlaps the
   first, and two headline totals for one portfolio is the ambiguity this app is
   written against. A view keeps one hero, one set of caveats and one assist.

   IT EXISTS FOR ONE READING PROBLEM AND ONE MISSING QUESTION. A fraction of a
   coin under a column headed "Shares" reads as a fraction of a share — the
   positions table rounds at four decimals, which turns a typical holding of
   0.00456422 BTC into 0.0046 and a smaller one into nothing. And there was
   nowhere to ask how the crypto alone has done.

   QUANTITIES AND COSTS ARE NOT COMPUTED HERE. The same `analysePortfolio`
   summary the hero is built from is filtered, so what is held and what it cost
   cannot disagree with the figures above. VALUES CAN, AND SAY SO: a coin is
   valued at the live price where there is one, which the hero is not, so the
   section names its basis and each synced fallback is marked. `coin-view.ts`
   argues why one table beats a live one beside a synced one.

   FILTERED THROUGH `inferAssetClass`, WHICH IS THE FUNCTION THE ALLOCATION BAR
   ASKS TOO. Not because it is convenient — because two readings of one
   portfolio that decide membership separately will eventually disagree, and
   this pair nearly shipped doing exactly that. The bar matched the NAME first,
   so a fund with "Bitcoin" in its title was in its Crypto slice; this view
   filtered on `assetClass`, so the same fund was absent from the table beneath
   it. "Crypto 5%" over one coin worth 0.2%, with no error anywhere. One
   function, one answer, and the conflict cannot be reintroduced by editing
   either side alone.
--------------------------------------------------------------------------- */

export function Crypto({
  summary, currency, hasCustodyAccount, lots, holdingPeriod, asOf,
}: {
  summary: PortfolioSummary;
  currency: string;
  /** `securityId` → its open lots, already dated against the server's clock. */
  lots: Record<string, LotHolding[]>;
  /** The reader's jurisdiction rule. Absent for most, and then nothing is said. */
  holdingPeriod?: CryptoHoldingPeriod;
  /**
   * The date the lots were aged against, read on the SERVER.
   *
   * Passed down rather than taken from the browser so the elapsed time agrees
   * with the `passed` flag beside it. A client reading its own clock would
   * disagree with the server across midnight, in a timezone, or on a machine
   * whose date is simply wrong — and the two figures sit on the same line.
   */
  asOf: string;
  /**
   * Whether a custody account exists at all.
   *
   * A GAP IN THE DATA IS NOT A GAP IN THE FINANCES, and this is the smallest
   * case of that distinction in the app: "you hold no coins" and "this app has
   * never been shown your coins" are the same empty table and completely
   * different facts, and only one of them has anything the reader can do.
   *
   * ONLY ONE DIRECTION OF THIS IS SOUND, WHICH IS WHY THE PROP IS NAMED FOR THE
   * ACCOUNT AND NOT FOR THE IMPORT. No custody account means the crypto import
   * has certainly never run, because creating one is the first thing it does.
   * The converse does NOT hold — Settings offers every account kind, custody
   * included, so one can be made by hand — and a sentence claiming the import
   * had run would then be exactly the confusion this is meant to prevent.
   */
  hasCustodyAccount: boolean;
}) {
  const coins = summary.positions.filter((p) => inferAssetClass(p) === CRYPTO_LABEL);

  if (!coins.length) {
    return (
      <Empty>
        {hasCustodyAccount
          ? <>No open coin position. There is a custody account, but nothing is held in
              it — every coin has been disposed of, or nothing has been imported into it
              yet.</>
          : <>No crypto imported yet. Export the statement from the bunq app and drop it
              into <a href="/sources/import" className="underline">Import</a>, where it is
              recognised on its own.</>}
      </Empty>
    );
  }

  return (
    <CryptoReading
      coins={coins} currency={currency} lots={lots} holdingPeriod={holdingPeriod} asOf={asOf}
      weight={coins.reduce((s, p) => s + p.weight, 0)}
    />
  );
}

/* ---------------------------------------------------------------------------
   THE READING'S OWN PAGE, AND WHY IT HAS ONE.

   Every other reading of Portfolio shares the route's hero — the portfolio
   total, its gain, and the concentration pair — and `Portfolio.tsx` argues why
   that is right for them: the priced-coverage caveat qualifies every one of
   those figures, and repeating or dropping it per reading is how a disclaimed
   number comes to be trusted.

   NONE OF THAT HOLDS HERE. The portfolio's total is not what a reader opens
   Crypto to read, the concentration pair describes the funds, and the caveat
   is about positions this reading does not show. They cost a screen of scroll
   above the one figure the reading exists for. So Crypto leads with ITS figure:
   what the coins are worth now, at live prices — the table's own total, so the
   hero and the footer of the table beneath it cannot disagree — and what that
   is against what was paid. The hero is still the page's one figure, in the
   same slot, as the same `h1`; only which figure changed.

   THE FEED IS OWNED HERE, because the hero and the table both read it. One
   socket for the reading, handed down.
--------------------------------------------------------------------------- */
function CryptoReading({ coins, weight, currency, lots, holdingPeriod, asOf }: {
  coins: Position[];
  weight: number;
  currency: string;
  lots: Record<string, LotHolding[]>;
  holdingPeriod?: CryptoHoldingPeriod;
  asOf: string;
}) {
  const view = PORTFOLIO_NAV.items.find((v) => v.key === "crypto");
  /* Largest holding first: the order the seeds go in. By the synced value,
     because it is the one known before the feed has said anything. */
  const pairKey = useMemo(
    () => coinRows(coins, {}, currency).flatMap((r) => (r.pair ? [r.pair] : [])).join(","),
    [coins, currency],
  );
  const feed = useLiveFeed(pairKey);
  const rows = coinRows(coins, feed.state, currency);
  const t = coinTotals(rows);

  /* WHICH PRICE THE FIGURE USED, said in the note. Until the first live price
     lands this is the last sync's figure, and then it is not a live one. */
  const basis = !t.value ? "" : t.value.basis === "live"
    ? `live, in ${currency}, where the portfolio total uses the last price sync`
    : t.value.basis === "mixed" ? "partly at the last price sync" : "at the last price sync";

  return (
    <Page
      hero={t.value
        ? (
          <Hero
            label="Coins"
            value={<Money n={t.value.amount} currency={currency} />}
            {...(t.gain
              ? { delta: { amount: t.gain.amount, pct: t.gain.pct, currency, of: "against what you paid" } }
              : { deltaWithheld: t.costExcludes.length
                ? `cost not derivable for ${listNames(t.costExcludes)}, so a gain would be its whole value`
                : "gain needs a recorded cost to measure against" })}
            /* A COST NOT DERIVED IS NOT "PAID": a coin carried at market has a value where its
               cost would be, and summing it said so. */
            note={<>
              {t.costExcludes.length
                ? <>cost not derivable for {listNames(t.costExcludes)}</>
                : <><Money n={t.cost} currency={currency} /> paid</>} · {rows.length} {rows.length === 1 ? "coin" : "coins"} ·{" "}
              {pct(weight)} of the portfolio · {basis}
            </>}
          >
            {pairKey && <StatusMark status={feed.status} />}
          </Hero>
        )
        /* A total over coins one of which has no price at all is part of a
           total. Said, in the slot the figure would occupy. */
        : <Hero label="Coins" withheld={t.withheld!}>{pairKey && <StatusMark status={feed.status} />}</Hero>}
    >
      <p data-slot="view-blurb" className="text-[12.5px] leading-relaxed text-muted-foreground">
        {view?.blurb}
      </p>
      <LiveCoins rows={rows} feed={feed} pairKey={pairKey} currency={currency}>
        <Lots
          coins={coins} lots={lots} currency={currency}
          holdingPeriod={holdingPeriod} asOf={asOf}
        />
      </LiveCoins>
    </Page>
  );
}

/* ---------------------------------------------------------------------------
   THE LOTS BEHIND EACH COIN, and how long each has been held.

   A position's single cost figure cannot answer "which of these did I sell", so
   acquisitions are kept whole and a disposal consumes them in a stated order.
   This is where that order gets STATED — the previous ticket built the ledger
   and deliberately left it unsurfaced, because naming the order only matters
   where it changes a figure and until now nothing showed one.

   A DATE AND AN ELAPSED TIME, AND NOTHING ELSE. No rate, no liability, no figure
   net of anything. Where the reader's jurisdiction has no rule this app has
   researched, the holding-period column is absent rather than showing "not yet"
   — a "no" would be a claim about tax treatment with nothing behind it.
--------------------------------------------------------------------------- */
function Lots({ coins, lots, currency, holdingPeriod, asOf }: {
  coins: Position[];
  lots: Record<string, LotHolding[]>;
  currency: string;
  holdingPeriod?: CryptoHoldingPeriod;
  asOf: string;
}) {
  const [open, setOpen] = useState<string | null>(null);

  /* ONE ROW PER SECURITY, NOT PER POSITION, and the difference is a duplicate.
     A Holding is per ACCOUNT — the same coin at two custody accounts is two
     positions — while a lot belongs to the instrument and `lotsFor` is keyed
     that way. Mapping positions straight through therefore rendered the same
     coin twice, with the same React key, both rows toggling together, and a
     trailing figure that was the whole ledger against a row showing half of it. */
  const seen = new Set<string>();
  const withLots = coins.filter((c) => {
    const id = c.securityId;
    if (!id || seen.has(id) || !(lots[id] ?? []).length) return false;
    seen.add(id);
    return true;
  });
  if (!withLots.length) return null;

  /* WHAT THE EXCHANGE SAYS IS HELD, per instrument — the sum over the positions of
     it, since a lot belongs to the instrument and a holding to an account. */
  const heldOf = (id: string) => coins
    .filter((c) => c.securityId === id).reduce((n, c) => n + (c.shares ?? 0), 0);

  return (
    <div className="mt-4 flex flex-col gap-2">
      <p className="text-[12.5px] leading-relaxed text-muted-foreground">
        Each purchase is kept as its own lot. A sale consumes them{" "}
        <span className="font-medium text-foreground">{DISPOSAL_ORDER}</span>, so these are
        what remains.
      </p>

      {withLots.map((c) => {
        const mine = lots[c.securityId!]!;
        const cost = mine.reduce((s, l) => s + l.quantity * l.unitCost, 0);
        const ledger = ledgerOverHolding(mine, heldOf(c.securityId!));
        /* REFUSED, NOT TRIMMED. The trades on record add up to more than is held, so
           some left by a route that is not a trade — and which lots, nothing says.
           Listing them as "still held" with holding periods running would be a
           claim about dates that may not apply. */
        if (ledger !== undefined) {
          return (
            <ExpandableRow
              key={c.securityId}
              open={open === c.securityId}
              onToggle={() => setOpen(open === c.securityId ? null : c.securityId!)}
              icon={Layers}
              title={c.name}
              testId={`coin-lots-${c.name}`}
              summary="lots not shown — the trades add up to more than is held"
            >
              <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                The trades on record add up to {coinUnits(ledger)}, but {coinUnits(heldOf(c.securityId!))}{" "}
                is held. A withdrawal or transfer out is not a trade, so the ledger cannot say which
                lots it took, and listing them as still held would claim holding periods that may
                not apply.
              </p>
            </ExpandableRow>
          );
        }
        return (
          <ExpandableRow
            key={c.securityId}
            open={open === c.securityId}
            onToggle={() => setOpen(open === c.securityId ? null : c.securityId!)}
            icon={Layers}
            title={c.name}
            testId={`coin-lots-${c.name}`}
            summary={`${mine.length} ${mine.length === 1 ? "lot" : "lots"} still held`}
            trailing={<span className="text-[13px] font-semibold tnum"><Money n={cost} currency={currency} /></span>}
          >
            <div className="flex flex-col gap-1.5">
              {mine.map((l, i) => (
                <div
                  key={`${l.date}-${i}`}
                  className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[11.5px]"
                >
                  <span className="font-medium text-foreground"><Dt iso={l.date} /></span>
                  <span className="tnum">{coinUnits(l.quantity)}</span>
                  <span className="text-muted-foreground tnum">
                    at <Money n={l.unitCost} currency={currency} decimals />
                  </span>
                  <span className="text-muted-foreground">
                    held {elapsedLabel(l.date, asOf)}
                  </span>
                  {/* ABSENT, NOT "NO", WHERE NOTHING IS KNOWN. `passed` is
                      undefined when the reader's jurisdiction carries no rule,
                      and rendering that as a negative would invent a claim. */}
                  {/* MUTED, NOT GREEN. A passed holding period is a date
                      reached, and the green this app uses for a gain would read
                      it as good news — which is a recommendation to sell, from
                      a screen whose whole rule is that it does not advise. */}
                  {l.passed === true && (
                    <span className="ml-auto font-medium text-foreground">
                      past {holdingPeriod?.localName ?? "the holding period"}
                    </span>
                  )}
                  {l.passed === false && l.passesOn && (
                    <span className="ml-auto text-muted-foreground">
                      passes <Dt iso={l.passesOn} />
                    </span>
                  )}
                </div>
              ))}
            </div>
          </ExpandableRow>
        );
      })}

      {/* THE RULE, WITH ITS STATUTE, so a surprising date can be checked against
          a source rather than taken on the app's word. Silent where no rule is
          known, which is most readers. */}
      {/* THE CLAIM IN THE TITLE IS THE NEUTRAL ONE, AND THE HEDGES ARE OPEN.
          `Callout` collapses its body by default, so the first draft put the tax
          CONCLUSION where it always shows — "Outside income tax on a private
          sale" — and every qualification behind a chevron. That is the wrong way
          round for a ticket whose one prohibition is implying a tax position, so
          the title names the RULE and its statute, and `defaultOpen` keeps the
          qualifications on screen beside it. */}
      {holdingPeriod && (
        <Callout
          defaultOpen
          title={<>{holdingPeriod.localName ?? "Holding period"}: {holdingPeriod.years === 1
            ? "one year" : `${holdingPeriod.years} years`} from acquisition
            — {holdingPeriod.authority}</>}
        >
          {holdingPeriod.label} once the period has passed. {holdingPeriod.note} This app
          states the date and how long each lot has been held; it computes no tax figure,
          and none of this is advice.
        </Callout>
      )}
    </div>
  );
}
