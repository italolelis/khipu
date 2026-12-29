"use client";
import { useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Section } from "@/components/ui/section";
import { Stat } from "@/components/ui/stat";
import { StatRow } from "@/components/ui/page";
import { DataTable } from "@/components/ui/data-table";
import { ViewSwitch } from "@/components/ui/view-switch";
import { Button } from "@/components/ui/button";
import { TimeSeries } from "@/components/charts/TimeSeries";
import { Sparkline } from "@/components/charts/Sparkline";
import { SERIES_COLOR, TONE_TEXT, TONE_VAR, type Tone } from "@/components/ui/tone";
import { coinUnits, money, pct } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { cn } from "@/lib/utils";
import { useDateFormat } from "@/components/ui/date-format";
import {
  basisNote, coinLine, coinTotals, holdingLine, type FeedState, listNames as names, noLineReason, readChange, type CoinRow,
} from "@/lib/coin-view";
import type { LiveAnswer } from "@/lib/prices/yahoo-live";
import { axisTick, clock, RANGE_AXIS, RANGE_KEYS, RANGE_LABEL, type RangeKey } from "@/lib/time-range";
import { rangeViews } from "./time-range-options";
import { CHECKED_EVERY, useLivePrices } from "./use-live-prices";

/* ---------------------------------------------------------------------------
   THE COINS: a chart, and what is held — under a hero that says what it is
   worth now.

   ONE TABLE, BECAUSE IT IS ONE QUESTION. The reading had a live card above a
   holdings table valued at the last sync — two answers to "what is it worth",
   minutes apart. Now the holding and the market are one row each, and the
   hero above the section is the table's own total. `coin-view.ts` decides what
   each row is worth and says on what basis.

   THE CHART OPENS ON THE WHOLE HOLDING — every coin's quantity at its price,
   summed — because "how are my coins moving" is the question a reader arrives
   with, and one coin's price is the follow-up. A row click charts that coin;
   "All coins" goes back. `sumLive` argues what each point may include.

   AND IT IS TODAY'S HOLDING, NOT A RECORD. Each point is the quantities held now
   at that moment's prices — AGENTS.md's "returns need trade history, not
   today's positions" applied to a week instead of a decade. A coin bought on
   Tuesday appears in Monday's points; a coin sold on Tuesday is missing from
   them. Over a day that is rarely visible and over a longer range it can be,
   so the change is labelled as today's holding and the chart says so under it.

   A TABLE, BECAUSE THE COIN COUNT IS THE READER'S. A button per coin is three
   buttons today and a wrapped wall of thirty the day the holdings grow; rows
   page at ten, filter, and sort.

   THE PRICES ARE THE SERVER'S, checked every thirty seconds, and never called
   a stream. The table's sparkline, price and change always read the Day, so a
   column means one thing whichever range the chart is on; the chart reads the
   chosen range, and on a Day it reuses the table's poll. `time-range.ts` names
   the ranges: the control, its icons, the axis and the waiting phrase are the
   shared ones. A coin's newest price carries the time it was READ, so it is
   worded that way and not as a trade.

   WHAT YOU PAID IS ON THE CHART, as a dashed line — the cost of the coins on the
   line, or one coin's average cost. When it is outside the range drawn it is
   said in words rather than stretching the axis to fit it.

   THE VENUE IS NOT NAMED ON SCREEN. Every reason names a condition.
--------------------------------------------------------------------------- */

/** A y-range narrower than this, in the reporting currency, is labelled in cents. */
const NARROW_AXIS = 10;
/** Rows per page. The table is bounded by coins bought, not by time, so the browser pages it. */
const PAGE = 10;

/** Outside the component, so the sparkline's memo sees the same function every render. */
const priceOf = (p: { price: number }) => p.price;

