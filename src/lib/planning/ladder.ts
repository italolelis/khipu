import type { ExpectedMonth } from "./outlook";
import type { CommitmentScope } from "./types";

/* ---------------------------------------------------------------------------
   THE COMMITTED LADDER (#118): the scopes of "committed", added up.

   ONE PHRASE WAS THREE SETS. "Already committed" meant subscriptions over the next twelve
   months on the Overview; a typical month beside a twelve-month total that included property
   instalments on Cashflow; and subscriptions and insurance a year, plus other recurring costs
   in a section below, on Subscriptions. All three were right about what they summed and none
   said what that was, so a reader comparing two pages found two numbers for one word.

   THE FIX IS NOT A THIRD FIGURE. Every charge the outlook holds already carries its scope
   (`ExpectedCharge.scope`, declared by the source that emitted it), so the rungs are that same
   list partitioned, the total is the same list unpartitioned, and the Overview and Subscriptions
   timelines are `monthsOfScope` over it. Nothing here is typed in, estimated or asked of a model:
   it is addition over the list the Cashflow card is drawn from, so the rungs sum to the total
   because they are the total cut into pieces.

   CENTS, NOT FLOATS. 12.99 three times and 1,200.10 four times do not add exactly in binary, and
   a ladder whose rungs differ from its total by 1e-12 is one a calculator can catch out. Every
   charge is a cent amount (the sources round), so the sums are integers of cents.

   THE SUBSCRIPTIONS RUNG AND THE TWO PAGES' TIMELINES ARE ONE FUNCTION. They used to be a
   separate forecast (`committedForecast`) that summed in each subscription's own currency at
   par; a reader with one dollar subscription had dollars added to euros on the Overview while
   the Cashflow card converted them. A rung that disagrees with the label naming the same scope
   is the failure this file exists to prevent.
--------------------------------------------------------------------------- */

/**
 * What each scope is called, in words, once. A label that names its scope reads it from here, so
 * a page cannot describe the same rung two ways.
 */
export const COMMITMENT_SCOPES: Record<CommitmentScope, {
  /** Fits "Committed to …" and "… a month". */
  phrase: string;
  /** The rung's own heading on the ladder. */
  rung: string;
  /** What is in it, for the line under the heading. */
  detail: string;
}> = {
  subscriptions: {
    phrase: "subscriptions, memberships and insurance",
    rung: "Subscriptions, memberships and insurance",
    detail: "what you could cancel, billed on its own rhythm",
  },
  "other-recurring": {
    phrase: "other recurring costs",
    rung: "Other recurring costs",
    detail: "rent, utilities, childcare and the like; they recur and there is no decision in them",
  },
  property: {
    phrase: "property",
    rung: "Property",
    detail: "instalments owed to a seller, loan repayments and costs invoiced and unpaid",
  },
};

/** The order the rungs climb in, and the order a page may rely on. */
export const LADDER_ORDER: CommitmentScope[] = ["subscriptions", "other-recurring", "property"];

export type LadderRung = {
  scope: CommitmentScope;
  /** In the reporting currency, to the cent. */
  total: number;
  /** Commitments, not charges: twelve monthly bills are one subscription. */
  things: number;
};

export type Ladder = {
  /** Only the scopes with something in them, in `LADDER_ORDER`. */
  rungs: LadderRung[];
  /** The sum of the rungs, and of the months the card is drawn from. */
  total: number;
};

/**
 * The scopes a figure covers, in words, for a label ("Committed a month: …").
 *
 * Semicolons, because the first phrase already contains an "and" and a list joined by commas
 * and "and" would read as five things. Given the ladder's rungs it names exactly the scopes
 * with something in them, so the label cannot claim a scope the figure does not hold; given
 * none it names all three, which is what a figure would cover once anything was recorded.
 */
export function scopesInWords(rungs: LadderRung[]): string {
  const scopes = rungs.length ? rungs.map((r) => r.scope) : LADDER_ORDER;
  return scopes.map((s) => COMMITMENT_SCOPES[s].phrase).join("; ");
}

const cents = (n: number) => Math.round(n * 100);

/**
 * The rungs and their total, from the outlook's months.
 *
 * A SCOPE WITH NOTHING IN IT IS NOT A RUNG. A rung reading zero says "checked, and free"; a reader
 * with no property has simply not recorded one, and the app does not know the difference.
 */
export function commitmentLadder(months: ExpectedMonth[]): Ladder {
  const sums = new Map<CommitmentScope, { cents: number; things: Set<string> }>();
  for (const m of months) {
    for (const c of m.charges) {
      const rung = sums.get(c.scope) ?? { cents: 0, things: new Set<string>() };
      rung.cents += cents(c.amount);
      rung.things.add(`${c.sourceId}|${c.ref}`);
      sums.set(c.scope, rung);
    }
  }
  const rungs = LADDER_ORDER.filter((s) => sums.has(s)).map((scope): LadderRung => {
    const rung = sums.get(scope)!;
    return { scope, total: rung.cents / 100, things: rung.things.size };
  });
  return { rungs, total: rungs.reduce((n, r) => n + cents(r.total), 0) / 100 };
}

/** What a timeline chart draws: the outlook's months, narrowed to one scope. */
export type ScopedMonth = {
  month: string;
  total: number;
  charges: Array<{ name: string; date: string; amount: number; ref: string }>;
};

/**
 * The outlook's months with only one scope's charges left in them.
 *
 * EVERY MONTH STAYS, empty ones included, for the reason `expectedByMonth` states: a gap in a run
 * of months reads as missing data rather than a free month.
 */
export function monthsOfScope(months: ExpectedMonth[], scope: CommitmentScope): ScopedMonth[] {
  return months.map((m) => {
    const charges = m.charges.filter((c) => c.scope === scope);
    return {
      month: m.month,
      total: charges.reduce((n, c) => n + cents(c.amount), 0) / 100,
      charges: charges.map((c) => ({ name: c.label, date: c.date, amount: c.amount, ref: c.ref })),
    };
  });
}
