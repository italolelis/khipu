import { conflictsAmong, type ProvisionItem } from "./provision";

/* ---------------------------------------------------------------------------
   The PROJECTED POT (khipu-private#65): what Funded and Reported provision is expected to be
   worth at a retirement date, conditional on three assumptions that come back
   beside the figure.

   PURE, LIKE `provisionFrom` BESIDE IT: no scope, no clock (`today` is an
   argument), no database, no FX table. It is fed items already in the reporting
   currency, so a client component may import it and re-run it on every keystroke
   without the rate table ever being serialised (see `property/present.ts`).

   THE ASSUMPTIONS ARE PART OF THE RESULT, ON BOTH BRANCHES. `assumptions` is
   returned whether the projection succeeded or refused, so a view cannot print
   the pot without being handed what produced it, and cannot print a refusal
   without the inputs the reader may change to cure it. A real return buried in
   a settings page is a fiction with a confidence interval of nothing.

   REAL RETURN MEANS TODAY'S MONEY. The rate is net of inflation, so every figure
   here is in what today's money buys then; `basis: "todays-money"` says so as
   data, and khipu-private#66 (a shortfall against spending in today's money) compares like
   with like because of it. No inflation figure exists in this module on purpose:
   guessing one is a statement about a future this app does not know.

   THE FORMULA. With annual real return r and m = (1 + r)^(1/12) - 1:
     part      = value * (1 + r)^(years from the figure's date to retirement)
     funding   = c * ((1 + m)^n - 1) / m      (c * n when m = 0)
   n is the calendar months from today to retirement, c the monthly funding, paid at the
   end of each month. A Reported value compounds from the day the PROVIDER gave
   it, because that is the day it was true; a Funded account is read live and
   compounds from today. The pot is the sum of the parts and the funding.

   IT REFUSES, and the reasons are the design:
     - no retirement date, or one that is not after today
     - nothing recorded, or nothing worth anything with no funding assumed
     - a Funded pension with an unpriced holding: it is projected from market value
       and never from cost, and never as zero
     - the same plan recorded as a Reported pension AND a Funded one: summed they
       would count it twice, and which is right is the reader's to say
     - a pension that cannot be valued (no exchange rate): a part-valued pot
       set against a full one is a figure that is simply wrong
     - a Reported pension with no value date: one value with no day it was true
       cannot be grown forward, and "from today" would pass an old statement off
       as current. This is the single-value case — never extrapolated.
     - a value date in the future, or a return that is not a rate
   STATE PROVISION IS NOT AN INPUT. It is income arriving, not a pot, and has no
   type in common with `ProvisionItem`; it feeds the shortfall (khipu-private#66).
--------------------------------------------------------------------------- */

export type ProjectionAssumptions = {
  /** Annual return net of inflation, in percent. 3 means 3%. */
  realReturn: number;
  /** Paid in each month from today, in today's money, reporting currency. */
  monthlyFunding: number;
  /** `YYYY-MM-DD`, or null when none has been given. */
  retirementDate: string | null;
};

export type ProjectedPart = {
  id: string;
  name: string;
  basis: "reported" | "funded";
  /** What it is worth now: market value for a Funded pension, the provider's figure for a Reported one. */
  today: number;
  /** What it grows to by the retirement date, with no funding. */
  projected: number;
};

export type ProjectionRefusal =
  | "no-retirement-date" | "date-not-ahead" | "no-provision" | "provision-unvalued"
  | "pension-conflict" | "reported-undated" | "reported-future-dated" | "nothing-to-project" | "bad-assumption";

export type Projection =
  | {
      kind: "projected";
      /** The pot at the retirement date, in today's money. Never stored, never summed. */
      pot: number;
      /** The part of the pot that is today's holdings grown, apart from the funding. */
      fromHoldings: number;
      /** The part of the pot that is the funding, with its own growth. */
      fromFunding: number;
      parts: ProjectedPart[];
      assumptions: ProjectionAssumptions & { retirementDate: string };
      /** `todays-money` because the rate is real; named so no view has to assume it. */
      basis: "todays-money";
      asOf: string;
      months: number;
    }
  | { kind: "refused"; reason: ProjectionRefusal; why: string; assumptions: ProjectionAssumptions; asOf: string };

const MS_PER_DAY = 86_400_000;
const DAYS_PER_YEAR = 365.2425;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

const dayNumber = (iso: string): number => Date.parse(`${iso}T00:00:00Z`) / MS_PER_DAY;
const validDate = (iso: string): boolean => ISO.test(iso) && Number.isFinite(dayNumber(iso));

/** Calendar months, with the leftover days as a fraction: Jan 1 to Jan 1 is exactly 12, not 11.99. */
const monthsBetween = (from: string, to: string): number => {
  const [fy, fm, fd] = from.split("-").map(Number) as [number, number, number];
  const [ty, tm, td] = to.split("-").map(Number) as [number, number, number];
  return (ty - fy) * 12 + (tm - fm) + (td - fd) / (DAYS_PER_YEAR / 12);
};

