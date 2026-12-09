/* ---------------------------------------------------------------------------
   When a holding period runs out.

   ONE RULE, FOR EVERY ASSET, AND THERE WERE TWO. A coin's period was computed in
   `lots.ts` and a property's in `lib/property`, both from the same statute, and
   they disagreed: one used the anniversary and the other the day after it. Same
   law, same reader, two dates — and the property one was wrong, on the more
   consequential figure, because ten years of a flat is a larger sum than a year
   of a coin. A second implementation of a legal rule is a second thing to get
   right, and this one had already been got wrong once.

   THE COUNTING RULE, WHICH IS NOT OBVIOUS AND IS NOT "PLUS A YEAR".
   §187(1) BGB does not count the day of the event that starts the period.
   §188(2) ends it at the end of the day that CORRESPONDS to that day.
   §188(3) ends it on the last day of the month where no such day exists.

   So a contract on 28 May 2026 with a ten-year period is still INSIDE it on 28
   May 2036 — a sale that day is within §23 EStG — and outside from the 29th. US
   law lands the same way for its own reasons: §1222 wants MORE than a year, and
   Pub 550 counts from the day after acquisition through the day of disposal.

   TAKING THE DAY AFTER FIRST AND THEN ADDING THE YEARS is what makes §188(3)
   fall out of the calendar instead of needing a branch. 29 February 2024 plus a
   year has no date; its period ends at the end of 28 February 2025 and it passes
   on 1 March. Add the day first — 1 March 2024 — then the year, and the calendar
   gives 1 March 2025 by itself. Adding the day afterwards would give 2 March.
   31 January gives 1 February; 31 December gives the following 1 January.

   NO CLOCK IS READ HERE. `daysUntil` takes both dates. Every interesting case in
   a holding period is a boundary and a function that reads the date cannot be
   tested at one, so the caller supplies it — once, on the server, where one
   answer serves the whole render.
--------------------------------------------------------------------------- */

const DAY = 86_400_000;

/**
 * A plain `YYYY-MM-DD` as UTC midnight, or NaN when it is not one.
 *
 * THE TEMPLATE IS THE GUARD FOR MOST OF IT. Appending `T00:00:00Z` forces the
 * strict ISO path, so "2026-1-5", "01/04/2024", "2026-13-01" and "not-a-date"
 * all arrive as NaN and none of them can become a plausible wrong day.
 *
 * IT DOES NOT CATCH AN OUT-OF-RANGE DAY, and this comment used to claim it did.
 * `2026-02-31` is syntactically valid ISO — the format allows DD up to 31 — so
 * V8 parses it and ROLLS IT FORWARD to 2026-03-03. Measured, not reasoned:
 * `Date.parse("2026-02-31T00:00:00Z")` is finite. The two callers below take a
 * date that was already validated on entry, so nothing is wrong today; anything
 * validating raw input needs `isIsoDate`, which adds the round-trip.
 *
 * THREE GUARDS WERE WRITTEN HERE AND ALL THREE REMOVED, because none could be
 * made to fail: a shape regex, a round-trip comparison, and a finiteness check
 * repeating the one both callers already do. Nothing survives the parse for them
 * to catch. A line that cannot fail is a comment wearing a guard's clothes — and
 * the round-trip was worse than useless, throwing a RangeError on exactly the
 * values it was meant to reject. What remains is one expression, so there is one
 * definition of "a day" and both callers still check what it returns.
 */
const parseDay = (iso: string): number => Date.parse(`${iso}T00:00:00Z`);

/**
 * Whether a string is a real calendar day in `YYYY-MM-DD`.
 *
 * THE ROUND-TRIP IS THE HALF THE PARSE CANNOT DO, per the note above: 2026-02-31
 * parses happily and comes back as 2026-03-03, so the check is that the date
 * spells itself the same way again. Without it a reader typing a day that does
 * not exist gets a grant dated three days later and nothing says so.
 *
 * EXPORTED FROM HERE BECAUSE THE PARSE IS ALREADY HERE. A second definition of
 * "a day" is how two forms end up disagreeing about the same string.
 * `lib/property` predates this and carries its own copy of exactly this pair;
 * left alone rather than swept into an unrelated ticket, but a THIRD copy is the
 * point at which to move property onto this one instead.
 */
export function isIsoDate(v: string): boolean {
  const t = parseDay(v);
  if (!Number.isFinite(t)) return false;
  return new Date(t).toISOString().slice(0, 10) === v;
}

/**
 * Add whole months, keeping the day where the month is long enough and clamping
 * where it is not.
 *
 * The 31st of January plus one month is the 28th of February, not the 3rd of
 * March. `setUTCMonth` overflows into the next month by default, which turns a
 * subscription billed on the 31st into one billed on the 2nd and then drifts it
 * further every February — and would put a vesting tranche in the wrong month
 * for the rest of a four-year schedule.
 *
 * HERE BECAUSE THERE WERE ALREADY TWO OF IT. `property/schedule.ts` and
 * `subscriptions/cadence.ts` each carried this function, character-for-character
 * the same algorithm with the same comment about the 31st of January, and
 * vesting needed a third. Two copies is a coincidence; three is a decision, and
 * the note on `isIsoDate` further down already said this was the moment.
 *
 * THIS MODULE IS NOT YET THE ONLY HOME FOR CALENDAR ARITHMETIC, and claiming so
 * would be untrue: `today`, `addDays`, `daysBetween` and `toUtc` are still in
 * `subscriptions/cadence.ts`, and `lib/property` still has its own `isIsoDate`.
 * What moved is what was about to be duplicated a third time.
 */
export function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0))
    .getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

/**
 * A date moved by whole days, `YYYY-MM-DD`; NaN-safe by returning the input
 * unchanged when it is not a readable date. Year-end findings use it for "the
 * day before a period passes", where adding hours would drift across a clock
 * change and this does not: it is UTC days on a plain date.
 */
export function addDays(iso: string, days: number): string {
  const start = parseDay(iso);
  if (!Number.isFinite(start)) return iso;
  return new Date(start + days * DAY).toISOString().slice(0, 10);
}

/**
 * The first day on which a period that started on `from` has passed.
 *
 * Undefined when `from` is not a readable date — a property with no contract
 * date must produce no milestone at all, which the caller shows as silence
 * rather than as a milestone it cannot date.
 */
export function periodPassesOn(from: string, years: number): string | undefined {
  const start = parseDay(from);
  if (!Number.isFinite(start)) return undefined;
  const d = new Date(start + DAY);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d.toISOString().slice(0, 10);
}

/**
 * Days from `asOf` to `date`. Negative once the date is behind.
 *
 * SIGNED, DELIBERATELY. A property milestone shows a countdown, and a countdown
 * clamped at zero cannot say how long ago something happened. A lot's AGE is
 * clamped instead, because a negative age is always bad data rather than a fact.
 */
export function daysUntil(date: string, asOf: string): number {
  const a = parseDay(asOf), b = parseDay(date);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / DAY);
}
