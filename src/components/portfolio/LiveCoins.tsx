"use client";
import { useEffect, useState, type ReactNode } from "react";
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
import { coinTotals, holdingLine, listNames as names, noLineReason, rangeBars, type CoinRow } from "@/lib/coin-view";
import { readLine, TABLE_RANGE, type LiveBar, type LiveCoin } from "@/lib/prices/kraken-live";
import {
  axisTick, clock, CRYPTO_WAITING, RANGE_AXIS, RANGE_KEYS, RANGE_LABEL, type RangeKey,
} from "@/lib/time-range";
import { rangeViews } from "./time-range-options";
import type { FeedStatus, LiveFeed } from "./use-live-feed";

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
   "All coins" goes back. `holdingLine` argues what each point may include.

   AND IT IS TODAY'S HOLDING, NOT A RECORD. Each point is the quantities held now
   at that moment's prices — AGENTS.md's "returns need trade history, not
   today's positions" applied to a week instead of a decade. A coin bought on
   Tuesday appears in Monday's points; a coin sold on Tuesday is missing from
   them. Over a day that is rarely visible and over a longer range it can be,
   so the change is labelled as today's holding and the chart says so under it.

   A TABLE, BECAUSE THE COIN COUNT IS THE READER'S. A button per coin is three
   buttons today and a wrapped wall of thirty the day the holdings grow; rows
   page at ten, filter, and sort.

   EVERY RANGE, ONE SUBSCRIPTION. `kraken-live.ts` folds the socket's one-minute
   bars into each, and `time-range.ts` names them: the control, its icons, the
   axis and the waiting phrase are the shared ones. The table's sparkline and
   change are always the table range, so a column means one thing whichever
   range the chart is on.

   WHAT YOU PAID IS ON THE CHART, as a dashed line — the cost of the coins on the
   line, or one coin's average cost. When it is outside the range drawn it is
   said in words rather than stretching the axis to fit it.

   THE VENUE IS NOT NAMED ON SCREEN. Every reason names a condition.
--------------------------------------------------------------------------- */

/** A y-range narrower than this, in the reporting currency, is labelled in cents. */
const NARROW_AXIS = 10;
/** Rows per page. The table is bounded by coins bought, not by time, so the browser pages it. */
const PAGE = 10;

/**
 * Everything a status means, in one place: the mark beside the heading, its
 * tone, and the reason a figure gives when there is none.
 */
const STATUS: Record<FeedStatus, { label: string; tone: Tone; reason: string }> = {
  connecting: { label: "Connecting", tone: "muted", reason: "waiting for the first live price" },
  live: { label: "Live", tone: "pos", reason: "waiting for the first live price" },
  reconnecting: { label: "Reconnecting", tone: "muted", reason: "live connection lost, reconnecting" },
  unsupported: { label: "Unavailable here", tone: "muted", reason: "this browser cannot open a live connection" },
};

/** Outside the component, so the sparkline's memo sees the same function every render. */
const closeOf = (b: LiveBar) => b.close;

