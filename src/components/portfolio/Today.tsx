"use client";
import { useState } from "react";
import { Activity } from "lucide-react";
import { Section } from "@/components/ui/section";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { PORTFOLIO_NAV } from "@/lib/navigation";
import { DataTable } from "@/components/ui/data-table";
import { ViewSwitch } from "@/components/ui/view-switch";
import { TimeSeries } from "@/components/charts/TimeSeries";
import { Sparkline } from "@/components/charts/Sparkline";
import { SERIES_COLOR, TONE_TEXT, TONE_VAR } from "@/components/ui/tone";
import { money, pct } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { cn } from "@/lib/utils";
import { useDateFormat } from "@/components/ui/date-format";
import { RANGE_ICON } from "@/components/portfolio/time-range-options";
import { marketBadge, type LiveAnswer, type LivePosition } from "@/lib/prices/yahoo-live";
import { CHECKED_EVERY, useLivePrices } from "./use-live-prices";
import {
  axisTick, clock, dayAndTime, RANGE_AXIS, RANGE_KEYS, RANGE_LABEL, TODAY_SINCE, type RangeKey,
} from "@/lib/time-range";

/* ---------------------------------------------------------------------------
   TODAY: everything priced live — securities and coins — through the day.

   A READING OF ITS OWN, because "how is my portfolio doing today" is a
   question a reader arrives with and nothing else answers — and NOT the first
   one, because it polls a throttled feed and opening Portfolio should not
   start that.

   ITS OWN HERO, LIKE CRYPTO'S. It sat under the portfolio's hero at first, on
   the argument that these holdings ARE the portfolio — and the screen then
   carried two portfolio values a hundred pixels apart, one at the last close
   and one live, differing by a day's move, with a sentence explaining which
   was which. A reader should not need the sentence. So the reading leads with
   the live figure, against what was paid, and the concentration pair — which
   describes the shape of the portfolio, not today — stays on the readings it
   qualifies. The change over the chosen range is a reading of the chart, so it
   sits in the chart's header rather than in a tile repeating the hero.

   COINS ARE IN IT. They come in the same answer as the securities, so the
   hero, the line, the table and the totals include them. `use-live-prices.ts`
   holds the poll.

   HOW OLD EVERY PRICE IS, SAID. Free quotes may run behind the exchange, and
   how far depends on the exchange; rather than assert a delay, every figure
   names the time of the trade it came from, and the reader can see the gap. A
   coin's newest price is the one time that is when it was READ.

   OPEN OR CLOSED IS THE EXCHANGE'S ANSWER, ABOUT A DAY. The feed states each
   listing's regular session, and on a Day the badge reads that — an earlier version guessed
   "closed" from the newest bar being twenty minutes old, which a delayed feed
   on an open market satisfies. A Friday line on a Sunday is then a fact about
   the market, said as one, not a stale page. On a Week, Month or Year the
   session the feed states is the range's first, not the current one, so the
   badge names the time of the latest trade and claims neither state. It is
   about exchanges: coins never close, and never open one (`marketBadge`).

   IT IS TODAY'S HOLDING, NOT A RECORD. Each point is the quantities held now at
   that moment's price; a purchase within the range does not show. The line says
   so under it, on every range.
--------------------------------------------------------------------------- */

/** Rows per page. Bounded by instruments bought, not by time, so the browser pages it. */
const PAGE = 10;
/** Names listed before "and N more". */
const NAMES_SHOWN = 3;
/** A y-range narrower than this is labelled in cents. */
const NARROW_AXIS = 10;
/** What a coin's change is measured from: it has no close. */
const RANGE_START = "the range began";

const priceOf = (p: { price: number }) => p.price;

export function Today({ currency }: { currency: string }) {
  const [range, setRange] = useState<RangeKey>("day");
  const { answer, error } = useLivePrices(range);
  return <TodayReading currency={currency} range={range} onRange={setRange} answer={answer} error={error} />;
}

