/* ---------------------------------------------------------------------------
   WHICH MONTH CASHFLOW OPENS ON, AND THE ONE LINE OF PACE FOR THE MONTH STILL
   RUNNING (ADR-0038).

   THE PAGE USED TO OPEN ON THE NEWEST MONTH, which on the 3rd is three days of
   spending read as a month: a savings rate of nothing, in red, every time the
   calendar turned. It now opens on the last CLOSED month (GLOSSARY.md § Closed
   month), the one definition the overview, the findings engine and Net worth
   already measure against. `closedThrough` is `baseline()`'s own answer, passed
   in, so this file defines nothing about what closed means and cannot drift from
   the places that do. A second definition here would be the bug.

   THE MONTH IN PROGRESS STAYS REACHABLE, never hidden: `?month=` names it, and
   the pace line links to it. It is a line and not a card because it is a forecast
   of a month that has not happened, and a forecast the size of a figure is how
   the page came to open on the wrong thing in the first place.

   PURE: it takes `today` and plain numbers, so a test owns the clock.
--------------------------------------------------------------------------- */

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Whether a month comes after the last Closed one (`closedThrough`, `baseline()`'s answer).
 *
 * THE ONE QUESTION "IS THIS MONTH SHORT?" IS ASKED OF, on this page: the picker's marker and
 * the coverage note's warning both read it. They read the rollup's `coverage` first, which is
 * "partial" for every month with no hand-built aggregate behind it, so on a reader who imports
 * the last Closed month was marked partial and warned about. With no Closed month at all,
 * none is closed. An id that is not a month has no place on the calendar and is not marked.
 */
export function notClosed(id: string, closedThrough: string | undefined): boolean {
  return MONTH.test(id) && (closedThrough === undefined || id > closedThrough);
}

/**
 * The month the page is about: the one the URL names when it exists, else the last
 * closed month, else the newest there is.
 *
 * `ids` NEWEST FIRST, as `monthIndex` returns them. A NAMED MONTH THAT DOES NOT
 * EXIST FALLS BACK TO THE CLOSED ONE, not to `ids[0]`: the old clamp landed a
 * hand-edited link on the newest month, which on most days is the partial one
 * this page now refuses to open on.
 *
 * A closed month with no row of its own (an account that started mid-year leaves
 * quiet months with no transactions) falls to the newest month that has one,
 * which is still no newer than what is closed, because `ids` is ordered.
 */
export function pickMonth(
  ids: string[], asked: string | undefined, closedThrough: string | undefined,
): string | undefined {
  if (asked && MONTH.test(asked) && ids.includes(asked)) return asked;
  if (closedThrough) {
    const closed = ids.find((id) => id <= closedThrough);
    if (closed) return closed;
  }
  return ids[0];
}

/**
 * Days into the month before a projection is drawn.
 *
 * Seven. Rent, an annual premium and a standing order land on the 1st to the 3rd,
 * but this is the DISCRETIONARY bucket, which is spread across the month; a week
 * is the least that makes "so far, scaled to the month" more than the first
 * morning's groceries times thirty. Below it the line states what was spent and
 * says it is too early, rather than extrapolating three days.
 */
export const PACE_MIN_DAY = 7;

export type Pace = {
  month: string;
  label: string;
  /** Day of the month today is, 1-based. */
  day: number;
  daysInMonth: number;
  /** Discretionary spending recorded so far this month. A fact, whatever the day. */
  soFar: number;
  /** A typical closed month's discretionary spending, when there is one to compare with. */
  typical?: number;
  /** `soFar` scaled to the whole month. Absent before `PACE_MIN_DAY`. */
  projected?: number;
};

/**
 * Pace for the month running today, or nothing.
 *
 * ONLY THE MONTH THAT CONTAINS `today`. A month an offline source holds open has
 * ended, and "by day 10" of it would be a claim about a day that is not today.
 * DISCRETIONARY ONLY, which is what a reader can still move this month; rent and
 * investing are contracts and a straight line through them is wrong on the 1st.
 */
export function paceOf(
  { today, open, typical }: {
    today: string;
    open: { id: string; label: string; soFar: number } | undefined;
    typical: number | undefined;
  },
): Pace | undefined {
  if (!open || open.id !== today.slice(0, 7)) return undefined;
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    month: open.id, label: open.label, day: d, daysInMonth, soFar: open.soFar,
    ...(typical !== undefined ? { typical } : {}),
    ...(d >= PACE_MIN_DAY ? { projected: (open.soFar / d) * daysInMonth } : {}),
  };
}