export function LiveCoins({ rows, day, error, currency, children }: {
  /** One row per coin, from `coinRows` over the same answer — the hero reads the same rows. */
  rows: CoinRow[];
  /** The Day answer the reading polls, and its failure if the last ask failed. */
  day: LiveAnswer | null;
  error: string | null;
  currency: string;
  /** Rendered under the table — the lots. */
  children?: ReactNode;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [range, setRange] = useState<RangeKey>("day");

  /* `null` is the whole holding, which is where the chart opens. */
  const charted = chosen ? rows.find((r) => r.key === chosen) : undefined;
  const hasCoins = rows.some((r) => r.ticker);

  /* A DAY IS THE POLL THE READING ALREADY RUNS; asking twice would be the same
     answer twice. Any other range is polled only while the chart shows it. */
  const other = useLivePrices(range !== "day" && hasCoins ? range : null);
  const chart = range === "day" ? { answer: day, error } : other;

  const excluded = rows.filter((r) => r.excluded);

  return (
    <Section
      title="Holdings"
      description="Quantities are in coin units, not shares. Choose a coin to chart it."
    >
      {hasCoins && (
        <Charted
          rows={rows} charted={charted} answer={chart.answer} error={chart.error}
          range={range} onRange={setRange} onAll={() => setChosen(null)}
          currency={currency}
        />
      )}

      <div className={cn(hasCoins && "mt-5")}>
        <DataTable
          rows={rows}
          rowKey={(r) => r.key}
          pageSize={PAGE}
          initialSort={{ key: "value", dir: "desc" }}
          searchPlaceholder="Filter coins…"
          onRowClick={(r) => { if (r.ticker) setChosen(r.key); }}
          columns={[
            {
              key: "coin", header: "Coin",
              sort: (r) => r.name, search: (r) => r.name,
              render: (r) => (
                <span className="flex items-center gap-2">
                  <span className={cn("font-medium", r.key === charted?.key && "font-semibold")}>{r.name}</span>
                  {r.key === charted?.key && (
                    <span aria-current="true" className="text-[11px] text-muted-foreground">charted</span>
                  )}
                </span>
              ),
            },
            /* SECONDARY, so a phone keeps the figures and loses the drawing. */
            {
              key: "line", header: RANGE_LABEL.day, secondary: true,
              render: (r) => (r.live && r.live.points.length > 1
                ? <Sparkline points={r.live.points} value={priceOf}
                    color={TONE_VAR[(r.live.change ?? 0) < 0 ? "neg" : "pos"]} />
                : null),
            },
            /* "Quantity", NEVER "Shares": 0.00456422 under "Shares" reads as a
               fraction of a share in a table where every other row is one. */
            {
              key: "quantity", header: "Quantity", align: "right",
              sort: (r) => r.quantity ?? 0,
              render: (r) => (r.quantity === undefined
                ? <span className={TONE_TEXT.muted}>unknown</span>
                : <span className="tnum">{coinUnits(r.quantity)}</span>),
            },
            {
              key: "price", header: "Price", align: "right",
              sort: (r) => r.live?.last ?? -1,
              render: (r) => <PriceCell row={r} currency={currency} error={error} />,
            },
            {
              key: "change", header: `${RANGE_LABEL.day} change`, align: "right", secondary: true,
              sort: (r) => r.live?.change ?? -Infinity,
              render: (r) => (!r.live ? null : r.live.change === undefined
                ? <span className={TONE_TEXT.muted}>no opening price</span>
                : <span className={TONE_TEXT[r.live.change >= 0 ? "pos" : "neg"]}>{signedPct(r.live.change)}</span>),
            },
            {
              key: "cost", header: "Cost", align: "right", secondary: true,
              sort: (r) => r.cost,
              render: (r) => <span className="text-muted-foreground">{r.costUnknown
                ? "unknown" : <Money n={r.cost} currency={currency} />}</span>,
              total: (rs) => <Money n={coinTotals(rs).cost} currency={currency} />,
            },
            {
              key: "value", header: "Worth now", align: "right",
              sort: (r) => r.value?.amount ?? -1,
              render: (r) => <ValueCell row={r} currency={currency} />,
              /* THE FILTERED ROWS' TOTAL, never the page's or the whole set's. */
              total: (rs) => {
                const t = coinTotals(rs);
                if (!t.value) return <span className={TONE_TEXT.warn}>{t.withheld}</span>;
                return (
                  <span>
                    <Money n={t.value.amount} currency={currency} />
                    {t.value.basis !== "live" && (
                      <span className="block text-[11px] font-normal text-muted-foreground">{basisNote(rs)}</span>
                    )}
                  </span>
                );
              },
            },
            {
              key: "gain", header: "Gain", align: "right",
              sort: (r) => r.gain?.amount ?? -Infinity,
              render: (r) => (r.gain
                ? <GainText amount={r.gain.amount} pct={r.gain.pct} currency={currency} />
                : <span className={TONE_TEXT.muted}>{r.cost > 0 && !r.costUnknown ? "needs a price" : "no cost recorded"}</span>),
              /* WITHHELD IN WORDS, like the total beside it — a blank under a
                 column of gains reads as a gain of nothing. */
              total: (rs) => {
                const t = coinTotals(rs);
                if (t.gain) {
                  return (
                    <span>
                      <GainText amount={t.gain.amount} pct={t.gain.pct} currency={currency} />
                      {t.gainExcludes.length > 0 && (
                        <span className="block text-[11px] font-normal text-muted-foreground">
                          leaves out {names(t.gainExcludes)}, with no cost recorded
                        </span>
                      )}
                    </span>
                  );
                }
                return <span className={TONE_TEXT.muted}>{t.value ? "no cost recorded" : "needs every price"}</span>;
              },
            },
          ]}
        />
      </div>

      {/* EVERY COIN LEFT OUT OF THE LIVE PRICES, WITH THE SERVER'S REASON. Its
          row shows the last sync's value, and this says why. */}
      {excluded.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1 text-[11.5px] text-muted-foreground" data-slot="crypto-excluded">
          {excluded.map((r) => (
            <li key={r.key}><span className="text-foreground">{r.name}</span> — {r.excluded}</li>
          ))}
        </ul>
      )}

      {children}
    </Section>
  );
}

