import { addMonths } from "@/lib/holding-period";

/* ---------------------------------------------------------------------------
   Pace: what has actually been ARRIVING in a Goal's Funding source.

   The Goal says what the reader intends; Pace says what they have done. It is
   what lets the two be told apart, and the glossary keeps it apart from
   Required contribution for the same reason.

   READ FROM TRANSACTIONS, NEVER FROM BALANCES. A balance is recorded when a
   source syncs, so a rate drawn through two balances is a rate through two sync
   days — a shape invented by timing, and it would also count a market move on a
   brokerage account as saving. Credits are the grain; this is a report over
   them, which is why the function takes credits and not an account's history.

   EVERY CREDIT COUNTS, NOT ONLY INTERNAL TRANSFERS. Salary paid straight into a
   savings account is real funding and is not a transfer between the reader's own
   accounts; counting only transfers would report such a reader as saving
   nothing. So the caller hands over every positive movement in the Funding
   source and this file decides what to make of it.

   THE WINDOW TRAVELS WITH THE FIGURE. A rate with no window is a number that
   cannot be checked, and a windfall inside an unnamed window reads as a habit.
   So `window` is on the result whether or not there is a figure, and a refusal
   names the dates it looked in.

   A SINGLE LARGE CREDIT IS NOT A STANDING TRANSFER. A €6,000 inheritance and a
   €1,000 transfer each month for six months have the same total and opposite
   meanings for what the reader will do next month. A credit stream is STANDING
   when it arrived in at least `STANDING_MIN_MONTHS` distinct calendar months of
   the window; everything else is irregular. Both are returned beside the whole,
   and `lumpy` says when the irregular money outweighs the standing money, so a
   view cannot show "€1,000 a month" without being able to show what it is made of.

   WHY A STREAM IS KEYED BY WHO PAID, NOT BY HOW MUCH. An amount match would call
   a salary that got a raise two streams, and would call two unrelated €500
   credits one. The payer — the peer account for a transfer, else the
   counterparty, else the description with its digits stripped (a reference
   number changes every month and must not split a stream) — is what is actually
   standing about a standing order.

   A SOURCE YOUNGER THAN THE WINDOW IS DIVIDED BY ITS OWN AGE. The window is the
   last six months, cut to the day the Funding source's history begins (`first`,
   the earliest transaction of any kind in it): an account opened two months ago
   that received 2,000 is 1,000 a month, not 333. The cut window is the one
   printed, and `firstTransaction` on it says it was cut. A history under a month
   long withholds the figure, because a week of data scaled up to a month is a
   guess dressed as a rate. Where the first transaction is not known (the caller
   did not read it) the window stays six months, as before.
--------------------------------------------------------------------------- */

/** How far back Pace looks. Named so the window the view prints is the one used. */
export const PACE_WINDOW_MONTHS = 6;

/**
 * Distinct calendar months a stream must appear in to be called standing.
 *
 * THREE, NOT TWO. Two months is a coincidence a windfall and a repayment can
 * produce; three is the least that is a pattern. It is a default and not a law.
 */
export const STANDING_MIN_MONTHS = 3;

/** One credit into a Funding source, as the read hands it over. */
export type PaceCredit = {
  accountId: string;
  /** `YYYY-MM-DD`. */
  date: string;
  /** Positive, in the account's own currency. */
  amount: number;
  currency: string;
  /** In the reporting currency, or null when no rate exists for the day. Never a fallback. */
  baseAmount: number | null;
  counterparty: string | null;
  description: string;
  /** Set when the credit is a transfer from another of the reader's accounts. */
  peerAccountId: string | null;
};

/**
 * `(from, to]` — the day `from` itself is outside, so six months is six months.
 * `months` is what the figure is divided by. `firstTransaction` is present only
 * when the window was cut short to the day the source's history begins.
 */
export type PaceWindow = { from: string; to: string; months: number; firstTransaction?: string };

/** A history shorter than this has no monthly pace to state. */
const MIN_HISTORY_MONTHS = 1;
const DAYS_PER_MONTH = 365.2425 / 12;
const dayN = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
const dayBefore = (iso: string) => new Date((dayN(iso) - 1) * 86_400_000).toISOString().slice(0, 10);

export type PaceFigure = {
  /** Everything that arrived in the window, in the reporting currency. */
  total: number;
  /** `total` over the window's months. */
  perMonth: number;
  /** Credits that arrived as a repeating stream, per month of the window. */
  standing: { perMonth: number; total: number };
  /** Everything else: how much, how many, and the biggest. */
  irregular: { total: number; count: number; largest: { date: string; amount: number } | null };
  /** The irregular money outweighs the standing money: `perMonth` is not a habit. */
  lumpy: boolean;
  /** Credits counted. */
  credits: number;
  /** Credits left out because no exchange rate exists. Named, never taken at par. */
  unconverted: number;
};

