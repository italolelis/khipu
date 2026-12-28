import { totalsOfMonths } from "@/lib/baseline";
import { monthLabel } from "@/lib/format";
import { MAX_RANGE_MONTHS } from "@/lib/month-range";
import { topDayToDay, yearFlow, type OverviewMonth } from "@/lib/overview-charts";
import { incomeFor, type IncomeView } from "@/lib/income-flow";
import type { Period } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   THE OVERVIEW'S TIMEFRAME — which closed months its money flow reads. Pure,
   and free of the database, so the picker in the browser can resolve a range
   and sum it without asking the server.

   ASKED FOR BY THE OWNER, after MyCFO's "This Year" picker and then a picker of
   presets beside a calendar. The score does NOT follow it, and that is the
   design rather than a gap: the score is one fixed reading of the household,
   and a number that changed with a dropdown would be several scores wearing one
   name. What follows the window is what looks back — the money-flow tiles, the
   month-by-month chart and where day-to-day money went.

   MONTHS, NOT DAYS. Every figure here is built from closed months, so the
   presets are calendar months, quarters and years and the custom range is a
   range of months. "This week" would need day-level totals the overview does
   not read, and a week's money flow is mostly noise: income lands once a month.

   CLOSED MONTHS ONLY, the months `lib/baseline.ts` calls closed: a running
   month, or one a broken bank left short, would read as a change in the
   finances. A calendar window counts the closed months inside it and NAMES the
   ended ones still open (`open`), so "this year" in October reads Jan–Aug with
   September said aloud, rather than quietly shrinking. A history that starts in
   March makes "last year" ten months, never twelve with two invented.

   THE DEFAULT IS THE SCORE'S OWN YEAR, passed in rather than recounted, so the
   page opens with tiles that agree with the points beside them exactly.
--------------------------------------------------------------------------- */

export const PRESET_LABEL = {
  "this-quarter": "This quarter",
  "this-year": "This year",
  "last-month": "Last month",
  "last-quarter": "Last quarter",
  "last-year": "Last year",
  "3m": "Last 3 months",
  "6m": "Last 6 months",
  "12m": "Last 12 months",
} as const;
export type PresetKey = keyof typeof PRESET_LABEL;

/** The picker's three groups: the current calendar span, the previous one, and counted back. */
export const PRESET_GROUPS: PresetKey[][] = [
  ["this-quarter", "this-year"], ["last-month", "last-quarter", "last-year"], ["3m", "6m", "12m"],
];

/** A preset, or a range of months (`YYYY-MM`, inclusive). */
export type PeriodChoice = { preset: PresetKey } | { from: string; to: string };
export const DEFAULT_CHOICE: PeriodChoice = { preset: "12m" };

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The choice in a link. Anything unreadable is the default, never an error. */
export function parseChoice(q: Record<string, string | string[] | undefined>): PeriodChoice {
  const from = one(q.from), to = one(q.to), period = one(q.period);
  if (from && to && MONTH.test(from) && MONTH.test(to)) return from <= to ? { from, to } : { from: to, to: from };
  if (period && period in PRESET_LABEL) return { preset: period as PresetKey };
  return DEFAULT_CHOICE;
}

/** The choice as query parameters. The default writes none, so its link is the bare page. */
export function choiceQuery(c: PeriodChoice): Record<string, string> {
  if ("from" in c) return { from: c.from, to: c.to };
  return c.preset === "12m" ? {} : { period: c.preset };
}

/** "Jun–Aug 2026", or "Sep 2025–Aug 2026" across a year, or "Aug 2026" alone. Any order. */
export function spanOf(months: string[]): string {
  const sorted = [...months].sort();
  const oldest = sorted[0]!, newest = sorted.at(-1)!;
  if (newest === oldest) return monthLabel(newest);
  const sameYear = newest.slice(0, 4) === oldest.slice(0, 4);
  return `${sameYear ? monthLabel(oldest).split(" ")[0] : monthLabel(oldest)}–${monthLabel(newest)}`;
}