/**
 * What the chart shows, with its range and what was paid drawn across it.
 *
 * THE WHOLE HOLDING HAS NO TILES, because the hero above the section already
 * says what it is worth and what it made. Its change goes in the header, where
 * it is plainly a reading of THIS line. One coin keeps three: its price, its
 * change, and the holding — figures the hero does not carry.
 */
function Charted({ rows, charted, answer, error, range, onRange, onAll, currency }: {
  rows: CoinRow[];
  /** The one coin chosen, or undefined for the whole holding. */
  charted?: CoinRow;
  /** The answer for the chart; one for another range is not drawn. */
  answer: LiveAnswer | null;
  error: string | null;
  range: RangeKey;
  onRange: (r: RangeKey) => void;
  onAll: () => void;
  currency: string;
}) {
  const dateFormat = useDateFormat();
  const fmtX = (iso: string) => axisTick(RANGE_AXIS[range], iso, dateFormat);
  const label = RANGE_LABEL[range];

  const line = charted ? coinLine(charted, answer, range) : holdingLine(rows, answer, range);
  const end = readChange(line.points, line.previous);
  const why = noLineReason(range, line, answer, error);
  const answered = answer?.range === range;

  /* CENTS ON A NARROW AXIS. A coin that moved a euro all day would otherwise
     print "€107, €107, €106, €106" — ticks that look like a rounding bug. */
  const values = line.points.map((p) => p.value);
  const narrow = values.length > 1 && Math.max(...values) - Math.min(...values) < NARROW_AXIS;
  const fmtY = (n: number) => money(n, currency, { decimals: narrow });

  const marker = line.cost > 0
    ? {
      value: line.cost,
      label: charted
        ? `your average cost, ${money(line.cost, currency, { decimals: true })}`
        : `what you paid for them, ${money(line.cost, currency)}`,
    }
    : undefined;

  return (
    <div data-range={range} data-settled={answered || error ? "" : undefined}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-wrap items-baseline gap-x-2">
          {charted && (
            <Button variant="ghost" size="sm" onClick={onAll} className="-ml-2 h-7 gap-1 px-2 text-[12px]">
              <ArrowLeft className="size-3.5" aria-hidden /> All coins
            </Button>
          )}
          <span className="text-[13px] font-semibold">{charted ? charted.name : "All coins"}</span>
          {!charted && end?.change !== undefined && (
            <span className="text-[12px] text-muted-foreground">
              <span className={cn("font-semibold tnum", TONE_TEXT[end.change >= 0 ? "pos" : "neg"])}>
                {signedPct(end.change)}
              </span>{" "}
              from each coin&apos;s first price in the range, today&apos;s holding{error && ", at the last prices seen"}
            </span>
          )}
        </span>
        <ViewSwitch
          label="Chart range"
          views={rangeViews(RANGE_KEYS)}
          value={range}
          onChange={onRange}
        />
      </div>

      {charted && <CoinTiles row={charted} end={end} label={label}
        why={why ?? "no opening price for this range"} currency={currency} stale={!!error} />}

      {end ? (
        <div className={cn(charted && "mt-4")}>
          <TimeSeries
            streaming
            height={220}
            xFormat={fmtX}
            format={fmtY}
            marker={marker}
            series={[{
              key: "value", label: charted ? charted.name : "All coins",
              color: SERIES_COLOR.portfolio, area: true,
              points: line.points.map((p) => ({ date: p.t, value: p.value })),
            }]}
          />
          {/* THE FIGURES WITHOUT THE DRAWING. Recharts lays out in the browser, so
              a reader without the SVG gets the line's two ends from here. */}
          <p className="sr-only">
            From {money(line.points[0]!.value, currency)} at {fmtX(line.points[0]!.t)} to{" "}
            {money(end.last, currency)}, read at {clock(end.at)}.
          </p>
        </div>
      ) : !charted && (
        <p className="py-10 text-center text-[12.5px] text-muted-foreground">No line yet: {why}.</p>
      )}

      {/* WHAT THE SUMMED LINE IS, AND WHAT IT LEAVES OUT. Unsaid, it would read
          as a record of the holding when it is today's coins at past prices, and
          as the whole holding when it may be most of it. */}
      {!charted && end && (
        <p className="mt-1 text-[11.5px] text-muted-foreground">
          Today&apos;s quantities at each moment&apos;s price, so a purchase or sale within the
          range does not show.
          {line.excluded.length > 0 && <> Leaves out {names(line.excluded.map((e) => e.name))}, with no live
            price{line.cost > 0 && <>; what you paid leaves {line.excluded.length === 1 ? "it" : "them"} out too</>}.</>}
        </p>
      )}
    </div>
  );
}

