/* ---------------------------------------------------------------------------
   SPENT, DAY BY DAY (#223): a month's running total, and a typical month's.

   THE LAST POINT MUST BE THE MONTH'S SPENT, so this repeats the rollup's
   arithmetic over the same lines rather than summing rows by date: a Source an
   aggregate covers is left out; a (Source, category, bucket) group whose month
   nets to nothing or less is left out of EVERY day, as `monthly-spend.sql`'s
   `HAVING` leaves it out of the month; and each category line's running total is
   rounded on its own before the lines are added. A plain cumulative sum of rows
   ends a few cents, or a whole refunded category, away from the figure beside it.

   The group is judged over the whole month, rows dated after today included, and
   the curve is cut at today afterwards: that is what the month's Spent does.

   A REFUND MAKES THE LINE GO DOWN. That happened, so nothing is clamped.

   PURE. The rows, the rates and the rollup's periods are handed in.
--------------------------------------------------------------------------- */
import type { WindowSpendLine } from "@/domain/store";
import { median } from "@/lib/baseline";
import { convert, type FxRates } from "@/lib/money/currency";
import { NET_SALES_LINE } from "@/lib/net-sales";
import type { Period } from "@/lib/schema";
import { round2 } from "@/lib/utils";

export type DailySpent = {
  series: { days: Array<{ date: string; spent: number }> } | { withheld: string };
  typical: { days: Array<{ day: number; spent: number }> } | { withheld: string };
};

/** Running totals by day of month, index 0 being the 1st, over the whole month. */
type Curve = { fixed: number[]; variable: number[] };

const NOT_STARTED = "this month has not started";
const SUMMARY = "this month is a summary worked out from other months, not a record of days";
const TYPED = "this month's spending was typed in from a statement as monthly totals, so it has no dates";
const NONE_CLOSED = "no month has closed yet, so there is no typical month";

/* The rollup keeps any group summing above zero, however small. The margin only
   drops the float residue of a group refunded in full. */
const RESIDUE = 1e-9;

const daysIn = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();

/* A typed INVEST line leaves Spent datable: it is no part of Spent. */
const undatable = (p: Period) => p.lines.some((l) => l.reconstructed && l.bucket !== "invest");

/** Why `period` has no days to draw, if it has none. */
export function seriesWithheld(period: Period, today: string): string | undefined {
  if (period.id > today.slice(0, 7)) return NOT_STARTED;
  if (period.derived) return SUMMARY;
  return undatable(period) ? TYPED : undefined;
}

/** Why a typical month cannot be drawn over the baseline's months, if it cannot. */
function typicalWithheld(months: Period[]): string | undefined {
  if (!months.length) return NONE_CLOSED;
  const typed = months.filter(undatable).map((p) => p.label);
  return typed.length
    ? `a typical month is made of the last closed months, and ${typed.join(" and ")} ${typed.length === 1 ? "was" : "were"} typed in as monthly totals, so it has no dates`
    : undefined;
}