/**
 * Everything Today draws, from the answer it was handed.
 *
 * SPLIT FROM THE FETCHING so a test can hand it an answer. `Today` asks for the
 * feed in an effect, which never runs in a server render, so the only markup the
 * view test could reach was the loading state — and the privacy check refuses to
 * pass over a reading with no amount in it (khipu-private#373).
 */
export function TodayReading({ currency, range, onRange, answer, error }: {
  currency: string;
  range: RangeKey;
  onRange: (range: RangeKey) => void;
  answer: LiveAnswer | null;
  error: string | null;
}) {
  const blurb = PORTFOLIO_NAV.items.find((v) => v.key === "today")?.blurb;
  const dateFormat = useDateFormat();

  /* An answer for the OTHER range is not this range's figure. While the new
     one loads, the tiles say so rather than show the old line under a new label. */
  const current = answer && answer.range === range ? answer : null;
  const points = current?.total.points ?? [];
  const last = points.at(-1);
  const prev = current?.total.previous;
  /* THE GAIN COVERS WHAT HAS A KNOWN COST. A position without one is still in
     the total, and measured against nothing it would all read as gain. */
  const unknown = current?.holdings.filter((h) => h.costUnknown || (h.quantity > 0 && h.cost <= 0)) ?? [];
  const known = current?.holdings.filter((h) => !unknown.includes(h)) ?? [];
  const cost = known.reduce((s, h) => s + h.cost, 0);
  const measured = (last?.value ?? 0) - unknown.reduce((s, h) => s + (worth(h) ?? 0), 0);
  const badge = current ? marketBadge(current.range, current.holdings, Date.now()) : null;
  const coins = badge?.coins ?? "none";
  const open = badge?.state === "open";
  const label = RANGE_LABEL[range];
  const fmtX = (iso: string) => axisTick(RANGE_AXIS[range], iso, dateFormat);

  const why = error ? error : !answer || !current ? "fetching today's prices" : "nothing has a live price yet";
  const count = current?.holdings.length ?? 0;
  const values = points.map((p) => p.value);
  const narrow = values.length > 1 && Math.max(...values) - Math.min(...values) < NARROW_AXIS;

  const state = error ? "error" : !badge ? "loading" : !last ? "empty" : badge.state;
  const status = (
    <span className={cn("flex items-center gap-1.5 text-[11.5px] normal-case tracking-normal", (!open || error || !last) && TONE_TEXT.muted)}
      data-testid="today-status" data-range={current ? current.range : range} data-status={state}>
      <span aria-hidden className={cn("size-1.5 rounded-full", last && open && !error && "animate-pulse")}
        style={{ background: TONE_VAR[last && open && !error ? "pos" : "muted"] }} />
      {state === "error" ? "Feed unavailable" : !last || !badge ? "Loading" : badgeWords(badge, fmtX)}
    </span>
  );

  return (
    <Page
      hero={last
        ? (
          <Hero
            label="Holdings"
            value={<Money n={last.value} currency={currency} />}
            {...(cost > 0
              ? { delta: { amount: measured - cost, pct: (measured / cost - 1) * 100, currency, of: "against what you paid" } }
              : { deltaWithheld: "gain needs a recorded cost to measure against" })}
            note={<>
              <Money n={cost} currency={currency} /> paid · {count} {count === 1 ? "position" : "positions"} · as of{" "}
              {dayAndTime(last.t)} · the portfolio total uses the last close
              {unknown.length > 0 && <> · gain leaves out {names(unknown.map((h) => h.name))}, with no cost recorded</>}
            </>}
          >
            {status}
          </Hero>
        )
        /* Before the first answer there is no figure, and the reason is said
           in the slot it will occupy — never the last close standing in for a
           live one under a live label. */
        : <Hero label="Holdings" withheld={why}>{status}</Hero>}
    >
      <p data-slot="view-blurb" className="text-[12.5px] leading-relaxed text-muted-foreground">{blurb}</p>
    <Section
      title="Today"
      icon={Activity}
      description={<>Today&apos;s quantities at each moment&apos;s price, in {currency}. Each price names
        the time of its trade{coins !== "none" && ", or for a coin the time it was read"}.</>}
    >
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        {/* THE RANGE'S CHANGE IS A READING OF THE CHART, so it sits on the chart. */}
        <span className="text-[12px] text-muted-foreground">
          {last && prev
            ? <>
                <span className={cn("font-semibold tnum", TONE_TEXT[last.value >= prev ? "pos" : "neg"])}>
                  {last.value >= prev ? "+" : ""}<Money n={last.value - prev} currency={currency} /> ({signedPct((last.value / prev - 1) * 100)})
                </span>{" "}
                {label} · since {coins === "all" ? RANGE_START
                  : coins === "some" ? `${TODAY_SINCE[range]}, and for coins since ${RANGE_START}` : TODAY_SINCE[range]}
              </>
            : last ? "a position has no starting price to measure the change from" : null}
        </span>
        <ViewSwitch
          label="Chart range"
          views={RANGE_KEYS.map((k) => ({ key: k, label: RANGE_LABEL[k], icon: RANGE_ICON[k] }))}
          value={range}
          onChange={onRange}
        />
      </div>

      {points.length > 1 && (
        <div className="mt-4">
          <TimeSeries
            streaming
            height={220}
            xFormat={fmtX}
            format={(n) => money(n, currency, { decimals: narrow })}
            marker={cost > 0 && !unknown.length ? { value: cost, label: `what you paid for them, ${money(cost, currency)}` } : undefined}
            series={[{
              key: "value", label: "Holdings", color: SERIES_COLOR.portfolio, area: true,
              points: points.map((p) => ({ date: p.t, value: p.value })),
            }]}
          />
          <p className="sr-only">
            From {money(points[0]!.value, currency)} at {fmtX(points[0]!.t)} to {money(last!.value, currency)} at {fmtX(last!.t)}.
          </p>
          <p className="mt-1 text-[11.5px] text-muted-foreground">
            A purchase or sale within the range does not show.
            {current && current.excluded.length > 0 && <> Leaves out {names(current.excluded.map((e) => e.name))},
              each named below.</>}
          </p>
        </div>
      )}

      {current && current.holdings.length > 0 && (
        <div className="mt-5">
          <DataTable
            rows={current.holdings}
            rowKey={(h) => h.key}
            pageSize={PAGE}
            initialSort={{ key: "value", dir: "desc" }}
            searchPlaceholder="Filter positions…"
            columns={[
              {
                key: "name", header: "Position",
                sort: (h) => h.name, search: (h) => `${h.name} ${h.symbol}`,
                render: (h) => <span className="font-medium">{h.name}</span>,
              },
              {
                key: "line", header: label, secondary: true,
                render: (h) => (h.points.length > 1
                  ? <Sparkline points={h.points} value={priceOf}
                      color={TONE_VAR[change(h) !== undefined && change(h)! < 0 ? "neg" : "pos"]} />
                  : null),
              },
              {
                key: "price", header: "Price", align: "right",
                sort: (h) => h.points.at(-1)?.price ?? h.previous?.price ?? 0,
                render: (h) => <PriceCell h={h} fmtX={fmtX} />,
              },
              {
                key: "change", header: "Change", align: "right",
                sort: (h) => change(h) ?? -Infinity,
                render: (h) => {
                  const c = change(h);
                  return c === undefined
                    ? <span className={TONE_TEXT.muted}>{h.coin ? "no opening price" : "no previous close"}</span>
                    : <span className={TONE_TEXT[c >= 0 ? "pos" : "neg"]}>{signedPct(c)}</span>;
                },
              },
              {
                key: "value", header: "Worth now", align: "right",
                sort: (h) => worth(h) ?? -1,
                render: (h) => <span className="font-semibold tnum"><Money n={worth(h)!} currency={currency} /></span>,
                /* THE FILTERED ROWS' TOTAL, never the page's. */
                total: (rows) => <Money n={rows.reduce((s, h) => s + (worth(h) ?? 0), 0)} currency={currency} />,
              },
            ]}
          />
        </div>
      )}

      {/* EVERY EXCLUSION WITH ITS REASON. A position missing from a total with
          nothing to say so reads as a total of everything. */}
      {current && current.excluded.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1 text-[11.5px] text-muted-foreground" data-slot="today-excluded">
          {current.excluded.map((e, i) => (
            <li key={`${e.name}-${i}`}><span className="text-foreground">{e.name}</span> — {e.reason}</li>
          ))}
        </ul>
      )}
    </Section>
    </Page>
  );
}

