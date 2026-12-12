/* ---------------------------------------------------------------------------
   Employer equity, and every decision it makes.

   PURE, AND IT TAKES THE DAY AS AN ARGUMENT. No clock, no database, no
   `Date.now()`. A vesting boundary is exactly the thing a function reading its
   own clock cannot be tested at, and the arithmetic here will shortly be about
   boundaries — so the caller supplies `asOf`, once, on the server, where one
   answer serves the whole render. Prior art for the shape: `lots.ts`,
   `returns.ts`, `verdict.ts`, `coverage.ts` — all pure, all tested against
   literal inputs, none of which reads a clock.

   THE VOCABULARY IS `GLOSSARY.md § Employer equity` AND IT IS LOAD-BEARING. A
   **Unit** is deliberately not a Share: an RSU becomes one, a VSOP never does,
   and calling both "shares" is precisely what makes a phantom plan read as
   ownership. Every total here is a total of Units, and the word on the screen is
   "units" for that reason rather than for style.

   NOTHING HERE IS A EURO FIGURE, in this slice on purpose. A private company has
   no market, no quote and no feed, so the only figures this section can defend
   before the reader has supplied a Share price are counts — how many Grants,
   how many Units, how many employers. The Scenario value is khipu-private#50, and it arrives
   as an explicitly conditional figure rather than as a number this module
   started quietly computing.

   AND NONE OF IT REACHES NET WORTH. That is the design of the whole section
   rather than an omission: net worth is the one figure this app promises, and a
   holding whose price is a sentence in a contract cannot be inside it. Equity is
   reported beside it, with its own hero.
--------------------------------------------------------------------------- */

import { addMonths, daysUntil } from "@/lib/holding-period";
import { MAX_VESTING_MONTHS } from "@/lib/input-bounds";

/**
 * What a Grant is made of, as the screens read it.
 *
 * `employer` TRAVELS WITH THE GRANT rather than being looked up beside it. Every
 * surface that shows a grant shows whose it is, and a read model that made the
 * caller join for the name is a read model with two shapes — the one the table
 * uses and the one the hero does.
 */
export type Grant = {
  id: number;
  employerId: number;
  /** The employer's name, carried so no screen has to join for it. */
  employer: string;
  kind: InstrumentKind;
  /** Units, NOT shares. See the block above and the glossary. */
  units: number;
  /** `YYYY-MM-DD`. The date of the award, not of any vesting. */
  grantedOn: string;
  /** The plan's currency. A dollar grant is not converted here; khipu-private#50 does that. */
  currency: string;
  /**
   * What a unit must be paid for, or measured against, before it is worth
   * anything. Null where the plan has none, which is every RSU.
   */
  strike: number | null;
  /**
   * An exit price below which the plan pays nothing at all, whatever the Strike.
   *
   * PER UNIT, IN THE SAME MONEY AS THE STRIKE, and the unit matters. A plan
   * document usually states a hurdle as a company exit value; dividing that by a
   * fully-diluted share count is arithmetic this app will not do silently,
   * because the count it would divide by may not be on file and a hurdle wrong
   * by an order of magnitude is wrong in the optimistic direction. The form asks
   * for the per-unit figure and says so.
   *
   * A SEPARATE GATE FROM THE STRIKE, and confusing the two is the bug worth
   * naming: below the hurdle the payout is nothing, and above it the payout is
   * the strike arithmetic — not the difference from the hurdle.
   */
  hurdle: number | null;
  note: string | null;
  /**
   * The day employment ended, carried from the employer. Null while still there.
   *
   * VESTING STOPS HERE, AND WITHOUT IT EVERY FIGURE FOR A FORMER EMPLOYER IS
   * WRONG IN THE OPTIMISTIC DIRECTION. A four-year schedule left after two goes
   * on vesting in this app for the two years the reader was not there — so a
   * grant that half vested reads as fully vested, and every euro derived from it
   * is double what it should be. Found in testing: a 48-month grant showing 42
   * months of vesting for a company that had since been acquired.
   *
   * ON THE EMPLOYER, NOT THE GRANT, because you leave a company once. Four grants
   * under one employer stop on the same day, and storing that day four times is
   * four chances for them to disagree with no rule for which wins — the same
   * reason the share price lives on the employer.
   *
   * IT IS NOT A STATE. `state` says what became of a grant; this says when the
   * reader stopped earning it. A grant can be live and forfeited-in-part at once,
   * and an acquisition can pay out a grant years after the reader left.
   */
  leftOn: string | null;
  /** The terms a schedule is derived from, or null where none are recorded. */
  vesting: VestingTerms | null;
  /**
   * What became of it. STORED, and never worked out from the rows below.
   *
   * No feed will ever report a bad-leaver forfeiture, and there is no arrangement
   * of dates from which "the plan was wound up" could be derived. Inferring it
   * would be the failure §2.8 of the ROADMAP was killed for, on the field that
   * decides whether the reader is told they hold anything at all.
   */
  state: GrantState;
  /**
   * WHY it ended, in the reader's own words. Separate from the outcome.
   *
   * "Cancelled" is what happened and "bad leaver" is why. One field carrying both
   * would make every reason somebody could have into a new state, and every new
   * state into a branch in each consumer.
   */
  stateReason: string | null;
  /** Every payout recorded against it. Empty for almost every grant. */
  liquidations: Liquidation[];
  /**
   * Tranches somebody typed, for a plan that does not fit three numbers.
   *
   * Empty for almost every grant. When it is not, it IS the schedule — see
   * `vestingOf`. The records module refuses to hold both these and `vesting`,
   * so the two cannot drift apart on one grant.
   */
  stated: Tranche[];
};

/**
 * A dated portion of a Grant that vests together.
 *
 * NOT "instalment", which belongs to Property's payment plan and means money
 * leaving rather than units arriving. `GLOSSARY.md § Employer equity`.
 */
export type Tranche = {
  /** `YYYY-MM-DD`. */
  vestsOn: string;
  units: number;
};

/**
 * A Grant, or part of one, converting into money that actually arrived.
 *
 * NOT "payout", "exit" or "sale" — the first two name an event at the COMPANY and
 * this is an event on one person's grant. `GLOSSARY.md § Employer equity`.
 *
 * `transactionId` IS THE WHOLE POINT AND IS STILL NULLABLE. Linked, the deposit
 * leaves ordinary spending exactly once and the realised total traces to money
 * that demonstrably arrived. Unlinked is allowed because the deposit may predate
 * whatever the reader has imported — refusing it would make the honest answer
 * unrecordable, which is how a record acquires a hole nobody can see.
 */
