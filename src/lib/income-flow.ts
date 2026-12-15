import type { Period } from "@/lib/schema";
import { lastDayOf } from "@/lib/income-links";
import { round2 } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   INCOME BY STREAM, over the Overview's one timeframe (#105, ADR-0030). Pure.

   AN INCOME STREAM IS AN INCOME-BUCKET CATEGORY (GLOSSARY.md), so this reads the
   rollup's `streams` and defines no entity of its own. Everything is over CLOSED
   months, the same ones the score reads (`lib/baseline.ts`).

   THE WINDOW IS THE PAGE'S, NOT THIS CARD'S. It used to build three windows of its
   own (year to date, last month, a twelve-month average) behind a switch, plus a
   chain that subtracted its way to what was left, so the page read three periods
   at once and a reader could not say which one a figure covered. Now the card is
   handed the closed months the page's timeframe resolved to, and shows a typical
   month of them, the basis of the tiles above it. The chain is gone with the
   switch: its subtraction is `leftOver` (`lib/selectors.ts`), which the page leads
   with, not a second one here.

   THE REMAINDERS ARE ROWS, NOT ROUNDING. Income that is not a stream is one of
   three named things, and each is kept apart rather than folded into the nearest
   stream, because a stream larger than what the reader called it is a figure
   they cannot check:
     `unsorted`           a credit with no Category (the reader can sort it);
     `spending-category`  a credit the income floor kept that the reader filed
                          under a spending Category, typically a refund;
     `unattributed`       income a hand-reconstructed month states as a total with
                          no Category behind it (nothing to sort, nothing to blame).

   ARITHMETIC IS HERE, NEVER IN A MODEL, and the reconciliation is the tests'
   subject: rows sum to income. Amounts are floats of cents.
--------------------------------------------------------------------------- */

export type StreamKind = "stream" | "unsorted" | "spending-category" | "unattributed";

export type StreamRow = {
  /** The Category id for a stream or a spending-category credit; the kind's name otherwise. */
  key: string;
  kind: StreamKind;
  label: string;
  /** Present for a stream: what its link filters on. */
  categoryId: string | null;
  amount: number;
  /** Of the window's income. A window with no income never reaches here. */
  share: number;
};

export type IncomeBar = { month: string; parts: Record<string, number> };

export type IncomeWindow = {
  /** The closed months it reads, oldest first. Every amount is a typical month of them: the total over their number. */
  months: string[];
  /**
   * Months of the window no spending source reaches, left out of `months` and out
   * of what it divides by. `of` is every month it was asked for.
   */
  uncovered?: { months: number; of: number };
  /** Inclusive ISO dates for a link: the first and last day of the span. */
  from: string;
  to: string;
  income: number;
  rows: StreamRow[];
  /** The unsorted income, repeated from `rows` so a caller never searches for it. */
  unsorted: number;
  /**
   * By how much the streams listed add up to more than the income (zero almost
   * always). Said on the screen rather than drawn as a negative "Not itemised",
   * which would be a share below zero.
   */
  overItemised: number;
  /** The months drawn: the window's own. */
  bars: IncomeBar[];
  /** The label of every key a bar carries, for a series the window's own rows do not list. */
  labels: Record<string, string>;
};

export type Withheld = { withheld: string };

export type IncomeView = {
  /** Stream keys, largest first over every closed month on record: a stream's colour slot is its place here. */
  order: string[];
  window: IncomeWindow | Withheld;
};

const NONE = "unsorted";


/** One month's income, split into rows by key. Whatever the streams do not cover is `unattributed`. */
function monthRows(p: Period): Map<string, { kind: StreamKind; label: string; categoryId: string | null; amount: number }> {
  const out = new Map<string, { kind: StreamKind; label: string; categoryId: string | null; amount: number }>();
  const add = (key: string, kind: StreamKind, label: string, categoryId: string | null, amount: number) => {
    const prev = out.get(key);
    if (prev) prev.amount += amount;
    else out.set(key, { kind, label, categoryId, amount });
  };
  let seen = 0;
  for (const s of p.streams ?? []) {
    seen += s.amount;
    if (s.categoryId === null) add(NONE, "unsorted", "Unsorted", null, s.amount);
    else if (s.bucket === "income") add(s.categoryId, "stream", s.category ?? "Unnamed", s.categoryId, s.amount);
    else add(`credit:${s.categoryId}`, "spending-category", `Filed under ${s.category ?? "a spending category"}`, s.categoryId, s.amount);
  }
  const rest = round2(p.netIncome - seen);
  /* ONLY A POSITIVE REST IS A ROW. Streams can sum past the month's income (a
     refund filed under a spending Category is a stream row but nets out of
     `netIncome`), and a negative "Not itemised" would draw a share below zero.
     The shortfall is not dropped: `overItemisedOf` carries it, `windowOf` sums
     it, and the screen says the rows add up to more than the income. */
  if (rest >= 0.005) add("unattributed", "unattributed", "Not itemised", null, rest);
  return out;
}

