/* ---------------------------------------------------------------------------
   THE WRAPPED CUTOFF (#152, ADR-0042, docs/research/wrapped-proposal.md § 3).

   ONE DATE FOR THE WHOLE INSTANCE, `KHIPU_WRAPPED_CUTOFF=MM-DD`, default `12-22`.
   The owner sets when Wrapped arrives, not the code, and every reader on the
   instance gets the same window, so a household compares like with like.

   ALWAYS "WRAPPED CUTOFF", NEVER BARE "CUTOFF". ADR-0040 already uses "cutoff" for
   `users.sessions_valid_after`, and a grep for one must not find the other.

   AN INVALID VALUE THROWS, NAMING THE VARIABLE. Falling back to the default on a
   typo would move the date for every reader with nothing to say so; the throw is
   raised at start-up by `src/instrumentation.ts`, before a request is served.

   THE WINDOW IS 1 JANUARY TO THE WRAPPED CUTOFF, INCLUSIVE, BY TRANSACTION DATE.
   A year OPENS the day after its cutoff: on the cutoff day itself the window is
   still filling, and a story wrapped that morning would leave the day out. Before
   it opens the year does not exist to a reader (404), which is the surprise the
   proposal asks for. A year never closes: a reader on holiday wraps in January.
--------------------------------------------------------------------------- */

export const WRAPPED_CUTOFF_VARIABLE = "KHIPU_WRAPPED_CUTOFF";

/** The default Wrapped cutoff: before the holidays, so the story arrives before the year ends. */
export const DEFAULT_WRAPPED_CUTOFF = "12-22";

/**
 * The first year with a story. Earlier years are only a comparison baseline
 * (proposal § 2, decision 8): 2025 is still "last year" to 2026.
 */
export const FIRST_WRAPPED_YEAR = 2026;

export type WrappedCutoff = { month: number; day: number; text: string };

/* A day that exists in EVERY year, so a cutoff never moves between leap and common
   years. 29 February is refused for that reason, not because it is never valid. */
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function parseWrappedCutoff(raw: string | undefined): WrappedCutoff {
  const text = raw === undefined || raw === "" ? DEFAULT_WRAPPED_CUTOFF : raw;
  const m = /^(\d{2})-(\d{2})$/.exec(text);
  const month = m ? Number(m[1]) : NaN;
  const day = m ? Number(m[2]) : NaN;
  if (!m || month < 1 || month > 12 || day < 1 || day > DAYS_IN_MONTH[month - 1]!) {
    throw new Error(
      `${WRAPPED_CUTOFF_VARIABLE} must be a day of the year as MM-DD, such as ${DEFAULT_WRAPPED_CUTOFF}; `
      + `got ${JSON.stringify(raw)}. 29 February is refused because it does not exist every year.`,
    );
  }
  return { month, day, text };
}

/** The instance's Wrapped cutoff, from the environment. Throws on an invalid value. */
export function wrappedCutoff(): WrappedCutoff {
  return parseWrappedCutoff(process.env[WRAPPED_CUTOFF_VARIABLE]);
}

/** The year's window, inclusive at both ends, as ISO dates. */
export function wrappedWindow(year: number, cutoff: WrappedCutoff): { from: string; through: string } {
  return { from: `${year}-01-01`, through: `${year}-${cutoff.text}` };
}

/** Whether a reader may open or wrap `year` on `today`: from the day after its cutoff, and never before 2026. */
export function isWrappable(year: number, today: string, cutoff: WrappedCutoff): boolean {
  return Number.isInteger(year) && year >= FIRST_WRAPPED_YEAR && today > wrappedWindow(year, cutoff).through;
}