export type Liquidation = {
  id: number;
  /** Units this took out of the grant. They stop being the reader's to be paid for. */
  units: number;
  /**
   * THE NET THAT LANDED, in `currency`. Null until it does.
   *
   * WHERE A DEPOSIT IS LINKED THIS IS THE DEPOSIT'S OWN FIGURE, so the reader
   * never types it — the bank already knows what arrived, and asking them to
   * retype it is asking for a number that can disagree with the transaction it is
   * supposed to match.
   */
  amount: number | null;
  /**
   * What the settlement STATES, before tax and social security.
   *
   * DERIVED FROM THE PRICE AND THE STRIKE by `grossPayout`, offered in the form
   * and overwritable — the reader has the letter and this has a share price
   * somebody typed. The difference between this and `amount` is what was
   * withheld, and it is OBSERVED rather than computed: no rate is ever applied.
   */
  gross: number | null;
  currency: string;
  /**
   * `YYYY-MM-DD` when the money ARRIVED, or null when it has not yet.
   *
   * Null with `dueOn` set is a payout that is agreed and unpaid. See the column
   * comment: an acquisition routinely settles in two instalments months apart,
   * and the second one is a contractual receivable rather than a maybe.
   */
  receivedOn: string | null;
  /** When it is due, on a payout that has not arrived. Null once it has. */
  dueOn: string | null;
  /** The imported Transaction this settled, through the generalised claimer. */
  transactionId: number | null;
  note: string | null;
};

/**
 * What became of a Grant. Five, and all of them set by hand.
 *
 * `partially-liquidated` IS IN THE FIRST VERSION RATHER THAN A LATER ONE, because
 * secondaries are how these actually pay out: twenty per cent of the vested units
 * bought and the rest still running is the ordinary case, and a model without it
 * forces the reader to lie about their own history in one direction or the other.
 */
export type GrantState =
  | "live" | "liquidated" | "partially-liquidated" | "cancelled" | "expired";

export const GRANT_STATES: ReadonlyArray<{
  key: GrantState;
  label: string;
  blurb: string;
  /** Whether this state means money has arrived. Not whether it was a good outcome. */
  paid: boolean;
  /** Whether the grant is over, so no future price can be worth anything on it. */
  ended: boolean;
}> = [
  { key: "live", label: "Live", paid: false, ended: false,
    blurb: "Still running. Vesting continues and nothing has been paid out." },
  { key: "liquidated", label: "Liquidated", paid: true, ended: true,
    blurb: "All of it converted into money — an exit, a tender, a secondary." },
  { key: "partially-liquidated", label: "Partially liquidated", paid: true, ended: false,
    blurb: "Some units were bought out and the rest is still running." },
  { key: "cancelled", label: "Cancelled", paid: false, ended: true,
    blurb: "It ended having produced nothing. Record the reason separately." },
  { key: "expired", label: "Expired", paid: false, ended: true,
    blurb: "The window closed before it was exercised. An outcome, not a cause." },
];

const STATE_BY_KEY = new Map(GRANT_STATES.map((s) => [s.key, s]));

export const isGrantState = (v: unknown): v is GrantState =>
  typeof v === "string" && STATE_BY_KEY.has(v as GrantState);

export const stateLabel = (s: GrantState) => STATE_BY_KEY.get(s)!.label;

/** Whether the grant is over — no price can make an ended grant worth anything. */
export const hasEnded = (s: GrantState) => STATE_BY_KEY.get(s)!.ended;

/**
 * Units that have already converted into money, across every Liquidation.
 *
 * AGREED-BUT-UNPAID UNITS COUNT TOO, and that is deliberate. The units are gone
 * either way — an acquisition that will settle in June already took them, and
 * pricing them against today's share price as though the reader still held them
 * would report the same units as both a receivable and a maybe. What has not
 * happened yet is the MONEY, and `equity-present.ts` keeps that apart.
 */
export const liquidatedUnits = (grant: Grant): number =>
  roundTo(grant.liquidations.reduce((n, l) => n + l.units, 0), 6);

/** Money that has actually arrived. The date is what tells them apart. */
export const isPaid = (l: Liquidation): boolean => l.receivedOn !== null;

/* ---------------------------------------------------------------------------
   WHAT A PAYOUT SHOULD COME TO, WORKED OUT RATHER THAN ASKED FOR.

   THE APP ALREADY KNOWS ALL THREE INPUTS. A settlement letter says
   "(acquisition price − strike) × vested units", and the acquisition price is the
   employer's share price on file, the strike is on the grant, and the units are
   in the form the reader is already filling in. Asking them for the answer to a
   sum this module can do is asking them to be the calculator — and it is the one
   figure in a payout they are most likely to mistype, because it has five digits
   and a comma in it.

   GROSS, AND ONLY EVER GROSS. What arrives is net of income tax and social
   security, which depend on a payslip this app has never seen — khipu-private#46 rules out
   any tax figure in as many words, at vest, at exercise and at payout. So this
   derives the figure the settlement STATES, the screen labels it gross, and the
   net is observed rather than predicted: it is whatever the deposit says.

   OFFERED, NEVER IMPOSED. The reader has the letter; this has a share price
   somebody typed. Where the two disagree the letter wins, so the form prefills
   and lets them overwrite — the same arrangement a Suggested term from a plan
   document gets, and for the same reason.
--------------------------------------------------------------------------- */

export type GrossPayout =
  | { gross: number; currency: string; perUnit: number; withheld?: undefined }
  | { gross: null; withheld: string };

export function grossPayout(
  grant: Grant, assumption: Assumption | null, units: number,
): GrossPayout {
  if (!Number.isFinite(units) || units <= 0) {
    return { gross: null, withheld: "enter how many units were paid out" };
  }
  if (!assumption) {
    return {
      gross: null,
      withheld: "needs the price the units were bought out at — put it on the employer",
    };
  }
  /* THE SAME REFUSAL THE SCENARIO MAKES, and it has to be here too: a price in
     one currency against a strike in another is two currencies in one
     subtraction, and the result looks entirely ordinary. */
  if (assumption.currency !== grant.currency) {
    return { gross: null, withheld: currencyMismatch(assumption.currency, grant.currency) };
  }
  /* BELOW THE HURDLE THE PLAN PAYS NOTHING, and that is a real answer rather than
     a refusal — a settlement of nought is a settlement. */
  const perUnit = grant.hurdle != null && assumption.sharePrice < grant.hurdle
    ? 0
    : Math.max(0, assumption.sharePrice - (grant.strike ?? 0));

  return {
    gross: roundTo(perUnit * units, 2),
    currency: grant.currency,
    perUnit: roundTo(perUnit, 6),
  };
}

/**
 * Three numbers and a date, which is what a plan document usually states.
 *
 * "Four-year vesting, one-year cliff, monthly thereafter" is the overwhelmingly
 * common shape and it derives exactly. Anything that does not fit — a
 * back-loaded schedule, two cliffs, an acceleration — is typed as Tranches
 * instead, because inventing a fourth parameter for each variant is how this
 * ends up modelling every plan badly rather than one plan well.
 */
export type VestingTerms = {
  /** When the clock starts. Often the grant date, and routinely not. */
  start: string;
  /** Months before anything vests at all. Zero for a plan with no cliff. */
  cliffMonths: number;
  /** Months from `start` to fully vested. */
  totalMonths: number;
  /** 1 monthly, 3 quarterly, 12 annually. */
  intervalMonths: number;
};