function curveOf(period: Period, rows: WindowSpendLine[], base: string, rates: FxRates): Curve {
  const covered = new Set(period.covers);
  const groups = new Map<string, { sum: number; rows: Array<{ row: WindowSpendLine; amount: number }> }>();
  for (const row of rows) {
    if (!row.date.startsWith(period.id) || covered.has(row.institution)) continue;
    /* The rollup takes this name for its own trade line and adds no row under it. */
    if (row.category === NET_SALES_LINE) continue;
    /* A row with no rate is in no figure; the month's coverage note counts it. */
    const amount = convert(row.spent, row.currency, base, row.date, rates);
    if (amount === null) continue;
    const key = JSON.stringify([row.institution, row.categoryId, row.category, row.bucket]);
    const group = groups.get(key) ?? { sum: 0, rows: [] };
    groups.set(key, group);
    group.sum += amount;
    group.rows.push({ row, amount });
  }

  /* One line per category, across Sources, keyed and bucketed as the rollup's own. */
  const length = daysIn(period.id);
  const buckets = new Map(period.lines.map((l) => [l.categoryId ?? l.category, l.bucket]));
  const lines = new Map<string, { bucket: string; perDay: number[] }>();
  for (const group of groups.values()) {
    if (group.sum <= RESIDUE) continue;
    for (const { row, amount } of group.rows) {
      const key = row.categoryId ?? row.category;
      const line = lines.get(key)
        ?? { bucket: buckets.get(key) ?? row.bucket, perDay: new Array<number>(length).fill(0) };
      lines.set(key, line);
      /* A date past the month's end (2026-02-30) is in the month, so on its last day. */
      line.perDay[Math.min(Number(row.date.slice(8, 10)), length) - 1]! += amount;
    }
  }

  const curve: Curve = { fixed: new Array<number>(length).fill(0), variable: new Array<number>(length).fill(0) };
  for (const { bucket, perDay } of lines.values()) {
    if (bucket === "invest") continue;
    const into = curve[bucket as keyof Curve];
    let running = 0;
    for (let i = 0; i < length; i++) {
      running += perDay[i]!;
      into[i]! += round2(running);
    }
  }
  return curve;
}

/**
 * `period`'s Spent to each day, and a typical month's on the same days.
 *
 * TYPICAL IS `baseline()`'s: the median per bucket of its closed months, so the
 * last day is its typical Fixed plus typical Day-to-day. A shorter month holds
 * its end value; on this month's last day every baseline month counts whole, or
 * a 28-day month would be compared with 28 days of a 31-day one.
 */
export function dailySpent({ period, baselineMonths, rows, base, rates, today }: {
  period: Period;
  /** The months `baseline()` made its typical month of. */
  baselineMonths: Period[];
  /** Spending lines covering `period` and `baselineMonths`; other months are ignored. */
  rows: WindowSpendLine[];
  base: string;
  rates: FxRates;
  today: string;
}): DailySpent {
  const none = seriesWithheld(period, today);
  if (none) return { series: { withheld: none }, typical: { withheld: none } };

  const length = daysIn(period.id);
  const curve = curveOf(period, rows, base, rates);
  const last = period.id === today.slice(0, 7) ? Number(today.slice(8, 10)) : length;
  const series = {
    days: Array.from({ length: last }, (_, i) => ({
      date: `${period.id}-${String(i + 1).padStart(2, "0")}`,
      spent: round2(curve.fixed[i]! + curve.variable[i]!),
    })),
  };

  const why = typicalWithheld(baselineMonths);
  if (why) return { series, typical: { withheld: why } };
  const curves = baselineMonths.map((p) => curveOf(p, rows, base, rates));
  const at = (bucket: keyof Curve, i: number) => median(curves.map((c) => {
    const end = c[bucket].length - 1;
    return c[bucket][i === length - 1 ? end : Math.min(i, end)]!;
  }));
  return {
    series,
    typical: {
      days: Array.from({ length }, (_, i) => ({ day: i + 1, spent: round2(at("fixed", i) + at("variable", i)) })),
    },
  };
}

/**
 * Day-to-day spending alone, as a running total to each day, for the Overview's pace.
 *
 * DAY-TO-DAY AND NOT SPENT, because that is what `monthPace` projects: rent on the 1st
 * would put the line over a typical month before the reader had bought anything. The
 * last point is the month's Day-to-day, by the same arithmetic as `dailySpent`.
 * Undefined where there are no days to draw (`seriesWithheld`).
 */
export function dayToDayByDay({ period, rows, base, rates, today }: {
  period: Period; rows: WindowSpendLine[]; base: string; rates: FxRates; today: string;
}): number[] | undefined {
  if (seriesWithheld(period, today)) return undefined;
  const { variable } = curveOf(period, rows, base, rates);
  const last = period.id === today.slice(0, 7) ? Number(today.slice(8, 10)) : variable.length;
  return variable.slice(0, last).map(round2);
}
