import { formatDate } from "@/lib/format";
import type { DateFormat } from "@/lib/preferences";

/* ---------------------------------------------------------------------------
   ONE DEFINITION OF "HOW FAR BACK", for every chart in Portfolio.

   Three charts each carried their own table of ranges, with the same word
   meaning different spans. The keys, labels, axis style and prose live here so
   a range cannot be renamed in one chart and not another. No React and no
   icons: pure modules (a returns window, a feed's range table) import this
   without pulling a component tree. The icons are in
   `components/portfolio/time-range-options.tsx`.

   EVERY PER-KEY MAP IS `Record<RangeKey, …>`, so a fifth key that misses a map
   fails `tsc` instead of rendering a button with no label.

   A DATE AXIS IS THE READER'S LOCAL DAY. A bar at 23:30 UTC on 1 March is
   2 March in Auckland. Slicing the UTC ISO string would print the wrong day,
   and `toLocaleString` would print the reader's locale rather than the date
   format they chose in Settings. So the timestamp becomes its local
   YYYY-MM-DD first, then goes through `formatDate`.
--------------------------------------------------------------------------- */

export const RANGE_KEYS = ["day", "week", "month", "year"] as const;
export type RangeKey = (typeof RANGE_KEYS)[number];

export const RANGE_LABEL: Record<RangeKey, string> = {
  day: "Day", week: "Week", month: "Month", year: "Year",
};

export type AxisStyle = "clock" | "dayAndTime" | "date";

/** Day reads as a clock, a week as day and time, a month or a year as dates. */
export const RANGE_AXIS: Record<RangeKey, AxisStyle> = {
  day: "clock", week: "dayAndTime", month: "date", year: "date",
};

/** What Today's change is measured from. A day's change is from yesterday's close. */
export const TODAY_SINCE: Record<RangeKey, string> = {
  day: "the previous close",
  week: "the close before the range",
  month: "the close before the range",
  year: "the close before the range",
};

/** What Crypto's waiting message calls the span: "waiting for BTC to send the week". */
export const CRYPTO_WAITING: Record<RangeKey, string> = {
  day: "the day", week: "the week", month: "the month", year: "the year",
};

/** What Returns' comparison calls the window: "ahead of the index by 3% over one week". "All" is Returns' own and lives in `returns-window.ts`. */
export const RETURNS_SCOPE: Record<RangeKey, string> = {
  day: "one day", week: "one week", month: "one month", year: "one year",
};

/** The reader's own clock. Rendered only after a fetch, so never during hydration. */
export function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function dayAndTime(iso: string): string {
  return new Date(iso).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The reader's local calendar day, as YYYY-MM-DD. */
function localDay(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function axisTick(style: AxisStyle, t: string, dateFormat: DateFormat): string {
  switch (style) {
    case "clock": return clock(t);
    case "dayAndTime": return dayAndTime(t);
    case "date": return formatDate(localDay(t), dateFormat);
  }
}