/**
 * The three instruments this spec covers, in the order they matter here.
 *
 * VSOP FIRST BECAUSE IT IS WHAT AN EMPLOYEE OF A GERMAN STARTUP TYPICALLY HOLDS and the one nothing on
 * the market models honestly. Options are deliberately absent: they add an
 * exercise-decision surface — a window that closes when you resign, the cash
 * needed to exercise, the tax that follows — which is its own spec rather than a
 * fourth entry in this list.
 */
export type InstrumentKind = "vsop" | "esop" | "rsu";

export const INSTRUMENTS: ReadonlyArray<{
  key: InstrumentKind;
  label: string;
  /** One line, shown beside the choice in the form. */
  blurb: string;
  /**
   * Whether the plan measures a unit against a price the holder must beat.
   *
   * NOT A FORM PREFERENCE — a property of the instrument. An RSU becomes a share
   * outright and has nothing to beat; a VSOP's base price and an option's
   * exercise price behave identically, which is why one word covers both.
   */
  strike: boolean;
}> = [
  {
    key: "vsop", label: "VSOP", strike: true,
    blurb: "A virtual plan. Units track the company's price and pay out in cash; they never become equity.",
  },
  {
    key: "esop", label: "ESOP", strike: true,
    blurb: "An employee option plan. Units are measured against a strike, and what they convert to depends on the plan.",
  },
  {
    key: "rsu", label: "RSU", strike: false,
    blurb: "Restricted stock units. Each unit becomes a share on vesting, with nothing to pay for it.",
  },
];

const BY_KEY = new Map(INSTRUMENTS.map((i) => [i.key, i]));

/**
 * Whether a string is one of the three.
 *
 * A KIND ARRIVES FROM A FORM, so nothing downstream may assume it is one of
 * these. Unchecked it lands in the database as free text, and every reader after
 * that grows a branch for a value nobody decided to create.
 */
export function isInstrumentKind(v: unknown): v is InstrumentKind {
  return typeof v === "string" && BY_KEY.has(v as InstrumentKind);
}

/** How the instrument is written on screen — "VSOP", never "shares". */
export function instrumentLabel(kind: InstrumentKind): string {
  return BY_KEY.get(kind)!.label;
}

/** Whether this instrument can carry a Strike at all. */
export function hasStrike(kind: InstrumentKind): boolean {
  return BY_KEY.get(kind)!.strike;
}

/** What the section's hero and its tiles are counting. */
export type EquitySummary = {
  /** How many Grants are on file, including ones granted by past employers. */
  grants: number;
  /** Units across every Grant. A count, never a value. */
  units: number;
  /** How many distinct employers granted them. */
  employers: number;
};

/**
 * The counts the Grants reading leads with.
 *
 * EMPLOYERS ARE COUNTED DISTINCTLY, and counting rows instead is the plausible
 * bug: four grants from one company is the normal shape of a tech career, and
 * reporting it as four employers is the first thing a reader would notice was
 * wrong.
 *
 * UNITS ARE SUMMED ACROSS INSTRUMENTS, which is defensible only because this is
 * a count. A VSOP unit and an RSU unit are worth different things and one of
 * them is not a share at all — summing them as money would be indefensible, and
 * is exactly what this section refuses to do until the reader has supplied a
 * price and been shown the assumption.
 *
 * AN EMPTY LIST IS ZEROES rather than a throw or a dash. A count of nothing is a
 * figure the app has, not one it is missing.
 */
export function summariseGrants(grants: readonly Grant[]): EquitySummary {
  return {
    grants: grants.length,
    units: grants.reduce((n, g) => n + g.units, 0),
    employers: new Set(grants.map((g) => g.employerId)).size,
  };
}

/* ------------------------------- vesting ---------------------------------- */

/**
 * Decimal places a tranche is rounded to.
 *
 * WHOLE UNITS FOR A WHOLE GRANT, because a contract that awards 10,000 units
 * does not award 208.3333 of them a month — every plan document that states a
 * count states an integer, and printing four decimals down a forty-eight row
 * table would make an exact figure look like a measurement.
 *
 * A grant that is itself fractional keeps its fraction: some plans award a share
 * of a pool rather than a count, and rounding that to whole units would lose the
 * grant entirely on anything under half a unit.
 */
const dpFor = (units: number) => (Number.isInteger(units) ? 0 : 6);
const roundTo = (n: number, dp: number) => {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
};

/**
 * The schedule three numbers and a date imply.
 *
 * EVERY TRANCHE IS THE DIFFERENCE BETWEEN TWO ROUNDED CUMULATIVE TOTALS, and
 * that is the whole trick. Rounding each tranche on its own and adding them up
 * loses units: 10,000 over 48 months is 208.333 a month, and forty-eight
 * roundings of that leave sixteen units nobody can ever claim — invisible,
 * because it is spread across four years of a table no reader sums by hand. The
 * last cumulative is the grant itself, so the sum telescopes to exactly the
 * grant however the intermediate rounding falls.
 *
 * A CLIFF IS A LUMP, NOT A DELAY. Twelve months of a forty-eight month schedule
 * is a quarter of the grant arriving at once. Treating the cliff date as merely
 * the first monthly tranche understates what somebody holds the day after their
 * first anniversary by eleven twelfths of a year.
 *
 * ANYTHING THAT CANNOT MEAN A SCHEDULE RETURNS AN EMPTY ONE rather than
 * throwing or guessing — a period of zero months, a cliff past the end of the
 * plan, an interval of nothing. The reading above turns that into a stated
 * silence, which is the honest output for terms that do not describe anything.
 */
export function deriveTranches(units: number, terms: VestingTerms): Tranche[] {
  const { start, cliffMonths, totalMonths, intervalMonths } = terms;
  if (!(units > 0) || !(totalMonths > 0) || !(intervalMonths > 0)) return [];
  if (cliffMonths < 0 || cliffMonths > totalMonths) return [];
  /* A STORED PERIOD PAST THE BOUND IS NOT WALKED. `checkTerms` refuses a new one,
     but a grant written before it existed still derives here on every read, one
     array entry per interval; "no schedule" is the stated silence for it. */
  if (totalMonths > MAX_VESTING_MONTHS) return [];

  /* The elapsed-month count at each vesting date. The period's end is always the
     last one: a five-month interval on a four-year plan would otherwise vest its
     final tranche at month 50, two months after the contract says the grant is
     fully vested. */
  const marks: number[] = [];
  if (cliffMonths > 0) marks.push(cliffMonths);
  for (let m = cliffMonths + intervalMonths; m < totalMonths; m += intervalMonths) marks.push(m);
  if (marks.at(-1) !== totalMonths) marks.push(totalMonths);

  const dp = dpFor(units);
  let previous = 0;
  return marks.map((m, i) => {
    const cumulative = i === marks.length - 1 ? units : roundTo((units * m) / totalMonths, dp);
    const slice = cumulative - previous;
    previous = cumulative;
    return { vestsOn: addMonths(start, m), units: roundTo(slice, dp + 6) };
  });
}

