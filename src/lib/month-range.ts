/* ---------------------------------------------------------------------------
   A RANGE OF MONTHS A CALLER ASKS FOR, `YYYY-MM` to `YYYY-MM`, both included.

   ONE CAP AND ONE CHECK. The cap was written twice, as the API handler's limit on
   `/cashflow-months` and as how far back the money flow reads, and only the first
   was ever enforced: a longer `/money-flow` range was quietly cut to what is
   reachable. The Operations call `monthRange`, so every caller gets the refusal.

   A LINK IS NOT A CALLER. The Overview's own `?from=&to=` goes through `parseChoice`
   (`overview-period.ts`), where anything unreadable is the default window: a person
   who edits a URL is better served by a page than by an error.
--------------------------------------------------------------------------- */

/** Three years: the longest range a read takes, and how many months back the money flow reaches. */
export const MAX_RANGE_MONTHS = 36;

export type MonthRange = { from: string; to: string };

/** The range is one no read takes. `api/dispatch.ts` answers 400: the request is wrong, whatever the data holds. */
export class InvalidMonthRange extends Error {}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const monthNumber = (id: string) => Number(id.slice(0, 4)) * 12 + Number(id.slice(5)) - 1;

/** The range two optional months name, or undefined when neither is given. Half a range is not guessed at. */
export function monthRange(from: string | undefined, to: string | undefined): MonthRange | undefined {
  if (from === undefined && to === undefined) return undefined;
  if (from === undefined || to === undefined) {
    throw new InvalidMonthRange("Give `from` and `to` together, or neither.");
  }
  if (!MONTH.test(from) || !MONTH.test(to)) throw new InvalidMonthRange("`from` and `to` are months, as YYYY-MM.");
  if (from > to) throw new InvalidMonthRange("`from` is after `to`.");
  if (monthNumber(to) - monthNumber(from) >= MAX_RANGE_MONTHS) {
    throw new InvalidMonthRange(`A range covers at most ${MAX_RANGE_MONTHS} months.`);
  }
  return { from, to };
}