/** The window as words, for "Here's where your money went over …": "the last 12 months", "this year", "May–Jun 2026". */
export function phraseOf(c: PeriodChoice): string {
  if ("from" in c) return spanOf([c.from, c.to]);
  const label = PRESET_LABEL[c.preset];
  return /^Last \d+ months$/.test(label) ? `the ${label.toLowerCase()}` : label.toLowerCase();
}

/** Every month from `from` to `to`, inclusive, oldest first. */
function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, mo] = from.split("-").map(Number) as [number, number];
  for (let id = from; id <= to; id = `${y}-${String(mo).padStart(2, "0")}`) {
    out.push(id);
    mo++; if (mo > 12) { mo = 1; y++; }
  }
  return out;
}

const addMonths = (id: string, n: number) => {
  const [y, mo] = id.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};

export type Resolved = (
  /** `ids` newest first; `open` the months the window covers that have ended and are not closed. */
  | { ids: string[]; span: string; open: string[] }
  /** `withheld` is the sentence; `short` is the same reason in a few words, for a list of presets. */
  | { withheld: string; short: string }
) & {
  /** Months a custom range names from before what was read, oldest first. Absent when there are none. */
  beyond?: string[];
};

/**
 * The closed months a choice covers.
 *
 * `closed` is every closed month on record, newest first; `today` is passed so
 * the function has no clock; `scoreYear` is the score's own months, which the
 * default window takes whole.
 *
 * `reachFrom` is the oldest month that was read, given ONLY when older ones were left
 * unread. A range that starts before it is told so: nothing was looked up there, so
 * "nothing is recorded" would be a claim about records nobody read.
 */
export function resolveChoice(
  c: PeriodChoice, closed: string[], today: string, scoreYear: string[], reachFrom?: string,
): Resolved {
  if (closed.length === 0) {
    return { withheld: "no month has closed yet, so there is no month to measure", short: "nothing closed yet" };
  }
  const thisMonth = today.slice(0, 7);
  const lastMonth = addMonths(thisMonth, -1);
  const newestClosed = closed[0]!;

  const rolling = (n: number): Resolved => {
    const ids = n === 12 && scoreYear.length ? scoreYear : closed.slice(0, n);
    return { ids, span: spanOf(ids), open: [] };
  };
  /* A CALENDAR SPAN: its ended months, the closed ones counted and the rest
     named. The running month is not "open", it is simply not over. */
  const calendar = (from: string, to: string, name: string): Resolved => {
    const ended = monthsBetween(from, to < lastMonth ? to : lastMonth);
    if (ended.length === 0) return { withheld: `no month of ${name} has ended yet`, short: "not over yet" };
    const have = new Set(closed);
    const ids = ended.filter((id) => have.has(id)).reverse();
    const open = ended.filter((id) => id > newestClosed);
    /* A RANGE ONLY: no preset goes back further than two years. */
    const cut = "from" in c && reachFrom ? ended.filter((id) => id < reachFrom) : [];
    const beyond = cut.length ? { beyond: cut } : {};
    if (ids.length) return { ids, span: spanOf(ids), open, ...beyond };
    if (cut.length && !open.length) {
      const rest = ended.slice(cut.length);
      return {
        withheld: `${spanOf(cut)} is out of reach: only the latest ${MAX_RANGE_MONTHS} months are read, from ${monthLabel(reachFrom!)} on`
          + (rest.length ? `, and nothing is recorded for ${spanOf(rest)}` : ""),
        short: "out of reach", ...beyond,
      };
    }
    return open.length
      ? {
          withheld: `${spanOf(open)} ${open.length === 1 ? "is" : "are"} not closed yet — a source has not synced past ${open.length === 1 ? "it" : "them"}`,
          short: `${spanOf(open)} not closed yet`, ...beyond,
        }
      : { withheld: `nothing is recorded for ${spanOf(ended)}`, short: "nothing recorded" };
  };

  if ("from" in c) return calendar(c.from, c.to, spanOf([c.from, c.to]));
  const y = Number(thisMonth.slice(0, 4));
  const qStart = (id: string) => {
    const [yy, mo] = id.split("-").map(Number) as [number, number];
    return `${yy}-${String(Math.floor((mo - 1) / 3) * 3 + 1).padStart(2, "0")}`;
  };
  switch (c.preset) {
    case "3m": return rolling(3);
    case "6m": return rolling(6);
    case "12m": return rolling(12);
    case "this-year": return calendar(`${y}-01`, thisMonth, String(y));
    case "this-quarter": return calendar(qStart(thisMonth), thisMonth, "this quarter");
    case "last-month": return calendar(lastMonth, lastMonth, monthLabel(lastMonth));
    case "last-quarter": {
      const start = addMonths(qStart(thisMonth), -3);
      return calendar(start, addMonths(start, 2), "last quarter");
    }
    case "last-year": return calendar(`${y - 1}-01`, `${y - 1}-12`, String(y - 1));
  }
}