/** Where a Grant is in its schedule on a given day. */
export type Vesting = {
  /**
   * Where the schedule came from, so a screen can say rather than imply.
   *
   * `none` is not a failure: most grants arrive before anybody types their
   * vesting terms, and a reading that pretended otherwise would report a zero.
   */
  source: "derived" | "stated" | "none";
  /** The whole schedule, oldest first. What makes the counts checkable. */
  tranches: Tranche[];
  /**
   * Units whose tranche date has passed, or NULL when no schedule is on file.
   *
   * NOT ZERO WHEN UNKNOWN. "Nothing has vested" and "we do not know what has
   * vested" look identical as a zero, and only one of them means the reader
   * should go and enter their schedule.
   */
  vested: number | null;
  /**
   * The rest, and it is CONDITIONAL ON STAYING EMPLOYED.
   *
   * Reported separately and never folded into `vested`, because employment
   * continuing is a second assumption the reader has not been asked for. Every
   * screen showing this labels it "if you stay".
   *
   * ZERO ONCE THE READER HAS LEFT, because there is no staying left to do. What
   * would have vested is `forfeited` instead — a different word for a different
   * fact, and the distinction is the whole reason a leaving date exists.
   */
  unvested: number | null;
  /**
   * Units that will now never vest, because employment ended first.
   *
   * NOT THE SAME AS `unvested`, AND NOT A SUBSET OF ANY CONDITION. Unvested units
   * might still arrive; these cannot. Reporting them under one heading would
   * offer a former employee a figure conditional on staying somewhere they have
   * already left.
   *
   * Null when nobody has said the reader left, which is not the same as zero.
   */
  forfeited: number | null;
  /** Vested as a percentage of what the schedule covers. Null with no schedule. */
  proportion: number | null;
  /**
   * Units already converted into money. A fact, whether or not a schedule exists.
   *
   * NOT CONDITIONAL ON THE SCHEDULE, unlike everything else here — the money
   * arrived and the reader recorded it, so not knowing when the units vested does
   * not make the payout unknown.
   */
  liquidated: number;
  /**
   * Vested units the reader still holds: `vested − liquidated`, floored at zero.
   *
   * THIS IS WHAT A SCENARIO MULTIPLIES, not `vested`. A unit that was bought out
   * is cash in a bank account the app already counts; pricing it again under a
   * hypothetical share price would report the same unit twice — once as money and
   * once as a maybe. Null on the same terms as `vested`, because it is derived
   * from it.
   */
  held: number | null;
  /** The next tranche after `asOf`, or null once fully vested. */
  next: Tranche | null;
  /** When the cliff falls, or null for a plan without one. */
  cliff: string | null;
  /** What the schedule accounts for. Equals the grant unless somebody typed less. */
  scheduled: number;
  /**
   * Units of the grant that no tranche accounts for.
   *
   * SURFACED RATHER THAN RECONCILED. Scaling hand-typed tranches to fit would
   * invent a schedule nobody wrote, and ignoring the grant's own count would make
   * two readings print different totals for one award.
   */
  short: number;
};

const byDate = (a: Tranche, b: Tranche) => a.vestsOn.localeCompare(b.vestsOn);

/**
 * A Grant's vesting on `asOf`.
 *
 * `asOf` IS AN ARGUMENT AND THERE IS NO CLOCK HERE. A cliff is a boundary, and a
 * function reading its own clock cannot be tested at one — which is what lets the
 * suite say "the day before" and "the day after" at all. The caller resolves
 * today once, on the server, so one answer serves the whole render.
 *
 * VESTING ON THE DATE COUNTS. A tranche dated today has landed; `<=` rather than
 * `<` is the difference between a reader seeing their cliff on the morning it
 * falls and seeing it the next day.
 *
 * TYPED TRANCHES BEAT DERIVED TERMS. The records module refuses to hold both, so
 * this should never arbitrate — but if it ever does, somebody typed the stated
 * one deliberately, and `source` lets the screen say which was used rather than
 * quietly picking.
 */
export function vestingOf(grant: Grant, asOf: string): Vesting {
  const stated = grant.stated.length ? [...grant.stated].sort(byDate) : null;
  const tranches = stated ?? (grant.vesting ? deriveTranches(grant.units, grant.vesting) : []);
  const source: Vesting["source"] = stated ? "stated" : grant.vesting ? "derived" : "none";

  /* `addMonths` THROWS past about 3.3 million months, so a stored cliff beyond the
     bound must not reach it: the tranches above are empty for such terms and the
     early return below discards `cliff` anyway. */
  const cliff = grant.vesting && grant.vesting.cliffMonths > 0 && !stated
    && grant.vesting.cliffMonths <= MAX_VESTING_MONTHS
    ? addMonths(grant.vesting.start, grant.vesting.cliffMonths)
    : null;

  /* NO SCHEDULE IS A STATED NOTHING, AND THAT INCLUDES TERMS THAT DERIVE NOTHING.
     A cliff past the end of a plan is terms that do not describe a schedule, and
     reporting "0 vested" for it would be as wrong as for a grant with no terms at
     all — so `source` is `"none"` here whichever way the caller arrived.

     FLATLY, NOT CONDITIONALLY. This read `tranches.length ? source : …` inside a
     branch guarded on `!tranches.length`, so the first arm could never be taken
     and the expression only ever produced `"none"` — an unreachable condition
     that read as if it preserved the caller's source, which is worse than no
     condition at all.

     `cliff` GOES TOO. Nothing renders it while the source is `"none"`, and
     returning a date beside "there is no schedule" is two answers to one
     question. `checkTerms` refuses every input that reaches here, so this branch
     is unreachable from the app — it exists because `deriveTranches` is public
     and a caller of it deserves a defined answer rather than a crash. */
  if (!tranches.length) {
    return {
      source: "none",
      tranches: [], vested: null, unvested: null, forfeited: null, proportion: null,
      liquidated: liquidatedUnits(grant), held: null,
      next: null, cliff: null, scheduled: 0, short: grant.units,
    };
  }

  /* THE CLOCK STOPS THE DAY THE READER LEFT, and everything below reads this
     rather than `asOf`. A leaving date in the FUTURE is a notice period, not a
     departure — vesting continues until it arrives, so the earlier of the two
     dates is the one that counts and no branch is needed for which. */
  const vestedTo = grant.leftOn && grant.leftOn < asOf ? grant.leftOn : asOf;
  const left = grant.leftOn !== null && grant.leftOn <= asOf;

  const vested = tranches.filter((t) => t.vestsOn <= vestedTo).reduce((n, t) => n + t.units, 0);
  const scheduled = tranches.reduce((n, t) => n + t.units, 0);
  const liquidated = liquidatedUnits(grant);

  return {
    source,
    tranches,
    vested: roundTo(vested, 6),
    liquidated,
    /* FLOORED AT ZERO. Liquidating more units than the schedule says have vested
       is a data error rather than a case — but without the floor it becomes a
       NEGATIVE held count, and then a negative Scenario value, which reads as the
       grant owing the reader money. */
    held: roundTo(Math.max(0, vested - liquidated), 6),
    /* NOTHING MORE WILL VEST FOR SOMEBODY WHO HAS GONE. The remainder is the same
       arithmetic either way; which word it goes under is the difference between
       "you might still get this" and "you did not get this". */
    unvested: left ? 0 : roundTo(scheduled - vested, 6),
    forfeited: left ? roundTo(scheduled - vested, 6) : null,
    proportion: scheduled > 0 ? roundTo((vested / scheduled) * 100, 4) : null,
    // AND THERE IS NO NEXT TRANCHE, for the same reason. A date printed under
    // "Next" for a former employer is a promise nobody made.
    next: left ? null : tranches.find((t) => t.vestsOn > asOf) ?? null,
    cliff,
    scheduled: roundTo(scheduled, 6),
    short: roundTo(grant.units - scheduled, 6),
  };
}

