import { daysUntil } from "@/lib/holding-period";
import type { Assumption } from "@/lib/equity";

/* ---------------------------------------------------------------------------
   How old the price on file is, and whether that makes it stale.

   AGE ALONE IS THE TEST. There is no feed for a private company, so a price a
   reader typed two years ago is stale whether or not anything was announced,
   and nothing else in the app will ever say so.

   THIS WAS HALF OF `equity-news.ts`. The other half compared the price's date
   with financing rounds a model reported from a web search; that left with every
   other in-app model call (#170, removed in #179). A reader whose agent finds a
   round can still revise the price, which is a dated claim like any other.

   PURE, AND `asOf` IS AN ARGUMENT: the staleness of a price is a claim about a
   day, and two components rendering it must not disagree about which day it is.
--------------------------------------------------------------------------- */

/**
 * Days after which a price is called old.
 *
 * A FALLBACK, NOT THE SETTING. The number the app uses is
 * `preferences.equityPriceAgeDays`, because a threshold in this repo is a default
 * rather than a law — see the note there for where a year comes from. This exists
 * so `stalenessOf` stays callable from a test without a profile.
 */
export const PRICE_AGES_AT_DAYS = 365;

export type Staleness = {
  /** How old the price is, in days, at `asOf`. */
  priceAgeDays: number;
  /** Older than the reader's threshold. */
  stale: boolean;
};

/** Is the price on file older than the reader is willing to trust? Null with no price. */
export function stalenessOf(
  assumption: Assumption | null, asOf: string, agesAtDays: number = PRICE_AGES_AT_DAYS,
): Staleness | null {
  if (!assumption) return null;
  const priceAgeDays = -daysUntil(assumption.on, asOf);
  return { priceAgeDays, stale: priceAgeDays > agesAtDays };
}