/* The window's totals are the score's own definition (`lib/baseline.ts`). */
export { totalsOfMonths };

/** What the overview draws for a window: the tiles' totals and the two charts that look back. */
export function viewOf(months: OverviewMonth[], ids: string[]) {
  const wanted = new Set(ids);
  return {
    year: totalsOfMonths(months.filter((m) => wanted.has(m.month))),
    flow: yearFlow(months, ids),
    dayToDay: topDayToDay(months, ids, 8),
  };
}

/** One timeframe as the overview draws it: the choice, its months, its sums, and the picker's calendar. */
export type MoneyFlowWindow = {
  choice: PeriodChoice;
  /** The months the choice covers, or why it covers none. */
  resolved: Resolved;
  /**
   * The window's totals and its two charts. An empty window sums to nothing, so
   * this always exists; whether it is DRAWN is `resolved`'s answer, which carries
   * the reason when it is not.
   */
  view: ReturnType<typeof viewOf>;
  /** What each preset covers today — its span, or why it covers nothing — for the picker's list. */
  presets: Record<PresetKey, string>;
  /** Every closed month on record within reach, newest first: the months a range may hold. */
  closed: string[];
  /** The window is the score's own year, so the tiles and its Monthly flow points agree. */
  scoreWindow: boolean;
  /** Where the money came from, over these same months: the income card reads the page's timeframe, not one of its own. */
  income: IncomeView;
};

/**
 * A window, assembled from closed months already reduced (`monthOf`). Pure: the
 * server's read (`lib/money-flow-read.ts`) and the tests build it the same way.
 */
export function windowOf(
  choice: PeriodChoice, months: OverviewMonth[], today: string, scoreYear: string[],
  /** The rollup's months WITH their income streams, for the income card. Without them it has no streams to name. */
  periods: Period[] = [],
  /** The oldest month read, when older ones were not (`resolveChoice`). */
  reachFrom?: string,
): MoneyFlowWindow {
  const closed = months.map((m) => m.month);
  const resolve = (c: PeriodChoice) => resolveChoice(c, closed, today, scoreYear, reachFrom);
  const resolved = resolve(choice);
  return {
    choice,
    resolved,
    view: viewOf(months, "ids" in resolved ? resolved.ids : []),
    presets: Object.fromEntries(PRESET_GROUPS.flat().map((k) => {
      const r = resolve({ preset: k });
      return [k, "ids" in r ? r.span : r.short];
    })) as Record<PresetKey, string>,
    closed,
    scoreWindow: "preset" in choice && choice.preset === "12m",
    income: incomeFor(periods, closed, "ids" in resolved ? resolved.ids : []),
  };
}
