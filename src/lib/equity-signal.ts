import {
  hasEnded, instrumentLabel, priceSourceLabel, scenarioOf, vestingOf,
  type Assumption, type Grant,
} from "@/lib/equity";
import { PRICE_AGES_AT_DAYS, stalenessOf } from "@/lib/equity-staleness";
import { elapsedLabel, unitCount } from "@/lib/format";
import { daysUntil } from "@/lib/holding-period";
import type { Signal } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   Employer equity as findings on the overview: a cliff coming up, and a Share
   price that has gone stale.

   WORTH ATTENTION, NEVER WORTH MONEY, AND NO CURRENCY IN THE WORDS. Equity is
   outside net worth and outside "on the table" by design (`lib/equity.ts`): its
   value is a guess about a private company. A finding that carried a euro figure
   would put that guess on the page the reader trusts most, and an `annualValue`
   would add it to the headline total. So these carry a severity, a date and a
   count of Units, which are facts of the contract rather than of a share price.

   READ, NOT RECOMPUTED. The cliff date and the Units vesting at it come from
   `vestingOf`, whether a Scenario rests on a price comes from `scenarioOf`, and
   whether that price is stale comes from `stalenessOf` against the reader's
   `equityPriceAgeDays`, so a finding cannot disagree with the Grant's own page
   about any of them. The age test was once a hard-coded twelve months here while
   the Grant page honoured the preference: a reader who shortened it saw the page
   warn and the overview stay quiet about the same price.

   SILENCE IS THE DEFAULT. Nothing for a Grant that is over, that has no cliff or
   no schedule, whose reader has left before the cliff, or whose Scenario is
   withheld or provisional: those are gaps in the data or what-ifs, and the
   Grant's page already says so. Nagging about them would be a guess.

   SEVERITY. A cliff is `medium`: a date the reader should know is coming, and
   the one moment when a year of vesting lands at once. A stale price is `low`:
   nothing is wrong yet, only less trustworthy. Neither is `critical` or `high`,
   which are reserved for what is about to cost money.
--------------------------------------------------------------------------- */

/** How far ahead a cliff is worth a finding. A quarter: long enough to plan around
 *  a notice period, short enough that it is not on the page for most of a year. */
export const CLIFF_HORIZON_DAYS = 90;

/** The part of an employer this reads: which price is on file for its Grants. */
export type EmployerPrice = { id: number; assumption: Assumption | null };

/* THE GRANT PAGE'S COUNT, NOT OUR OWN: it formats every tranche with `unitCount`
   (two places), so a second formatter here would print a fractional cliff as
   250.0125 on the overview and 250.01 one click away. */
const units = (n: number) => `${unitCount(n)} ${n === 1 ? "Unit" : "Units"}`;

const named = (g: Grant) => `${g.employer} ${instrumentLabel(g.kind)}`;

function cliffSignal(g: Grant, asOf: string): Signal | null {
  if (hasEnded(g.state)) return null;
  const v = vestingOf(g, asOf);
  if (v.cliff === null) return null;
  const days = daysUntil(v.cliff, asOf);
  /* STRICTLY AHEAD. `vestingOf` counts a tranche dated today as landed, so a cliff
     that falls today is already in `vested` and is not something to look forward to. */
  if (days <= 0 || days > CLIFF_HORIZON_DAYS) return null;
  /* A READER WHO LEAVES BEFORE THE CLIFF NEVER REACHES IT: vesting stops the day
     employment ends, so announcing the lump would promise Units nobody will get. */
  if (g.leftOn !== null && g.leftOn < v.cliff) return null;
  const atCliff = v.tranches.find((t) => t.vestsOn === v.cliff);
  if (!atCliff) return null;

  return {
    id: `equity-cliff-${g.id}`,
    domain: "equity",
    title: `${named(g)} grant reaches its cliff on ${v.cliff}`,
    detail:
      `${units(atCliff.units)} of the ${named(g)} grant of ${g.grantedOn} vest at the cliff on ` +
      `${v.cliff}, in ${days} ${days === 1 ? "day" : "days"}, if you are still there. ` +
      `Nothing vests before it.`,
    action: "Check the date against your notice period before deciding anything about the job.",
    href: `/equity/${g.id}`,
    severity: "medium",
    basedOn: [`cliff ${v.cliff}`, `${units(atCliff.units)} at the cliff`, `${days} days away`],
  };
}

function stalePriceSignal(
  g: Grant, assumption: Assumption | null, asOf: string, priceAgeDays: number,
): Signal | null {
  if (hasEnded(g.state) || !assumption || assumption.provisional) return null;
  /* ONLY A SCENARIO THAT ACTUALLY RESTS ON THE PRICE. A price in another currency,
     or a Grant with no schedule, withholds the figure — nothing is being built on
     the date, so its age is not what the reader needs to hear about. */
  if (scenarioOf(g, assumption, asOf).value === null) return null;
  if (!stalenessOf(assumption, asOf, priceAgeDays)?.stale) return null;

  const source = priceSourceLabel(assumption.source).toLowerCase();
  const age = elapsedLabel(assumption.on, asOf);
  const limit = `${priceAgeDays} ${priceAgeDays === 1 ? "day" : "days"}`;
  return {
    id: `equity-stale-price-${g.id}`,
    domain: "equity",
    title: `${g.employer} share price is ${age} old`,
    detail:
      `The scenario for the ${named(g)} grant of ${g.grantedOn} rests on a ${source} dated ` +
      `${assumption.on}, older than the ${limit} you trust a price for. Nothing refreshes it, so the ` +
      `scenario describes that day rather than this one.`,
    action: "Record a newer share price on the employer, or leave it if nothing has changed.",
    href: `/equity/${g.id}`,
    severity: "low",
    basedOn: [`${source} dated ${assumption.on}`, `older than ${limit}`],
  };
}

/**
 * Every finding the reader's Grants raise on `asOf`.
 *
 * `asOf` IS AN ARGUMENT, as in `lib/equity.ts`: a horizon is a boundary, and a
 * function reading its own clock cannot be tested the day either side of it.
 * `priceAgeDays` is the reader's `equityPriceAgeDays`; the fallback is
 * `equity-staleness.ts`'s, so a test can call this without a profile.
 *
 * SORTED BY GRANT NUMBER, NOT BY THE ORDER THE GRANTS WERE LISTED IN. The report's
 * sort is stable over its input, so an input order that followed the database
 * would let two equal-severity findings swap places between requests. The number
 * is compared as a number, so grant 10 does not come before grant 9.
 */
export function equitySignals(
  grants: readonly Grant[], employers: readonly EmployerPrice[], asOf: string,
  priceAgeDays: number = PRICE_AGES_AT_DAYS,
): Signal[] {
  const priceOf = new Map(employers.map((e) => [e.id, e.assumption]));
  const out: Signal[] = [];
  for (const g of [...grants].sort((a, b) => a.id - b.id)) {
    const cliff = cliffSignal(g, asOf);
    if (cliff) out.push(cliff);
    const stale = stalePriceSignal(g, priceOf.get(g.employerId) ?? null, asOf, priceAgeDays);
    if (stale) out.push(stale);
  }
  return out;
}