/** A window and a figure, or a window and why there is none. Never both, never neither. */
export type Pace = { window: PaceWindow } & (PaceFigure | { withheld: string });

export const paceWindow = (today: string, firstTransaction?: string | null): PaceWindow => {
  const from = addMonths(today, -PACE_WINDOW_MONTHS);
  const full: PaceWindow = { from, to: today, months: PACE_WINDOW_MONTHS };
  /* A first transaction on or before the window's start cuts nothing. The day
     BEFORE it is `from`, because the window is (from, to] and the first day's
     own credits are inside it. */
  if (!firstTransaction || dayBefore(firstTransaction) <= from) return full;
  const cut = dayBefore(firstTransaction);
  return { from: cut, to: today, months: (dayN(today) - dayN(cut)) / DAYS_PER_MONTH, firstTransaction };
};

/**
 * Pace for one Goal.
 *
 * `credits` IS UNDEFINED WHEN THE CALLER DID NOT READ THEM, which is a different
 * answer from an empty list: one says "not looked", the other says "looked and
 * found none", and only the second may claim nothing arrived.
 */
export function readPace(
  fundingIds: string[], credits: PaceCredit[] | undefined, today: string,
  /** The earliest transaction in the Funding source, when the caller read it. */
  firstTransaction?: string | null,
): Pace {
  const window = paceWindow(today, firstTransaction);
  if (fundingIds.length === 0) {
    return { window, withheld: "no funding source, so there is nowhere to read arrivals from" };
  }
  if (credits === undefined) {
    return { window, withheld: "what has been arriving was not read for this view" };
  }

  const ids = new Set(fundingIds);
  const inWindow = credits.filter(
    (c) => ids.has(c.accountId) && c.amount > 0 && c.date > window.from && c.date <= window.to
      /* MONEY MOVING INSIDE THE GOAL IS NOT ARRIVING. A credit whose peer is
         another of this Goal's own funding accounts is a reshuffle between them:
         the Goal's total did not change, and counting it overstates Pace. A peer
         OUTSIDE the set is real funding and stays. */
      && !(c.peerAccountId !== null && ids.has(c.peerAccountId)),
  );
  /* THE REASON NAMES THE WINDOW IN MONTHS, NOT DATES. A date in prose cannot be
     rendered in the reader's chosen format, and the sweep that guards that fails
     on a raw one; the dates are on `window` for the view to print as `<Dt>`. */
  const span = window.firstTransaction
    ? `the ${window.months.toFixed(1)} months since its first transaction`
    : `the last ${window.months} months`;
  if (window.months < MIN_HISTORY_MONTHS) {
    return {
      window,
      withheld: "this account's history is under a month long, too short to state a monthly pace",
    };
  }
  if (inWindow.length === 0) {
    return { window, withheld: `nothing arrived in this account in ${span}, so there is no pace to state` };
  }

  const known = inWindow.flatMap((c) => c.baseAmount === null ? [] : [{ ...c, base: c.baseAmount }]);
  const unconverted = inWindow.length - known.length;
  if (known.length === 0) {
    const currencies = [...new Set(inWindow.map((c) => c.currency))].join(", ");
    return {
      window,
      withheld: `money arrived in ${span}, but there is no exchange rate for ${currencies}, `
        + "so it cannot be stated in your reporting currency",
    };
  }

  /* GROUP BY STREAM, THEN ask how many distinct months each stream spans. */
  const streams = new Map<string, typeof known>();
  for (const c of known) {
    const key = streamKey(c);
    streams.set(key, [...(streams.get(key) ?? []), c]);
  }

  let standingTotal = 0;
  let irregularTotal = 0;
  let irregularCount = 0;
  let largest: { date: string; amount: number } | null = null;
  for (const members of streams.values()) {
    const months = new Set(members.map((c) => c.date.slice(0, 7)));
    const sum = members.reduce((s, c) => s + c.base, 0);
    if (months.size >= STANDING_MIN_MONTHS) { standingTotal += sum; continue; }
    irregularTotal += sum;
    irregularCount += members.length;
    for (const c of members) {
      if (!largest || c.base > largest.amount) largest = { date: c.date, amount: c.base };
    }
  }

  const total = standingTotal + irregularTotal;
  return {
    window,
    total,
    perMonth: total / window.months,
    standing: { perMonth: standingTotal / window.months, total: standingTotal },
    irregular: { total: irregularTotal, count: irregularCount, largest },
    lumpy: irregularTotal > standingTotal,
    credits: known.length,
    unconverted,
  };
}

/** Who paid, as far as the row says. Case and spacing do not make a new payer. */
function streamKey(c: PaceCredit): string {
  if (c.peerAccountId) return `peer:${c.peerAccountId}`;
  const payer = c.counterparty?.trim();
  if (payer) return `payer:${payer.toLowerCase().replace(/\s+/g, " ")}`;
  return `text:${c.description.toLowerCase().replace(/\d+/g, "").replace(/\s+/g, " ").trim()}`;
}