/** By how much a month's streams add up to more than its income; zero when they do not. */
function overItemisedOf(p: Period): number {
  const seen = (p.streams ?? []).reduce((n, s) => n + s.amount, 0);
  return Math.max(0, round2(seen - p.netIncome));
}

function windowOf(ids: string[], byId: Map<string, Period>): IncomeWindow | Withheld {
  const asked = [...ids].sort();
  if (asked.length === 0) return { withheld: "no closed month in this window yet" };
  /* AN AVERAGE DIVIDES ONLY BY MONTHS A SPENDING SOURCE REACHES. A month holding a
     broker's dividends and no bank is a gap in the data, and dividing by it reads
     as a month of none (`Period.noSpendingData`). */
  const months = asked.filter((id) => !byId.get(id)?.noSpendingData);
  if (months.length === 0) {
    return { withheld: "no bank or card has data for these closed months — a gap in the data, not in the finances" };
  }
  const div = months.length;
  const rows = new Map<string, StreamRow>();
  let over = 0;
  let income = 0;
  for (const id of months) {
    const p = byId.get(id);
    if (!p) continue;
    for (const [key, r] of monthRows(p)) {
      const prev = rows.get(key);
      if (prev) prev.amount += r.amount / div;
      else rows.set(key, { key, kind: r.kind, label: r.label, categoryId: r.categoryId, amount: r.amount / div, share: 0 });
    }
    over += overItemisedOf(p) / div;
    income += p.netIncome / div;
  }
  if (!(income > 0)) return { withheld: "no income was recorded in the closed months of this window" };
  const list = [...rows.values()].filter((r) => Math.abs(r.amount) >= 0.005)
    .map((r) => ({ ...r, share: r.amount / income }))
    .sort((a, b) => b.amount - a.amount);
  return {
    months,
    ...(months.length < asked.length ? { uncovered: { months: asked.length - months.length, of: asked.length } } : {}),
    from: `${months[0]}-01`, to: lastDayOf(months.at(-1)!),
    income, rows: list, unsorted: rows.get(NONE)?.amount ?? 0, overItemised: over,
    bars: months.flatMap((id) => {
      const p = byId.get(id);
      if (!p) return [];
      return [{ month: id, parts: Object.fromEntries([...monthRows(p)].map(([k, r]) => [k, r.amount])) }];
    }),
    labels: Object.fromEntries(months.flatMap((id) => {
      const p = byId.get(id);
      return p ? [...monthRows(p)].map(([k, r]) => [k, r.label] as const) : [];
    })),
  };
}

export type ChartSeries = { key: string; label: string; kind: "stream" | "other" | "notstream" };

/**
 * The window's bars as chart series: the first `slots` streams (in the fixed
 * colour order) each their own series, the rest one "Other streams" series, and
 * everything that is not a stream (unsorted, filed under a spending Category,
 * not itemised) one "Not a stream" series, so every bar still adds up to that
 * month's income. Never more series than the palette has slots for.
 */
export function chartModel(w: IncomeWindow, order: string[], slots: number) {
  const present = new Set(w.bars.flatMap((b) => Object.keys(b.parts)));
  const own = order.filter((k) => present.has(k)).slice(0, slots);
  const ownSet = new Set(own);
  const streamKeys = new Set(order);
  const rows = w.bars.map((b) => {
    const row: Record<string, string | number> = { month: b.month };
    for (const [k, v] of Object.entries(b.parts)) {
      const key = ownSet.has(k) ? k : streamKeys.has(k) ? "other" : "notstream";
      row[key] = ((row[key] as number | undefined) ?? 0) + v;
    }
    return row;
  });
  const series: ChartSeries[] = own.map((k) => ({ key: k, label: w.labels[k] ?? k, kind: "stream" as const }));
  if (rows.some((r) => "other" in r)) series.push({ key: "other", label: "Other streams", kind: "other" });
  if (rows.some((r) => "notstream" in r)) series.push({ key: "notstream", label: "Not a stream", kind: "notstream" });
  return { series, rows };
}

/**
 * The income card for the closed months the page's timeframe covers (`ids`, any
 * order). `closed` is every closed month on record, and only fixes the colour
 * order: a stream's slot is its rank over ALL of them, so picking another
 * timeframe repaints no survivor (AGENTS.md § Charts: fixed slots, never cycled).
 */
export function incomeFor(periods: Period[], closed: string[], ids: string[]): IncomeView {
  const byId = new Map(periods.filter((p) => !p.derived).map((p) => [p.id, p]));
  const totals = new Map<string, number>();
  for (const id of closed) {
    const p = byId.get(id);
    if (!p) continue;
    for (const [key, r] of monthRows(p)) if (r.kind === "stream") totals.set(key, (totals.get(key) ?? 0) + r.amount);
  }
  const order = [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k);
  return { order, window: windowOf(ids, byId) };
}