/**
 * The two words that carry this section's one promise.
 *
 * A CONSTANT BECAUSE THE CONDITION IS NOT DECORATION. Every other figure in this
 * app is true whatever happens next; unvested units are conditional on staying
 * employed, which is a second assumption the reader was never asked for. The way
 * that rule dies is not a wrong number — it is somebody shortening a column
 * heading to "Remaining" because it fits the layout better, on a screen where
 * nothing else would look wrong.
 *
 * SO THE HEADING IS DATA AND A TEST ASSERTS IT. A source-scan over the components
 * was written first and thrown away: three versions of it read comments as
 * markup, TypeScript comparison operators as JSX, and quotes belonging to
 * different attributes as one string — and the version that looked most thorough
 * silently missed the mutation it existed to catch. A scanner that has not been
 * aimed reports the innocent and misses the guilty, which `figure-audit.test.ts`
 * records against itself. One definition, imported by the screens, beats a
 * clever grep over them.
 *
 * WHAT THIS DOES NOT COVER, stated rather than implied: a NEW surface writing
 * "Unvested" itself instead of importing this. Nothing here can see that, and the
 * browser sweep cannot either until the database has a grant in it.
 */
export const VESTING_LABELS = {
  vested: "Vested",
  /** Never "Unvested" alone, and never "Remaining". */
  unvested: "Unvested if you stay",
  /** The clause the label above must always carry. */
  condition: "if you stay",
} as const;

/** Vesting across every Grant, and how much of the record it covers. */
export type VestingSummary = {
  /**
   * Units the schedule has vested, across every Grant.
   *
   * WHAT THE SCHEDULE SAYS, INCLUDING UNITS SINCE BOUGHT OUT. This is the Vesting
   * reading's figure: it answers "how far through my schedules am I", which does
   * not stop being true because a secondary happened.
   */
  vested: number;
  /**
   * Vested units still the reader's — `vested` minus what was liquidated.
   *
   * WHAT A SCENARIO MULTIPLIES, and the two are DIFFERENT NUMBERS after any
   * partial liquidation. Reporting both under the word "vested" is the "two right
   * numbers for one word" failure docs/concepts/design.md names: a tile reading 2,400 beside a
   * euro figure computed over 1,400 invites a division that gives a per-unit price
   * nobody could reconcile.
   */
  held: number;
  /** Conditional on staying employed. Never added to `vested`. */
  unvested: number;
  /** Grants the totals above are computed from. */
  withSchedule: number;
  /**
   * Grants left out because no schedule is on file.
   *
   * NAMED RATHER THAN COUNTED AS ZERO. The portfolio refuses to report a return
   * until every position is priced for exactly this reason: a part-covered total
   * presented as a whole one is wrong by however much was missing, and looks
   * completely normal. The screen prints this beside the total.
   */
  withoutSchedule: number;
};

export function summariseVesting(grants: readonly Grant[], asOf: string): VestingSummary {
  let vested = 0, held = 0, unvested = 0, withSchedule = 0, withoutSchedule = 0;
  for (const g of grants) {
    const v = vestingOf(g, asOf);
    if (v.vested === null) { withoutSchedule += 1; continue; }
    vested += v.vested;
    held += v.held!;
    unvested += v.unvested!;
    withSchedule += 1;
  }
  return {
    vested: roundTo(vested, 6), held: roundTo(held, 6), unvested: roundTo(unvested, 6),
    withSchedule, withoutSchedule,
  };
}

/* ------------------------------- the scenario ------------------------------ */

/* ---------------------------------------------------------------------------
   THE ONE QUESTION EVERYBODY ASKS, ANSWERED AS A CONDITION.

       Scenario value = max(0, Share price − Strike) × VESTED Units

   AND IT IS THE ONLY EURO FIGURE THIS SECTION PRODUCES, deliberately. A private
   company has no market, no quote and no feed; what makes this defensible is not
   that the app found a price but that the READER supplied one, dated, with its
   provenance — and that every figure derived from it is printed beside the guess
   it rests on.

   VESTED ONLY. Unvested Units are conditional on staying employed, which is a
   second assumption nobody was asked for. `ifYouStay` exists so the Vesting
   reading can show the other figure under its own label rather than a screen
   quietly summing the two.

   FLOORED AT ZERO. An underwater Grant is worth nothing rather than negative — a
   negative would claim that holding it costs money, which no plan here says.

   WITHHELD AND ZERO ARE DIFFERENT ANSWERS AND THE DISTINCTION IS THE PRODUCT. A
   price below the strike is worth nothing, which is a fact. No price on file is
   not a fact about the equity at all, and printing €0 for it would tell a reader
   their grant is worthless when what happened is that nobody has said what the
   company is worth.

   NOTHING BELOW IS EVER STORED. The assumption is an input and is persisted; the
   figures are derived on read, because a conditional number that survives in a
   database outlives the sentence that qualified it. `equity-price.test.ts`
   asserts there is nowhere to put one.
--------------------------------------------------------------------------- */

/** Where a Share price came from. Ranked, because they are not equally good. */
export type PriceSource = "round" | "secondary" | "estimate";

/**
 * The three, best first.
 *
 * RANKED THE WAY PROPERTY ALREADY RANKS `valueBasis`, and for the same reason: a
 * figure somebody paid outranks a figure somebody offered, which outranks a
 * figure somebody guessed. Only one is ever on file, so the order is not used to
 * choose between them — it is used to say how far to trust the one there is.
 */
export const PRICE_SOURCES: ReadonlyArray<{
  key: PriceSource; label: string; blurb: string;
}> = [
  {
    key: "round", label: "Round price",
    blurb: "The price per share of a funding round, from the letter or the announcement.",
  },
  {
    key: "secondary", label: "Secondary offer",
    blurb: "A price somebody actually bid for existing shares. Not a round, but a real offer.",
  },
  {
    key: "estimate", label: "Estimate",
    blurb: "Your own figure. Honest, and the weakest of the three — the screen says so.",
  },
];

const SOURCE_BY_KEY = new Map(PRICE_SOURCES.map((s) => [s.key, s]));

