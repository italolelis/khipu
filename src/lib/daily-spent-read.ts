/* ---------------------------------------------------------------------------
   `lib/daily-spent.ts`, fed from the database.

   ONE READ OF THE SPENDING LINES, from the first day of the earliest month it
   needs (the one asked for, or one of the typical month's) to the last day of
   the latest, not one read per month. A withheld month reads nothing.
--------------------------------------------------------------------------- */
import { allPeriods } from "@/db/rollup";
import { dailySpent, dayToDayByDay, seriesWithheld, type DailySpent } from "@/lib/daily-spent";
import { loadFxRates } from "@/lib/money/currency";
import type { Period } from "@/lib/schema";
import type { Scope } from "@/lib/scope";
import { INVESTMENT_INSTITUTION_LIST } from "@/lib/transfers";

export async function dailySpentFor(
  scope: Scope,
  { period, baselineIds, base, today }: { period: Period; baselineIds: string[]; base: string; today: string },
): Promise<DailySpent> {
  const withheld = seriesWithheld(period, today);
  if (withheld) return { series: { withheld }, typical: { withheld } };

  const baselineMonths = (await allPeriods(scope)).filter((p) => !p.derived && baselineIds.includes(p.id));
  const ids = [period.id, ...baselineMonths.map((p) => p.id)].sort();
  const [rows, rates] = await Promise.all([
    /* `-31` bounds every month: dates compare as text. */
    scope.store.reports.windowSpend(INVESTMENT_INSTITUTION_LIST, `${ids[0]}-01`, `${ids.at(-1)}-31`),
    loadFxRates(scope),
  ]);
  return dailySpent({ period, baselineMonths, rows, base, rates, today });
}

/** One month's Day-to-day to each day: the Overview's pace. One read, and none when it is withheld. */
export async function dayToDayFor(
  scope: Scope, { period, base, today }: { period: Period; base: string; today: string },
): Promise<number[] | undefined> {
  if (seriesWithheld(period, today)) return undefined;
  const [rows, rates] = await Promise.all([
    scope.store.reports.windowSpend(INVESTMENT_INSTITUTION_LIST, `${period.id}-01`, `${period.id}-31`),
    loadFxRates(scope),
  ]);
  return dayToDayByDay({ period, rows, base, rates, today });
}