export function LiveCoins({ rows, feed, pairKey, currency, children }: {
  /** One row per coin, from `coinRows` over the same feed — the hero reads the same rows. */
  rows: CoinRow[];
  feed: LiveFeed;
  /** Every live pair, largest holding first, comma-joined. */
  pairKey: string;
  currency: string;
  /** Rendered under the table — the lots. */
  children?: ReactNode;
}) {
  const { state, status, connection, seed } = feed;
  const [chosen, setChosen] = useState<string | null>(null);
  const [range, setRange] = useState<RangeKey>(TABLE_RANGE);

  /* `null` is the whole holding, which is where the chart opens. */
  const charted = chosen ? rows.find((r) => r.pair === chosen) : undefined;
  const chartPairs = charted ? charted.pair! : pairKey;

  /* THE CHART'S OWN RANGE. The feed seeds the table's range for every coin; any
     other is seeded only for what the chart shows — one coin, or every coin for
     the whole holding — and the feed skips what this connection already holds. */
  useEffect(() => {
    if (!chartPairs || range === TABLE_RANGE || connection === 0) return;
    const aborts = new AbortController();
    seed(chartPairs.split(","), range, aborts.signal);
    return () => aborts.abort();
  }, [chartPairs, range, connection, seed]);

  return (
    <Section
      title="Holdings"
      description="Quantities are in coin units, not shares. Choose a coin to chart it."
    >
      {pairKey && (
        <Charted
          subject={charted
            ? { kind: "coin", row: charted, live: state[charted.pair!] }
            : { kind: "all", rows, state }}
          range={range} onRange={setRange} onAll={() => setChosen(null)}
          currency={currency} status={status}
        />
      )}

      <div className={cn(pairKey && "mt-5")}>
        <DataTable
          rows={rows}
          rowKey={(r) => r.key}
          pageSize={PAGE}
          initialSort={{ key: "value", dir: "desc" }}
          searchPlaceholder="Filter coins…"
          onRowClick={(r) => { if (r.pair) setChosen(r.pair); }}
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
              key: "line", header: RANGE_LABEL[TABLE_RANGE], secondary: true,
              render: (r) => (r.live?.day
                ? <Sparkline points={r.live.day.bars} value={closeOf}
                    color={TONE_VAR[r.live.day.change < 0 ? "neg" : "pos"]} />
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
              render: (r) => <PriceCell row={r} currency={currency} status={status} />,
            },
            {
              key: "change", header: `${RANGE_LABEL[TABLE_RANGE]} change`, align: "right", secondary: true,
              sort: (r) => r.live?.day?.change ?? -Infinity,
              render: (r) => (r.live?.day
                ? <span className={TONE_TEXT[r.live.day.change >= 0 ? "pos" : "neg"]}>{signedPct(r.live.day.change)}</span>
                : r.live ? <span className={TONE_TEXT.muted}>loading the day</span> : null),
            },
            {
              key: "cost", header: "Cost", align: "right", secondary: true,
              sort: (r) => r.cost,
              /* A COST NOT DERIVED IS NOT A COST: the carried market value would read as one. */
              render: (r) => r.costUnknown
                ? <span className={TONE_TEXT.muted} title="The cost of these units cannot be derived from the imported history">not derivable</span>
                : <span className="text-muted-foreground"><Money n={r.cost} currency={currency} /></span>,
              total: (rs) => rs.length > 0 && rs.every((r) => !r.hasKnownCost)
                ? <span className={TONE_TEXT.muted}>not derivable</span>
                : <Money n={coinTotals(rs).cost} currency={currency} />,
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
                      <span className="block text-[11px] font-normal text-muted-foreground">
                        {t.value.basis === "mixed" ? "partly at last sync" : "at last sync"}
                      </span>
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
                : <span className={TONE_TEXT.muted}>{r.costUnknown ? "cost not derivable" : r.cost > 0 ? "needs a price" : "no cost recorded"}</span>),
              /* WITHHELD IN WORDS, like the total beside it — a blank under a
                 column of gains reads as a gain of nothing. */
              total: (rs) => {
                const t = coinTotals(rs);
                if (t.gain) return <GainText amount={t.gain.amount} pct={t.gain.pct} currency={currency} />;
                /* The hero's words for a coin left out of the cost: true whether its cost is partly or wholly
                   unknown, so it never contradicts the Cost total beside it. */
                const why = !t.value ? "needs every price"
                  : t.costExcludes.length ? `cost not derivable for ${names(t.costExcludes)}` : "no cost recorded";
                return <span className={TONE_TEXT.muted}>{why}</span>;
              },
            },
          ]}
        />
      </div>

      {children}
    </Section>
  );
}

type Subject =
  | { kind: "all"; rows: CoinRow[]; state: Record<string, LiveCoin> }
  | { kind: "coin"; row: CoinRow; live?: LiveCoin };