/** A position's live value: its last point, or its previous close before its market opens. */
function worth(h: LivePosition): number | undefined {
  return h.points.at(-1)?.value ?? h.previous?.value;
}

/** Change since the range's previous close, or for a coin its first price, in the listing's own currency. */
function change(h: LivePosition): number | undefined {
  const now = h.points.at(-1)?.price;
  if (now === undefined || !h.previous || !(h.previous.price > 0)) return undefined;
  return (now / h.previous.price - 1) * 100;
}

/**
 * The price in the security's OWN currency, with the time of its trade — the
 * reporting-currency figure is "Worth now". A position whose market has not
 * opened says it is at the previous close.
 */
function PriceCell({ h, fmtX }: { h: LivePosition; fmtX: (iso: string) => string }) {
  const p = h.points.at(-1);
  const shown = p?.price ?? h.previous?.price;
  return (
    <span className="tnum">
      {shown === undefined ? "" : <Money n={shown} currency={h.currency} decimals />}
      <span className="block text-[11px] text-muted-foreground">
        {p ? `${h.coin ? "read " : ""}${fmtX(p.t)}` : "previous close"}
      </span>
    </span>
  );
}

/**
 * The badge's sentence. Every time in it is an exchange's or a trade's, except
 * where it says "read": a coin's newest price is dated by when it was asked.
 */