export const isPriceSource = (v: unknown): v is PriceSource =>
  typeof v === "string" && SOURCE_BY_KEY.has(v as PriceSource);

export const priceSourceLabel = (s: PriceSource) => SOURCE_BY_KEY.get(s)!.label;

/**
 * The reader's dated guess at what one share is worth.
 *
 * `sharePrice` IS ALWAYS PRESENT AND MAY BE DERIVED. A reader is told "we raised
 * at €400m", not "€10 a share", so a valuation and a fully-diluted share count
 * are accepted and divided here — making the reader do that division is asking
 * them to do the arithmetic this app exists to do.
 */
export type Assumption = {
  /** Per share, in `currency`. */
  sharePrice: number;
  /**
   * What the price is denominated in.
   *
   * IT HAS TO MATCH THE GRANT'S, and `scenarioOf` withholds rather than converts
   * when it does not. Subtracting a strike in one currency from a price in
   * another produces a number that means nothing and looks entirely fine — the
   * non-negotiable this codebase repeats. Converting silently would be worse
   * still: it would pick a date to convert on, and the only defensible date is
   * one the reader has not been asked about.
   */
  currency: string;
  /** `YYYY-MM-DD`. Printed wherever the figure is; nothing ever refreshes it. */
  on: string;
  /**
   * True for a what-if the reader is trying on, rather than a price on file.
   *
   * THE DATE ON ONE OF THESE IS BORROWED AND MEANS NOTHING. A what-if is a
   * question rather than a claim about a day, but `on` is not optional — so the
   * flag is what stops the borrowed date being printed as provenance or, worse,
   * used to look up an FX rate. Nothing provisional may be converted or stored;
   * `GrantDetail` is the only thing that makes one and it keeps it in component
   * state.
   */
  provisional?: boolean;
  source: PriceSource;
  /**
   * The denominator, where the reader gave one. Null for a bare price.
   *
   * Kept so ownership can be DERIVED rather than typed — see `ownershipOf`.
   */
  fullyDilutedShares?: number | null;
};

/** What a reader may have recorded. Either form, or neither. */
export type AssumptionInput = {
  sharePrice?: number | null;
  valuation?: number | null;
  fullyDilutedShares?: number | null;
  /** Defaults to EUR, as every currency column in this schema does. */
  currency?: string | null;
  on?: string | null;
  source?: PriceSource | null;
};

/**
 * An assumption, or null where what was recorded cannot make one.
 *
 * NULL RATHER THAN A PARTIAL ONE, which is the same rule the vesting terms keep.
 * A valuation with no share count cannot become a price; an undated price is the
 * one thing this section refuses to have, because the date is what stops an
 * eighteen-month-old guess reading as current.
 */
export function assumptionFrom(input: AssumptionInput | null | undefined): Assumption | null {
  if (!input) return null;
  const { on, source } = input;
  if (!on || !source || !isPriceSource(source)) return null;

  const shares = input.fullyDilutedShares ?? null;
  const price = input.sharePrice != null
    ? input.sharePrice
    : input.valuation != null && shares != null && shares > 0
      ? input.valuation / shares
      : null;

  if (price == null || !Number.isFinite(price) || price < 0) return null;
  return {
    sharePrice: price, currency: (input.currency || "EUR").toUpperCase(),
    on, source, fullyDilutedShares: shares,
  };
}

/**
 * What share of the company a holding is, as a percentage.
 *
 * DERIVED, NEVER TYPED. Typed, the percentage and the share count can disagree —
 * and the one that decides a payout is the count, so a hand-entered percentage
 * is a second answer that wins on the screen and loses in the arithmetic.
 *
 * Null with no denominator, and null rather than Infinity at zero.
 */
export function ownershipOf(units: number, fullyDilutedShares: number | null | undefined): number | null {
  if (!fullyDilutedShares || fullyDilutedShares <= 0) return null;
  return roundTo((units / fullyDilutedShares) * 100, 6);
}

/** The reason the hero gives when nobody has said what the company is worth. */
export const NO_PRICE = "needs a share price; nothing prices a private company";

/** The reason when the price is there and the vested count is not. */
export const NO_SCHEDULE = "needs a vesting schedule — this counts vested units only";

/** The reason when the price and the grant are denominated differently. */
export const currencyMismatch = (price: string, grant: string) =>
  `the share price is in ${price} and this grant is in ${grant} — record the price in the plan's currency`;

/** One Grant's Scenario, in the Grant's own currency. */
export type Scenario = {
  /**
   * The figure, or null when an input is missing. NEVER a zero standing in for
   * "unknown" — see `withheld`.
   */
  value: number | null;
  /** Why there is no figure. Present exactly when `value` is null. */
  withheld?: string;
  /**
   * What every Unit would come to at this price, vested or not.
   *
   * SEPARATE AND NEVER ADDED TO `value`. It carries the second assumption — that
   * the reader stays — and exists so the Vesting reading can show it under a
   * label that says so.
   */
  ifYouStay: number | null;
  /**
   * Units the figure was computed over: vested and NOT already liquidated.
   *
   * NAMED `held` RATHER THAN `vested`, because after a partial liquidation they
   * are different numbers and the shorter word belongs to the schedule's answer.
   */
  held: number | null;
  /** True when the price has not cleared the plan's hurdle. */
  belowHurdle: boolean;
  /**
   * True when the Grant is over and produced nothing — cancelled or expired.
   *
   * A ZERO WITH A REASON. The figure is nought whatever the share price is, and a
   * reader whose plan was wound up does not want to be shown what it WOULD have
   * come to; the screen says which of the two nothings this is.
   */
  endedWithNothing: boolean;
  /** The Grant's currency. Conversion to base happens outside this module. */
  currency: string;
  /** The guess this rests on, so no screen can print the figure without it. */
  assumption: Assumption | null;
};

/**
 * A Grant's Scenario value under a stated assumption, on a stated day.
 *
 * `asOf` AND `assumption` ARE BOTH ARGUMENTS AND NEITHER IS READ FROM ANYWHERE.
 * The vested count moves with the day and the figure moves with the guess, and a
 * function that fetched either could not be tested at a boundary or against a
 * price nobody has stored.
 *
 * IN THE GRANT'S OWN CURRENCY. A dollar-denominated grant stays in dollars here;
 * converting is the read model's job, at the rate on the ASSUMPTION's date, which
 * is a fact about the world this module cannot reach. Same division of labour as
 * Property's `baseValue`.
 */