/**
 * One coin's three figures. The holding's value and gain are the ROW's — the
 * figures the table and the hero total are built from — so a tile and the row
 * beneath it cannot disagree.
 */
function CoinTiles({ row, end, label, why, currency, stale }: {
  row: CoinRow;
  end: ReturnType<typeof readChange>;
  label: string;
  why: string;
  currency: string;
  stale: boolean;
}) {
  return (
    <StatRow>
      {end
        ? <Stat label={`${row.name} price`} value={<Money n={end.last} currency={currency} decimals />}
            note={stale ? `last seen, read at ${clock(end.at)}` : `read at ${clock(end.at)}`} />
        : <Stat label={`${row.name} price`} withheld={why} />}
      {end?.change !== undefined
        ? <Stat label={`Change · ${label}`} value={signedPct(end.change)}
            tone={end.change >= 0 ? "pos" : "neg"} note="from its first price in the range" />
        : <Stat label={`Change · ${label}`} withheld={why} />}
      {row.value
        ? <Stat label={`Your ${row.name}`} value={<Money n={row.value.amount} currency={currency} />}
            note={<>
              {row.quantity !== undefined && <>{coinUnits(row.quantity)} {row.name} · </>}
              {row.costUnknown ? "no cost recorded" : <>paid <Money n={row.cost} currency={currency} /></>}
              {row.gain && <> · <GainText amount={row.gain.amount} pct={row.gain.pct} currency={currency} /></>}
              {row.value.basis === "live" ? stale && ", at the last price seen" : `, ${basisNote([row])}`}
            </>} />
        : <Stat label={`Your ${row.name}`}
            withheld={row.quantity === undefined ? "the quantity held is not recorded" : row.excluded ?? why} />}
    </StatRow>
  );
}

/**
 * A row's live price, or what stands in its place — said in words, because a
 * row with no price and no reason reads as a coin worth nothing. The reason in
 * full is listed under the table.
 */
function PriceCell({ row, currency, error }: { row: CoinRow; currency: string; error: string | null }) {
  if (row.live) return <span className="tnum"><Money n={row.live.last} currency={currency} decimals /></span>;
  return <span className={TONE_TEXT.muted}>{!row.ticker || row.excluded ? "no live price" : error ? "feed unavailable" : "waiting"}</span>;
}

/**
 * What a row is worth, and on what basis. A synced value is a real figure and
 * shown, but marked: it is the last sync's, not the market's now.
 */
function ValueCell({ row, currency }: { row: CoinRow; currency: string }) {
  if (!row.value) return <span className={TONE_TEXT.warn}>unpriced</span>;
  return (
    <span className="font-semibold tnum">
      <Money n={row.value.amount} currency={currency} />
      {row.value.basis !== "live" && (
        <span className="block text-[11px] font-normal text-muted-foreground">{basisNote([row])}</span>
      )}
    </span>
  );
}

export function GainText({ amount, pct: p, currency }: { amount: number; pct: number; currency: string }) {
  return (
    <span className={cn("font-semibold", TONE_TEXT[amount >= 0 ? "pos" : "neg"])}>
      {amount >= 0 ? "+" : ""}<Money n={amount} currency={currency} /> ({signedPct(p)})
    </span>
  );
}

const EVERY = CHECKED_EVERY[0]!.toUpperCase() + CHECKED_EVERY.slice(1);

/** How fresh the prices are. A coin's newest price is dated by when it was read. */
export function StatusMark({ state, at }: { state: FeedState; at?: string }) {
  const tone: Tone = state === "checked" ? "pos" : "muted";
  return (
    <span
      data-testid="live-status" data-status={state}
      className={cn("flex items-center gap-1.5 text-[11.5px]", tone === "muted" && TONE_TEXT.muted)}
    >
      <span
        aria-hidden
        className={cn("size-1.5 rounded-full", state === "checked" && "animate-pulse")}
        style={{ background: TONE_VAR[tone] }}
      />
      {state === "loading" ? "Loading"
        : state === "empty" ? `${EVERY} · no coin has a live price`
        : state === "error"
          ? at ? `Feed unavailable · prices last seen, read ${clock(at)}` : "Feed unavailable"
          : `${EVERY} · latest price read ${clock(at!)}`}
    </span>
  );
}

const signedPct = (n: number) => `${n >= 0 ? "+" : ""}${pct(n, 2)}`;
