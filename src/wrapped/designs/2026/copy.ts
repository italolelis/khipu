/* ---------------------------------------------------------------------------
   The words the 2026 cards share: month names, day names and lists.

   PLAIN SECOND-PERSON FACTS (proposal § 5, Copy). Every line on a card is a
   template over the snapshot's facts: "You spent the most in August". No
   taglines, no fragments in pairs, no idioms, no shaming words ("just",
   "splurged", "too much").

   DATES ARE WRITTEN OUT, in UTC, whatever the server's zone. A story says "22
   December", not a date in the reader's table format: it is prose, and an ISO
   date in a sentence reads as a log line. UTC because the facts' dates are
   calendar days, and a zone west of Greenwich would turn 1 January into 31
   December.

   THE CUTOFF IS NEVER ONE OF THEM (decision 7). Cards once said "Counted from 1
   January to 22 December" and "the year was wrapped on 22 December", which was
   also false: that is the cutoff, not the day anyone pressed Wrap. A window is
   `windowWords`, and the cutoff is `CUTOFF`, by name.
--------------------------------------------------------------------------- */

const at = (iso: string) => new Date(`${iso}T00:00:00Z`);

/** "2026-02" → "February". */
export const monthName = (month: string) =>
  at(`${month}-01`).toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" });

/** "2026-12-22" → "22 December". */
export const dayMonth = (iso: string) =>
  at(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });

/** "2026-12" → "2026-11-30": the last day of the month. */
export function lastDayOf(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** ["a", "b", "c"] → "a, b and c". */
export function listOf(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** `count(3, "source")` → "3 sources", with the thousands separated. */
export const count = (n: number, noun: string) =>
  `${n.toLocaleString("en-GB")} ${noun}${n === 1 ? "" : "s"}`;

/** A rate as a whole percentage: a story's figure, not a table's. */
export const percent = (n: number) => `${Math.round(n)}%`;

/**
 * The cutoff, named and never dated (proposal decision 7: "the cutoff is stored,
 * not shown"). The story is about the year, not the day it was cut, and a date on
 * a card reads as the day the reader pressed Wrap, which it is not.
 */
export const CUTOFF = "the Wrapped cutoff";

/**
 * The window a card counts, in words: "from 1 January to the Wrapped cutoff", or
 * "from 1 January to the end of November" when the cutoff's month is not counted
 * (left out because a monthly total claims it, or a cutoff on a month's last day).
 * A month's end is not the day of the cut, so it may be named.
 */
export function windowWords(window: { from: string; wholeMonths: string[]; partialMonth: string | null }): string {
  const last = window.wholeMonths.at(-1);
  return `from ${dayMonth(window.from)} to ${window.partialMonth || !last ? CUTOFF : `the end of ${monthName(last)}`}`;
}

/** The last day the story counts: the cutoff, or the end of the last whole month when the partial month was left out. */
export function lastCounted(window: { through: string; wholeMonths: string[]; partialMonth: string | null }): string | null {
  if (window.partialMonth) return window.through;
  const last = window.wholeMonths.at(-1);
  return last ? lastDayOf(last) : null;
}

/* --- #157 --- */
const REGIONS = new Intl.DisplayNames(["en-GB"], { type: "region" });

/** "ES" → "Spain"; a code the runtime cannot name stays a code rather than vanishing. */
export function countryName(code: string): string {
  try {
    return REGIONS.of(code) ?? code;
  } catch {
    return code;
  }
}
/* --- end #157 --- */
/* --- #156 --- */
/**
 * A return to one decimal, signed: "+3.2%", "−3.4%", "0.0%".
 *
 * ONE DECIMAL, NOT `percent`'s whole number: a month's return is usually a few
 * percent, and rounding 0.4% and -0.4% both to "0%" would draw two cords of
 * different direction under the same figure. The sign is a true minus (U+2212),
 * and rounding happens BEFORE the sign is chosen, so -0.04 reads "0.0%", never "−0.0%".
 */
export function signedPercent(n: number): string {
  const r = Math.round(n * 10) / 10;
  return `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r).toFixed(1)}%`;
}
/* --- end #156 --- */
/* --- #155 --- */
const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

/** 3 → "three": a small count in a sentence reads as a word. Above ten, digits. */
export const numberWord = (n: number) => WORDS[n] ?? n.toLocaleString("en-GB");
/* --- end #155 --- */

/* --- review fixes --- */
/**
 * The intro's sentence for transactions no amount could include, or null when there
 * are none: "3 transactions are in a currency with no exchange rate on their day, so
 * every amount leaves them out."
 */
export function unconvertedLine(n: number | undefined): string | null {
  if (!n) return null;
  return n === 1
    ? "1 transaction is in a currency with no exchange rate on its day, so every amount leaves it out."
    : `${count(n, "transaction")} are in a currency with no exchange rate on their day, so every amount leaves them out.`;
}
/* --- end review fixes --- */