function badgeWords(b: ReturnType<typeof marketBadge>, fmtX: (iso: string) => string): string {
  /* NEITHER TIME IS PROMISED: coins can be priced before any security has
     traded, and a time that is not there is left out, never formatted. */
  if (b.coins === "all") {
    if (b.state === "settled") return b.readAt ? `Prices read ${fmtX(b.readAt)}` : "Prices read";
    const read = b.readAt ? ` · latest price read ${clock(b.readAt)}` : "";
    return `Coins trade around the clock · ${CHECKED_EVERY}${read}`;
  }
  if (b.state === "settled") return b.tradedAt ? `Latest trade ${fmtX(b.tradedAt)}` : "No trades yet";
  /* What the page does, and how fresh the prices are, as two facts. */
  if (b.state === "open") {
    return `Market open · ${CHECKED_EVERY} · ${b.tradedAt ? `latest trade ${clock(b.tradedAt)}` : "no trades yet"}`;
  }
  const markets = b.coins === "some" ? "Stock markets closed" : "Markets closed";
  if (b.opensAt && Date.parse(b.opensAt) - Date.now() < 24 * 3_600_000) return `${markets} · opens ${dayAndTime(b.opensAt)}`;
  if (b.coins === "some") return b.closedAt ? `${markets} since ${dayAndTime(b.closedAt)}` : markets;
  return b.tradedAt ? `${markets} · last trade ${dayAndTime(b.tradedAt)}` : markets;
}

function names(list: string[]): string {
  if (list.length <= 1) return list.join("");
  if (list.length > NAMES_SHOWN) return `${list.slice(0, NAMES_SHOWN).join(", ")} and ${list.length - NAMES_SHOWN} more`;
  return `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}

const signedPct = (n: number) => `${n >= 0 ? "+" : ""}${pct(n, 2)}`;