/**
 * What 1 paid in at the end of each of `months` months grows to, at an annual real
 * return in percent. THE ONE FORMULA FOR FUNDING (the header's `funding`): the
 * projection multiplies its assumed monthly funding by it, and the retirement-gap
 * candidate (khipu-private#294) divides a needed pot by it, so the two cannot disagree.
 */
export function fundingFactor(realReturn: number, months: number): number {
  const m = Math.pow(1 + realReturn / 100, 1 / 12) - 1;
  return m === 0 ? months : (Math.pow(1 + m, months) - 1) / m;
}

/** What a recorded provision grows to by `retirementDate`, and what it adds up to. */
export function projectPot(input: {
  provision: ProvisionItem[];
  assumptions: ProjectionAssumptions;
  /** `YYYY-MM-DD`, passed in so the function has no clock. */
  today: string;
}): Projection {
  const { provision, assumptions, today } = input;
  const refuse = (reason: ProjectionRefusal, why: string): Projection =>
    ({ kind: "refused", reason, why, assumptions, asOf: today });

  const { realReturn, monthlyFunding, retirementDate } = assumptions;
  if (!Number.isFinite(realReturn) || realReturn <= -100) {
    return refuse("bad-assumption", "the real return is not a rate that can be compounded");
  }
  if (!Number.isFinite(monthlyFunding) || monthlyFunding < 0) {
    return refuse("bad-assumption", "the assumed funding is not an amount that can be paid in");
  }
  if (!retirementDate || !validDate(retirementDate)) {
    return refuse("no-retirement-date", "no retirement date is set, so there is nothing to project to");
  }
  const todayN = dayNumber(today);
  const years = (dayNumber(retirementDate) - todayN) / DAYS_PER_YEAR;
  if (years <= 0) return refuse("date-not-ahead", "the retirement date is not after today");

  if (provision.length === 0) {
    return refuse("no-provision", "no pension is recorded, so there is nothing to grow");
  }
  const unvalued = provision.filter((p) => p.value === null);
  if (unvalued.length > 0) {
    return refuse("provision-unvalued",
      `${unvalued.map((p) => p.name).join(", ")} cannot be valued, and a pot that quietly left it out would read as smaller than it is`);
  }
  const conflicts = conflictsAmong(provision);
  if (conflicts.length > 0) {
    return refuse("pension-conflict",
      `${[...new Set(conflicts.map((c) => c.reported.name))].join(", ")} is recorded both as a reported pension and as a funded one, `
      + "and a pot that added both would count it twice; remove one of them");
  }
  /* A FUNDED PENSION IS GROWN FROM WHAT IT IS WORTH, never from what was paid for it.
     `value` is cost until something prices it; compounding that forward is a
     backtest of nothing, and treating an unpriced fund as zero would be worse.
     So an unpriced fund refuses, by name. */
  const unpriced = provision.filter((p) => p.basis === "funded" && p.marketValue === null);
  if (unpriced.length > 0) {
    return refuse("provision-unvalued",
      `${unpriced.map((p) => p.unpriced.length > 0 ? `${p.name} (${p.unpriced.join(", ")})` : p.name).join("; ")} `
      + "has no market value yet, and growing what was paid instead would project the wrong pot");
  }
  const undated = provision.find((p) => p.basis === "reported" && !p.valueDate);
  if (undated) {
    return refuse("reported-undated",
      `${undated.name} has a value but no date it was given for; a single value with no day it was true cannot be grown forward`);
  }
  const future = provision.find((p) => p.basis === "reported" && p.valueDate && p.valueDate > today);
  if (future) return refuse("reported-future-dated", `${future.name} is dated after today`);

  const growth = 1 + realReturn / 100;
  const parts: ProjectedPart[] = provision.map((p) => {
    const now = p.basis === "funded" ? p.marketValue! : p.value!;
    const from = p.basis === "reported" && p.valueDate ? dayNumber(p.valueDate) : todayN;
    const span = (dayNumber(retirementDate) - from) / DAYS_PER_YEAR;
    return {
      id: p.id, name: p.name, basis: p.basis, today: now,
      projected: now * Math.pow(growth, span),
    };
  });
  const fromHoldings = parts.reduce((s, p) => s + p.projected, 0);

  const months = monthsBetween(today, retirementDate);
  const fromFunding = monthlyFunding === 0 ? 0 : monthlyFunding * fundingFactor(realReturn, months);

  if (fromHoldings === 0 && fromFunding === 0) {
    return refuse("nothing-to-project", "what is recorded is worth nothing and no funding is assumed");
  }
  return {
    kind: "projected", pot: fromHoldings + fromFunding, fromHoldings, fromFunding, parts,
    assumptions: { realReturn, monthlyFunding, retirementDate },
    basis: "todays-money", asOf: today, months,
  };
}