export function scenarioOf(
  grant: Grant, assumption: Assumption | null, asOf: string,
): Scenario {
  const base = {
    ifYouStay: null, held: null, belowHurdle: false, endedWithNothing: false,
    currency: grant.currency, assumption,
  };

  /* AN ENDED GRANT IS NOUGHT BEFORE ANYTHING ELSE IS ASKED. Cancelled and expired
     grants produced nothing and no price can change that — and this is the case
     where a Scenario would be actively misleading rather than merely conditional.
     Checked before the price, so a grant that ended is nought even where nobody
     has said what a share is worth: "your wound-up plan needs a share price" is
     not a sentence anybody needs. */
  if (hasEnded(grant.state) && !GRANT_STATES.find((x) => x.key === grant.state)!.paid) {
    return { ...base, value: 0, ifYouStay: 0, endedWithNothing: true };
  }

  /* AND A GRANT THAT CONVERTED INTO MONEY IS NOT PRICED ON UNITS IT NO LONGER HAS.

     THE FAULT IS THE GAP, NOT THE STATE. Where the payouts account for every
     vested unit, `held` is nought and the ordinary arithmetic below already
     answers nought — which is correct and says something: worth nothing more.
     What was wrong was the other case. A grant marked liquidated whose payouts
     are NOT on file still had its full vested count, so the app priced units that
     had already been bought out, at a share price dated after the acquisition,
     and put the result in a hero beside a live grant from another employer. Found
     on real data: two fully bought-out awards reported as most of a six-figure
     scenario, months after the money was settled.

     WITHHELD, NOT ZEROED. Nought would say the grant came to nothing when it came
     to a settled amount nobody has typed in yet, and the reason says which units
     are unaccounted for so the sentence is actionable rather than merely a
     refusal. */
  if (hasEnded(grant.state)) {
    const held = vestingOf(grant, asOf).held ?? 0;
    if (held > 0) {
      return {
        ...base,
        value: null,
        held,
        withheld: `this grant converted into money, but no payout on file accounts for `
          + `${roundTo(held, 4)} of its units — what it paid is a fact, not a scenario`,
      };
    }
  }


  if (!assumption) return { ...base, value: null, withheld: NO_PRICE };

  /* SURFACED, NOT RESOLVED. A price in dollars against a strike in euros is two
     currencies in one subtraction — the number would look completely ordinary and
     mean nothing. Converting here instead would need a date, and the only date
     that could be defended is one the reader was never asked about. */
  if (assumption.currency !== grant.currency) {
    return {
      ...base, value: null,
      withheld: currencyMismatch(assumption.currency, grant.currency),
    };
  }

  const vesting = vestingOf(grant, asOf);
  if (vesting.held === null) return { ...base, value: null, withheld: NO_SCHEDULE };

  /* THE HURDLE IS CHECKED BEFORE THE STRIKE AND SHORT-CIRCUITS IT. Below it the
     plan pays nothing AT ALL — not the strike arithmetic scaled down, and not
     the difference from the hurdle. Getting that wrong is optimistic, which is
     the worse direction for a figure somebody might resign over. */
  const belowHurdle = grant.hurdle != null && assumption.sharePrice < grant.hurdle;
  const perUnit = belowHurdle
    ? 0
    : Math.max(0, assumption.sharePrice - (grant.strike ?? 0));

  return {
    ...base,
    belowHurdle,
    /* `held`, NOT `vested`. The units already bought out became money the app
       counts as cash; pricing them again would be the same euro twice. */
    held: vesting.held,
    value: roundTo(perUnit * vesting.held, 6),
    /* EVERY UNIT AWARDED — UNLESS THE READER HAS LEFT, in which case there are no
       more to come. "If you stay" is a question with no meaning for somebody who
       has already gone, and answering it anyway quotes them money contingent on a
       job they no longer have. What they hold IS the whole of it. */
    ifYouStay: roundTo(
      perUnit * Math.max(0, (grant.leftOn && grant.leftOn <= asOf
        ? (vesting.vested ?? 0)
        : grant.units) - vesting.liquidated),
      6,
    ),
  };
}

/* NO `summariseScenario`, THOUGH ONE WAS WRITTEN AND TESTED. It took a single
   `Assumption` and applied it to every Grant — which cannot be right, because a
   price is a fact about a COMPANY and a reader with three employers has three of
   them. Its tests passed by construction, on a shape the app never produces. The
   real total is `equityPresentation` in `lib/equity-present.ts`, which resolves
   each grant against its own employer's price and converts each at that price's
   date. A function that is only correct for the case the tests happened to build
   is worse than no function. */

/* ------------------------------- the timeline ------------------------------ */

/**
 * Where a Grant is, positioned on a dated axis.
 *
 * VESTING IS A THING THAT HAPPENS OVER YEARS AND THE FIRST VERSION OF THIS
 * SECTION DREW IT AS A TABLE. A reader asking "how far through am I" was handed a
 * count and a percentage and left to picture four years themselves.
 *
 * THE AXIS IS TIME AND THE FILL IS VESTING, and keeping those apart is the whole
 * design. `vestedTo` is the last tranche that has LANDED; `todayAt` is today.
 * Before a cliff those are wildly different, and a bar that filled with the
 * calendar would show a year of progress on a grant the reader owns none of —
 * which is the implication khipu-private#49 spends a paragraph forbidding in words. Drawn
 * this way the gap between the fill and the mark IS the cliff.
 *
 * PERCENTAGES RATHER THAN PIXELS, because the component that draws this has to
 * survive a phone and a 1440px card, and geometry that cannot be unit-tested is
 * geometry nobody checks at a boundary.
 */
export type VestingTimeline = {
  /** `YYYY-MM-DD`. The first tranche's date, or the terms' start. */
  start: string;
  /** `YYYY-MM-DD`. Fully vested. */
  end: string;
  /** When the cliff falls, for a derived schedule that has one. */
  cliff: string | null;
  /** 0–100. Where the filled bar ends: the last tranche that has landed. */
  vestedTo: number;
  /** 0–100, clamped onto the axis rather than running off either end. */
  todayAt: number;
  /** 0–100, or null where the plan states no cliff. */
  cliffAt: number | null;
  /** The years the axis crosses, and where each falls on it. */
  ticks: Array<{ label: string; at: number }>;
  /** True once the last tranche is behind `asOf`. */
  complete: boolean;
};

/**
 * The geometry, or null where there is no schedule to draw.
 *
 * NULL RATHER THAN AN EMPTY TRACK. A bar at zero on an axis with no dates reads
 * as "vested nothing", and the truth is that nobody has said — the same
 * distinction every other figure in this module keeps.
 */
export function timelineOf(grant: Grant, asOf: string): VestingTimeline | null {
  const v = vestingOf(grant, asOf);
  if (!v.tranches.length) return null;

  const start = grant.vesting?.start ?? v.tranches[0]!.vestsOn;
  const end = v.tranches.at(-1)!.vestsOn;
  const span = daysUntil(end, start);

  /* A SINGLE-TRANCHE SCHEDULE HAS NO LENGTH — a cliff equal to the whole period
     is one date — and dividing by it gave NaN across the whole chart. It draws
     as a point: either wholly ahead or wholly done. */
  const at = (date: string) => (span <= 0
    ? (date >= end ? 100 : 0)
    : Math.max(0, Math.min(100, (daysUntil(date, start) / span) * 100)));

  const landed = v.tranches.filter((t) => t.vestsOn <= asOf).at(-1);
  const cliff = v.cliff;

  /* THE YEARS THE AXIS CROSSES, from the start's year to the end's. Fewer marks
     than a month scale and enough to place a date — the same judgement the
     commitment timeline makes about how much axis a reader actually reads. */
  const firstYear = Number(start.slice(0, 4));
  const lastYear = Number(end.slice(0, 4));
  const ticks = Array.from({ length: Math.max(1, lastYear - firstYear + 1) }, (_, i) => {
    const year = firstYear + i;
    return { label: String(year), at: at(`${year}-01-01` > start ? `${year}-01-01` : start) };
  });
  // The last year's tick belongs at the end of the axis, not at its 1 January.
  if (ticks.length > 1) ticks[ticks.length - 1]!.at = at(end);

  return {
    start,
    end,
    cliff,
    vestedTo: landed ? at(landed.vestsOn) : 0,
    todayAt: at(asOf),
    cliffAt: cliff ? at(cliff) : null,
    ticks,
    complete: asOf >= end,
  };
}