/**
 * What the chart shows, with its range and what was paid drawn across it.
 *
 * THE WHOLE HOLDING HAS NO TILES, because the hero above the section already
 * says what it is worth and what it made. Its change goes in the header, where
 * it is plainly a reading of THIS line. One coin keeps three: its price, its
 * change, and the holding — figures the hero does not carry.
 */
function Charted({ subject, range, onRange, onAll, currency, status }: {
  subject: Subject;
  range: RangeKey;
  onRange: (r: RangeKey) => void;
  onAll: () => void;
  currency: string;
  status: FeedStatus;
}) {
  const dateFormat = useDateFormat();
  const fmtX = (iso: string) => axisTick(RANGE_AXIS[range], iso, dateFormat);
  const label = RANGE_LABEL[range];
  const stale = status !== "live";

  const whole = subject.kind === "all" ? holdingLine(subject.rows, subject.state, range) : null;
  const bars = whole ? whole.bars : subject.kind === "coin" ? rangeBars(subject.live, range) : [];
  const line = readLine(bars);

  /* CENTS ON A NARROW AXIS. A coin that moved a euro all day would otherwise
     print "€107, €107, €106, €106" — ticks that look like a rounding bug. */
  const closes = bars.map((b) => b.close);
  const narrow = closes.length > 1 && Math.max(...closes) - Math.min(...closes) < NARROW_AXIS;
  const fmtY = (n: number) => money(n, currency, { decimals: narrow });

  const marker = whole
    ? whole.cost > 0 ? { value: whole.cost, label: `what you paid for them, ${money(whole.cost, currency)}` } : undefined
    : subject.kind === "coin" && subject.row.avgCost !== undefined
      ? { value: subject.row.avgCost, label: `your average cost, ${money(subject.row.avgCost, currency, { decimals: true })}` }
      : undefined;

  /* Why there is no line, in the order a reader can act on. */
  const why = subject.kind === "coin" && subject.row.refused
    ? `${subject.row.refused} — ${subject.row.pair}. A price in another currency would need today's rate.`
    : whole?.waiting.length && status === "live"
      ? `waiting for ${names(whole.waiting)} to send ${CRYPTO_WAITING[range]}`
      : noLineReason(range, subject.kind === "all"
        ? { whole }
        : { whole: null, coin: { name: subject.row.name, live: subject.live } })
        ?? STATUS[status].reason;

  return (
    <div data-range={range} data-settled={line || why ? "" : undefined}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-wrap items-baseline gap-x-2">
          {subject.kind === "coin" && (
            <Button variant="ghost" size="sm" onClick={onAll} className="-ml-2 h-7 gap-1 px-2 text-[12px]">
              <ArrowLeft className="size-3.5" aria-hidden /> All coins
            </Button>
          )}
          <span className="text-[13px] font-semibold">
            {subject.kind === "coin" ? subject.row.name : "All coins"}
          </span>
          {whole && line && (
            <span className="text-[12px] text-muted-foreground">
              <span className={cn("font-semibold tnum", TONE_TEXT[line.change >= 0 ? "pos" : "neg"])}>
                {signedPct(line.change)}
              </span>{" "}
              since {fmtX(line.since)}, today&apos;s holding{stale && `, ${STATUS[status].label.toLowerCase()}`}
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

      {subject.kind === "coin" && <CoinTiles row={subject.row} line={line} label={label}
        fmtX={fmtX} why={why} currency={currency} status={status} />}

      {line ? (
        <div className={cn(subject.kind === "coin" && "mt-4")}>
          <TimeSeries
            streaming
            height={220}
            xFormat={fmtX}
            format={fmtY}
            marker={marker}
            series={[{
              key: "value", label: subject.kind === "coin" ? subject.row.name : "All coins",
              color: SERIES_COLOR.portfolio, area: true,
              points: bars.map((b) => ({ date: b.t, value: b.close })),
            }]}
          />
          {/* THE FIGURES WITHOUT THE DRAWING. Recharts lays out in the browser, so
              a reader without the SVG gets the line's two ends from here. */}
          <p className="sr-only">
            From {money(bars[0]!.open, currency)} at {fmtX(line.since)} to{" "}
            {money(line.last, currency)} at {clock(line.asOf)}.
          </p>
        </div>
      ) : subject.kind === "all" && (
        <p className="py-10 text-center text-[12.5px] text-muted-foreground">No line yet: {why}.</p>
      )}

      {/* WHAT THE SUMMED LINE IS, AND WHAT IT LEAVES OUT. Unsaid, it would read
          as a record of the holding when it is today's coins at past prices, and
          as the whole holding when it may be most of it. */}
      {whole && line && (
        <p className="mt-1 text-[11.5px] text-muted-foreground">
          Today&apos;s quantities at each moment&apos;s price, so a purchase or sale within the
          range does not show.
          {whole.excluded.length > 0 && <> Leaves out {names(whole.excluded)}, with no live price, no
            trades in this range, or a range that could not be loaded; what you paid leaves {whole.excluded.length === 1 ? "it" : "them"} out
            too.</>}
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
function CoinTiles({ row, line, label, fmtX, why, currency, status }: {
  row: CoinRow;
  line: ReturnType<typeof readLine>;
  label: string;
  fmtX: (iso: string) => string;
  why: string;
  currency: string;
  status: FeedStatus;
}) {
  const stale = status !== "live";
  const live = row.value?.basis === "live";
  return (
    <StatRow>
      {line
        ? <Stat label={`${row.name} price`} value={<Money n={line.last} currency={currency} decimals />}
            note={stale ? `last seen at ${clock(line.asOf)}, ${STATUS[status].label.toLowerCase()}`
              : `latest trade, ${clock(line.asOf)}`} />
        : <Stat label={`${row.name} price`} withheld={why} />}
      {line
        ? <Stat label={`Change · ${label}`} value={signedPct(line.change)}
            tone={line.change >= 0 ? "pos" : "neg"} note={`since ${fmtX(line.since)}`} />
        : <Stat label={`Change · ${label}`} withheld={why} />}
      {row.value && live
        ? <Stat label={`Your ${row.name}`} value={<Money n={row.value.amount} currency={currency} />}
            note={<>
              {coinUnits(row.quantity!)} {row.name}
              {row.costUnknown ? " · cost not derivable" : <> · paid <Money n={row.cost} currency={currency} /></>}
              {row.gain && <> · <GainText amount={row.gain.amount} pct={row.gain.pct} currency={currency} /></>}
              {stale && ", at the last price seen"}
            </>} />
        : <Stat label={`Your ${row.name}`}
            withheld={row.quantity === undefined ? "the quantity held is not recorded" : why} />}
    </StatRow>
  );
}

/**
 * A row's live price, or what stands in its place — said in words, because a
 * row with no price and no reason reads as a coin worth nothing.
 */
function PriceCell({ row, currency, status }: { row: CoinRow; currency: string; status: FeedStatus }) {
  if (row.live) return <span className="tnum"><Money n={row.live.last} currency={currency} decimals /></span>;
  const why = !row.pair ? "no live price"
    : row.refused ? `no market in ${currency}`
    : status === "reconnecting" ? "reconnecting" : "waiting";
  return <span className={TONE_TEXT.muted}>{why}</span>;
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
      {row.value.basis === "synced" && (
        <span className="block text-[11px] font-normal text-muted-foreground">at last sync</span>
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

export function StatusMark({ status }: { status: FeedStatus }) {
  const { label, tone } = STATUS[status];
  return (
    <span
      data-testid="live-status" data-status={status}
      className={cn("flex items-center gap-1.5 text-[11.5px]", tone === "muted" && TONE_TEXT.muted)}
    >
      <span
        aria-hidden
        className={cn("size-1.5 rounded-full", status === "live" && "animate-pulse")}
        style={{ background: TONE_VAR[tone] }}
      />
      {label}
    </span>
  );
}

const signedPct = (n: number) => `${n >= 0 ? "+" : ""}${pct(n, 2)}`;
