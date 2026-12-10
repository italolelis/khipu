import type { Period } from "@/lib/schema";
import { lastDayOf } from "@/lib/income-links";
import { round2 } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   INCOME BY STREAM, AND THE CASH-FLOW CHAIN (khipu-private#420, ADR-0030). Pure.

     income  −  committed  −  discretionary  −  invested  −  uncategorised  =  left over

   AN INCOME STREAM IS AN INCOME-BUCKET CATEGORY (GLOSSARY.md), so this reads the
   rollup's `streams` and `lines` and defines no entity of its own. Everything is
   over CLOSED months, the same ones the score reads (`lib/baseline.ts`).

   THE REMAINDERS ARE ROWS, NOT ROUNDING. Income that is not a stream is one of
   three named things, and each is kept apart rather than folded into the nearest
   stream, because a stream larger than what the reader called it is a figure
   they cannot check:
     `unsorted`           a credit with no Category (the reader can sort it);
     `spending-category`  a credit the income floor kept that the reader filed
                          under a spending Category, typically a refund;
     `unattributed`       income a hand-reconstructed month states as a total with
                          no Category behind it (nothing to sort, nothing to blame).
   On the spending side, the same: money with no Category is its own term of the
   chain, `uncategorised`, and is NOT inside `discretionary`. The rollup files it
   under Variable (that is its bucket for the savings rate); here the reader is
   told it is unsorted, because a chain that quietly called it discretionary
   would restate a month the day a Rule sorts it.

   ARITHMETIC IS HERE, NEVER IN A MODEL, and the two reconciliations are the
   tests' subject: rows sum to income, and the chain's terms sum to income.
   Amounts are floats of cents; every comparison that matters is to the cent.

   THREE WINDOWS, all small, all built at once: a switch between them is then a
   state change in the browser and not a request. `last` is the newest closed
   month, `ytd` the closed months of the calendar year, and `avg` the last twelve
   closed months, every term divided by the months it spans.
--------------------------------------------------------------------------- */

export type IncomeChoice = "ytd" | "last" | "avg";
export const INCOME_CHOICES: IncomeChoice[] = ["ytd", "last", "avg"];

/** `?income=` read as a choice. Anything unreadable is year to date, never an error. */
export function parseIncomeChoice(q: Record<string, string | string[] | undefined>): IncomeChoice {
  const v = Array.isArray(q.income) ? q.income[0] : q.income;
  return INCOME_CHOICES.find((c) => c === v) ?? "ytd";
}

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

export type Chain = {
  income: number; committed: number; discretionary: number; invested: number; uncategorised: number; leftOver: number;
};

export type IncomeBar = { month: string; parts: Record<string, number> };

export type IncomeWindow = {
  choice: IncomeChoice;
  /** The closed months it reads, oldest first. */
  months: string[];
  /**
   * For the average only: months of the window no spending source reaches, left out
   * of `months` and out of what it divides by. `of` is every month it was asked for.
   */
  uncovered?: { months: number; of: number };
  /** Divides every amount: 1 for `ytd` and `last`, the month count for `avg`. */
  perMonth: boolean;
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
  chain: Chain;
  /** The months drawn: the window's own for `ytd`, the last twelve otherwise. */
  bars: IncomeBar[];
  /** The label of every key a bar carries, for a series the window's own rows do not list. */
  labels: Record<string, string>;
};

export type Withheld = { withheld: string };

export type IncomeFlows = {
  /** Stream keys, largest first over everything read: a stream's colour slot is its place here. */
  order: string[];
  windows: Record<IncomeChoice, IncomeWindow | Withheld>;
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

function spendOf(p: Period) {
  let committed = 0, discretionary = 0, invested = 0, uncategorised = 0;
  for (const l of p.lines) {
    if (l.bucket === "fixed") committed += l.amount;
    else if (l.bucket === "invest") invested += l.amount;
    else if (!l.categoryId && l.category === "Uncategorised") uncategorised += l.amount;
    else discretionary += l.amount;
  }
  return { committed, discretionary, invested, uncategorised };
}

function windowOf(
  choice: IncomeChoice, ids: string[], bars: string[], byId: Map<string, Period>,
): IncomeWindow | Withheld {
  const asked = [...ids].sort();
  if (asked.length === 0) return { withheld: "no closed month in this window yet" };
  /* AN AVERAGE DIVIDES ONLY BY MONTHS A SPENDING SOURCE REACHES. A month holding a
     broker's dividends and no bank is a gap in the data, and dividing spending by it
     reads as a month of none (`Period.noSpendingData`). A total (`ytd`, `last`) is
     not divided by anything, so it keeps every month. */
  const months = choice === "avg" ? asked.filter((id) => !byId.get(id)?.noSpendingData) : asked;
  if (months.length === 0) {
    return { withheld: "no bank or card has data for these closed months — a gap in the data, not in the finances" };
  }
  const div = choice === "avg" ? months.length : 1;
  const rows = new Map<string, StreamRow>();
  let over = 0;
  const chain = { income: 0, committed: 0, discretionary: 0, invested: 0, uncategorised: 0 };
  for (const id of months) {
    const p = byId.get(id);
    if (!p) continue;
    for (const [key, r] of monthRows(p)) {
      const prev = rows.get(key);
      if (prev) prev.amount += r.amount / div;
      else rows.set(key, { key, kind: r.kind, label: r.label, categoryId: r.categoryId, amount: r.amount / div, share: 0 });
    }
    over += overItemisedOf(p) / div;
    const s = spendOf(p);
    chain.income += p.netIncome / div;
    chain.committed += s.committed / div; chain.discretionary += s.discretionary / div;
    chain.invested += s.invested / div; chain.uncategorised += s.uncategorised / div;
  }
  const income = chain.income;
  if (!(income > 0)) return { withheld: "no income was recorded in the closed months of this window" };
  const list = [...rows.values()].filter((r) => Math.abs(r.amount) >= 0.005)
    .map((r) => ({ ...r, share: r.amount / income }))
    .sort((a, b) => b.amount - a.amount);
  return {
    choice, months, perMonth: choice === "avg",
    ...(months.length < asked.length ? { uncovered: { months: asked.length - months.length, of: asked.length } } : {}),
    from: `${months[0]}-01`, to: lastDayOf(months.at(-1)!),
    income, rows: list, unsorted: rows.get(NONE)?.amount ?? 0, overItemised: over,
    chain: { ...chain, leftOver: income - chain.committed - chain.discretionary - chain.invested - chain.uncategorised },
    bars: [...bars].sort().flatMap((id) => {
      const p = byId.get(id);
      if (!p) return [];
      return [{ month: id, parts: Object.fromEntries([...monthRows(p)].map(([k, r]) => [k, r.amount])) }];
    }),
    labels: Object.fromEntries([...bars].flatMap((id) => {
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
 * The three windows over `closed` (closed months, newest first). `today` fixes
 * the calendar year `ytd` means; passed in so the function has no clock.
 */
export function incomeFlows(periods: Period[], closed: string[], today: string): IncomeFlows {
  const byId = new Map(periods.filter((p) => !p.derived).map((p) => [p.id, p]));
  const year = today.slice(0, 4);
  const ytd = closed.filter((id) => id.startsWith(year));
  const trailing = closed.slice(0, 12);
  const none = (what: string): Withheld => ({ withheld: what });

  const windows: IncomeFlows["windows"] = {
    ytd: ytd.length ? windowOf("ytd", ytd, ytd, byId) : none(closed.length ? `no month of ${year} has closed yet` : "no month has closed yet, so there is no month to measure"),
    last: closed.length ? windowOf("last", [closed[0]!], trailing, byId) : none("no month has closed yet, so there is no month to measure"),
    avg: closed.length ? windowOf("avg", trailing, trailing, byId) : none("no month has closed yet, so there is no month to measure"),
  };

  /* THE COLOUR ORDER IS OVER EVERY MONTH ANY WINDOW READS, so picking another
     window repaints no survivor (AGENTS.md § Charts: fixed slots, never cycled). */
  const totals = new Map<string, number>();
  for (const id of new Set([...ytd, ...trailing])) {
    const p = byId.get(id);
    if (!p) continue;
    for (const [key, r] of monthRows(p)) if (r.kind === "stream") totals.set(key, (totals.get(key) ?? 0) + r.amount);
  }
  const order = [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k);
  return { order, windows };
}