/* -------------------------------- the curve -------------------------------- */

/** What the grant is worth at one vesting date, under one stated price. */
export type CurvePoint = {
  /** `YYYY-MM-DD`, a tranche date. */
  on: string;
  /** Units vested by then and still held, so already-liquidated ones are out. */
  units: number;
  /** Those units at the stated price. */
  value: number;
  /** Whether this date is behind `asOf`. What is drawn solid rather than hollow. */
  landed: boolean;
};

/**
 * The Scenario value at each vesting date, at ONE price held flat.
 *
 * THE CURVE MOVES BECAUSE UNITS VEST, AND FOR NO OTHER REASON. That is the whole
 * claim, and it is what separates this from the chart it is modelled on: the
 * comparable's "value by end of vesting" implies the same future share price for
 * two grants of different sizes and different end dates — one company-wide growth
 * guess, applied silently, with the multiple nowhere on screen. Its bars climb
 * for years after the last unit vests, which only a rising price can explain.
 *
 * HERE THE PRICE IS AN ARGUMENT AND IS HELD FLAT. A reader who wants to see a
 * higher one passes a higher one and gets the same schedule redrawn — khipu-private#46's story
 * 32, and the figure is theirs rather than the app's. Nothing is stored.
 *
 * ALREADY-LIQUIDATED UNITS ARE OUT, on the same reasoning as the Scenario itself:
 * they became money the app counts as cash, and pricing them again would draw the
 * same euro twice.
 */
export function valueOverTime(
  grant: Grant, assumption: Assumption | null, asOf: string,
): CurvePoint[] {
  if (!assumption || assumption.currency !== grant.currency) return [];

  const v = vestingOf(grant, asOf);
  if (!v.tranches.length) return [];

  /* ---------------------------------------------------------------------------
     THE CURVE STOPS THE DAY THE READER LEFT, AND IT DID NOT.

     `vestingOf` and `scenarioOf` both learned about a leaving date; this did not,
     so the chart went on drawing tranches for years after the reader had gone.
     Found in testing and it was not subtle: a schedule left years ago drew on
     into the future, so the all-grants chart ended at roughly double a tile
     that was right — and the caption, trying to explain the gap, blamed the
     schedules for covering more units than were granted. It was the same units,
     drawn past the day they stopped being earned.

     THE TILE IS THE ONE THAT WAS RIGHT. `ifYouStay` collapses to what a leaver
     holds, because there is no staying left to do; the curve has to end in the
     same place or the card contradicts itself. */
  const tranches = grant.leftOn
    ? v.tranches.filter((t) => t.vestsOn <= grant.leftOn!)
    : v.tranches;
  if (!tranches.length) return [];

  /* AN ENDED GRANT IS A FLAT NOTHING, and the curve still has its dates — a
     cancelled plan's shape is part of the reader's history, and an empty chart
     would say less than a chart of noughts with the state beside it. */
  const ended = hasEnded(grant.state) && !STATE_BY_KEY.get(grant.state)!.paid;
  const belowHurdle = grant.hurdle != null && assumption.sharePrice < grant.hurdle;
  const perUnit = ended || belowHurdle
    ? 0
    : Math.max(0, assumption.sharePrice - (grant.strike ?? 0));

  let cumulative = 0;

  return tranches.map((t) => {
    cumulative += t.units;
    /* A PAYOUT COMES OFF FROM THE DAY IT ARRIVED, not off the whole curve. The
       first version subtracted every liquidation from every point, which rewrote
       history: a secondary in February drew the January bar at zero and marked it
       SOLID — the encoding that means "this actually happened" — telling the
       reader they held nothing on a date they held a thousand units. The date is
       in the row; it was simply not being read.
 
       Floored, so a payout larger than what had vested by then draws nothing
       rather than a negative bar. */
    const soldBy = grant.liquidations
      /* THE DATE THE UNITS LEFT: when the money arrived if it has, and when it is
         due if it has not. An agreed payout has already taken the units; only the
         cash is outstanding, so the curve must stop counting them either way. */
      .filter((l) => (l.receivedOn ?? l.dueOn ?? "9999-12-31") <= t.vestsOn)
      .reduce((n, l) => n + l.units, 0);
    const held = Math.max(0, cumulative - soldBy);
    return {
      on: t.vestsOn,
      units: roundTo(held, 6),
      value: roundTo(perUnit * held, 6),
      landed: t.vestsOn <= asOf,
    };
  });
}

/**
 * Several grants' curves, added up on one axis.
 *
 * A STEP FUNCTION, NOT AN INTERPOLATION, and that is the whole subtlety. Two
 * grants vest on different days, so the merged axis has dates one of them has
 * never heard of — and on those dates that grant is worth what it was worth at
 * its own last tranche, not something between two of them. Interpolating would
 * invent value on days nothing vested, which is exactly the move this section
 * refuses everywhere else.
 *
 * `landed` IS TRUE ONLY WHERE EVERY CONTRIBUTING SERIES HAS LANDED, because the
 * bar is drawn solid to mean "this has happened" and a date where one grant has
 * vested and another has not is a date that has partly happened. Solid would
 * overclaim; hollow is the honest half.
 *
 * PURE, AND THE CONVERSION IS NOT ITS JOB. Every series must already be in one
 * currency — summing a dollar curve and a euro one would produce a shape that
 * means nothing and looks fine. `equity-present.ts` converts first.
 */
export function mergeCurves(series: readonly CurvePoint[][]): CurvePoint[] {
  const dates = [...new Set(series.flatMap((s) => s.map((p) => p.on)))].sort();
  if (!dates.length) return [];

  return dates.map((on) => {
    let units = 0, value = 0, landed = true;
    for (const s of series) {
      /* THE LAST POINT AT OR BEFORE THIS DATE. Before a series starts it
         contributes nothing, which is right: a grant awarded next year is worth
         nothing on a date that precedes it. */
      let held: CurvePoint | undefined;
      for (const p of s) {
        if (p.on > on) break;
        held = p;
      }
      if (!held) continue;
      units += held.units;
      value += held.value;
      if (!held.landed) landed = false;
    }
    return { on, units: roundTo(units, 6), value: roundTo(value, 6), landed };
  });
}
