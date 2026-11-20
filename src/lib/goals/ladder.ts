import { addMonths } from "@/lib/holding-period";
import type { Jurisdiction } from "@/lib/tax/types";
import { DEFAULT_PREFERENCES } from "@/lib/preferences";
import { LIQUID_KINDS, type FinanceData } from "@/lib/schema";
import type { Projection } from "./projection";
import { EMERGENCY_BUILD_MONTHS, type CashContext } from "./reach";
import { contributionToClose, type Shortfall, type ShortfallWithheld } from "./shortfall";
import { money } from "@/lib/format";
import { idlePlan, type IdleInvest, type IdlePlan } from "./idle-plan";
import { SINKING_WINDOW_MONTHS, SOURCE_NOUN, type KnownPayment, type SinkingFund } from "./sinking";

/* ---------------------------------------------------------------------------
   The ladder: which Goals a reader COULD take up, with figures, in an order.

   PURE, AND THE MODEL IS NOT HERE. Every figure a proposal may carry is produced
   in this file and handed over finished; the model later chooses among these and
   explains, and a figure it names that is not a candidate's is dropped. No Scope,
   no database, no clock of its own: `today` is a parameter.

   THE RUNGS, IN ORDER, each fed by what the one above left of the surplus:
     1. the emergency fund — capacity is not tolerance, so an aggressive reader
        with no buffer still gets this first;
     1a. a better rate for cash (khipu-private#300): a one-off move of cash the reader KEEPS as cash
        to the best-paying liquid account they already hold. Costs nothing and earns
        more, so it sits right after the emergency fund (see its block below);
     1b. debt at or above `highInterestRate`, highest rate first (khipu-private#293): a repayment
        is a certain return at the debt's rate, so it precedes every way of investing;
     1b'. known large payments (khipu-private#299): each property payment above two months of living
        cost and due within the year, earliest due date first, saved for by its date;
     1c. sinking funds (khipu-private#294): the next twelve months of bills that come less often than
        monthly, set aside a twelfth at a time, from known charges only;
     1d. the retirement gap (khipu-private#294): the extra monthly contribution that closes khipu-private#66's
        shortfall by the retirement date, at the projection's own real return;
     2. tax-advantaged space, only where the jurisdiction pack dates a savings
        wrapper (`Allowance.wrapper`). The `XX` pack has none, so nothing is said;
     3. long-horizon saving from whatever surplus remains. None when that is not
        positive: a candidate asking for money that is not there is the failure.

   THE SURPLUS AND LIVING COST ARE NOT DEFINED HERE. `cash` is the same
   `CashContext` khipu-private#61's reach reads (`cashContextFrom`, over `computeCashPosition`),
   and the buffer is drawn from it the way `allocate` draws it: the gap spread
   over `EMERGENCY_BUILD_MONTHS`, never more than the surplus. A second definition
   would let the page that proposes a Goal and the verdict on it disagree.

   OMITTED, NOT MARKED: a met buffer, and anything an existing Goal already is.
   A duplicate is a Goal with the candidate's name, because accepting a candidate
   creates a Goal carrying exactly that name — the only link between the two.
   THAT NAME MATCH IS A LIMITATION, NOT A TRUTH: a Goal renamed or hand-made under
   a different name does not suppress its candidate, and one that shares a name
   suppresses it whatever its target. It is tolerable for the optional rungs. It is
   NOT applied to the emergency fund, whose only suppressor is a met buffer.

   NO FIGURE IN A SENTENCE beyond what `basis` states: each basis line names what
   the figure rests on in words a reader can check against their own data.
--------------------------------------------------------------------------- */

/**
 * Extra emergency cover per person who depends on the reader's income, as a
 * fraction of the base buffer: 1 dependant means 1.25 x the months.
 *
 * NO PUBLISHED RULE EXISTS FOR THIS, and the comment says so rather than
 * borrow authority. Planners agree on the direction (more people relying on one
 * income means a longer runway is wanted) and give ranges for the base months,
 * not a per-dependant factor. A quarter is a conservative, clearly labelled
 * choice: it moves a six-month buffer to seven and a half for one dependant,
 * which is visible, and it is stated beside the figure so the reader can
 * disagree. Living cost already includes what dependants cost to keep; this is
 * about the longer search an income gap takes, which is why it scales months.
 */
export const DEPENDANT_BUFFER_STEP = 0.25;

/** The long-horizon candidate's default look-ahead when none is given. A default. */
export const DEFAULT_LADDER_HORIZON_YEARS = 15;

/**
 * Months a debt candidate is dated out, and so what it asks of the surplus each
 * month (balance / this). Twelve is a round, visible horizon, not a published
 * rule; the card states the balance and the rate, which are the facts.
 */
export const DEBT_PAYOFF_MONTHS = 12;

/**
 * The longest payoff the ladder will state. Fifty years: a debt that would take
 * longer at what is left each month is reported as not applicable rather than
 * given a date nobody could mean. A cap on what is worth saying, not a rule.
 */
export const DEBT_MAX_MONTHS = 600;

/**
 * The least a better-paying account must beat the current one by, in percentage
 * points a year, before a move is worth proposing. KHIPU'S OWN DEFAULT, not a
 * published rule: below half a point the yearly gain on a typical balance is
 * smaller than the effort of a transfer and the rounding in a stated rate, and a
 * card that says "move it for 0.1% more" is noise. The reader sees both rates and
 * the gain, and can disagree.
 */
export const MIN_RATE_GAP = 0.5;

const EPS = 0.005;

/* `high-interest-debt` and `idle-cash` are produced by khipu-private#293; they exist here so the
   validator's order rules (`proposals.ts`) can be written and tested against them. */
export type CandidateKind =
  | "emergency" | "better-rate" | "high-interest-debt" | "sinking-fund" | "retirement-gap"
  | "known-payment" | "tax-advantaged" | "idle-cash" | "long-horizon";

/**
 * WHAT A READER CALLS EACH KIND. One place, so every screen that names a kind says
 * the same words and a new kind (khipu-private#294) cannot reach the UI as a raw slug. The
 * sentences beside them are the `reason`s below, and they are written for someone
 * who knows no finance terms: none of this file's own words (rung, target,
 * candidate, surplus, wrapper...) appears in one, and a test reads every reason
 * for them.
 */
export const KIND_TITLE: Record<CandidateKind, string> = {
  emergency: "Emergency fund",
  "better-rate": "Moving cash to a better rate",
  "high-interest-debt": "Paying off expensive debt",
  "sinking-fund": "Saving for bills that don't come every month",
  "known-payment": "Saving for a big payment you know is coming",
  "retirement-gap": "Topping up your retirement savings",
  "tax-advantaged": "Saving with tax benefits",
  "idle-cash": "Investing spare cash",
  "long-horizon": "Long-term saving",
};

/** The words a `reason` must never contain: Khipu's internal vocabulary. */
export const INTERNAL_WORDS = [
  "dated", "wrapper", "target", "candidate", "ladder", "basis", "surplus", "rung",
  "horizon", "round horizon", "published rule", "remaining surplus", "one-off move", "settings",
  "better-rate", "high-interest-debt", "sinking-fund", "known-payment", "retirement-gap", "tax-advantaged", "idle-cash", "long-horizon",
] as const;

/** A kind the ladder considered and did not offer, and the condition that ruled it out. */
export type NotApplicable = {
  kind: CandidateKind;
  reason: string;
  /** The same sentence with no debt, bill or property name in it, for a model. Absent when `reason` has none. */
  forModel?: string;
};

export type Candidate = {
  /** Stable across runs, so a proposal can name it and a cache can key on it. */
  id: string;
  kind: CandidateKind;
  /** The name an accepted Goal carries, and what duplicate detection compares. */
  name: string;
  /** In `currency`. */
  target: number;
  /** `YYYY-MM-DD`, when the figure is meant to be reached by a date. */
  by?: string;
  currency: string;
  /** What the figure rests on, one checkable fact per line. */
  basis: string[];
  /** What this candidate asks of the monthly surplus; absent for a one-off move. Never above what was left. */
  monthly?: number;
  /**
   * What a MODEL is sent instead of `name` and `basis` when they carry a debt, bill
   * or property name: the same facts under generic labels. `previewAdvicePrompt`, the
   * text Settings discloses, does not send those names, so this does not either.
   * Absent when the screen's wording has none.
   */
  forModel?: { name: string; basis: string[] };
  /**
   * Where idle cash could go, computed (khipu-private#301). Only on `idle-cash`, and only when the
   * risk setting is one the split table knows. It names the reader's own account and
   * holdings, so a model is sent its classes and percentages (`goalPrompt`), never it.
   */
  plan?: IdlePlan;
};

/**
 * One debt, in the form the ladder reads. `balance` is the amount OWED, positive,
 * in the reporting currency at today's rate, or null when no rate exists to convert
 * it. `rate` is the annual percentage the lender charges, or undefined when none is
 * stated: an unstated rate is never assumed high or low.
 */
export type LadderDebt = {
  id: string; name: string; balance: number | null; rate: number | undefined;
  /** What it is, for the model's copy of a sentence: its name never leaves the machine. */
  kind?: "loan" | "card";
};

/**
 * One cash account, in the form the better-rate check reads. `balance` is in the
 * reporting currency (`baseBalance`), null when no rate exists to convert it;
 * `rate` is what the account PAYS (annual percentage), undefined when none is
 * stated, and an unstated rate is never assumed zero here.
 */
export type LadderAccount = {
  id: string; name: string; currency: string; balance: number | null; rate: number | undefined;
};

/** The liquid accounts of the read model, as ladder input (credit accounts are debts, not cash). */
export function cashAccountsFrom(d: Pick<FinanceData, "accounts">): LadderAccount[] {
  return d.accounts
    .filter((a) => LIQUID_KINDS.has(a.kind))
    .map((a) => ({ id: String(a.id), name: a.name, currency: a.currency, balance: a.baseBalance, rate: a.interestRate }));
}

/** Idle cash as `idleCash` reports it: what sits under the idle-cash rate, reporting currency. */
export type LadderIdle = { total: number; accounts: number; rate: number };

/**
 * The debts the app already knows, as ladder input. CURRENT balances only: a loan's
 * `outstanding` is derived from its schedule (`db/queries.ts`, "DERIVED, NOT READ"),
 * never its original principal; a credit account owes what its negative balance says.
 * An account with a positive or zero balance owes nothing and is not a debt.
 */
export function debtsFrom(d: Pick<FinanceData, "loans" | "accounts">): LadderDebt[] {
  const loans = d.loans
    .filter((l) => l.outstanding > EPS)
    .map((l) => ({
      id: `loan-${l.id}`, name: l.name, balance: l.baseOutstanding, rate: l.annualRate, kind: "loan" as const,
    }));
  const cards = d.accounts
    .filter((a) => a.kind === "credit" && a.balance < -EPS)
    .map((a) => ({
      id: `account-${a.id}`, name: a.name,
      balance: a.baseBalance === null ? null : Math.max(0, -a.baseBalance), rate: a.interestRate,
      kind: "card" as const,
    }));
  return [...loans, ...cards];
}

export type LadderInput = {
  /** The same context reach reads. Its `emergency.liquid` is what is already held. */
  cash: CashContext;
  /** Monthly living cost, from `computeCashPosition`. */
  living: number;
  emergencyMonths: number;
  dependants: number;
  /** The reporting currency; allowances in another are left out, not converted. */
  currency: string;
  jurisdiction: Pick<Jurisdiction, "name" | "allowances" | "reviewedYear"> & { code?: string };
  /** Goals already recorded. */
  existing: ReadonlyArray<{ name: string; purpose?: string | null }>;
  horizonYears?: number;
  /** Debts, from `debtsFrom`. Absent means none are known. */
  debts?: ReadonlyArray<LadderDebt>;
  /** A debt at or above this annual percentage is a candidate. Defaults to the preference's. */
  highInterestRate?: number;
  /** From `sinkingFundFor`; absent means the bills were not looked at. */
  sinking?: SinkingFund;
  /** Large dated payments split off the bills (`splitKnownPayments`); absent means none were looked for. */
  payments?: ReadonlyArray<KnownPayment>;
  /** khipu-private#65's projection and khipu-private#66's shortfall over it; absent means they were not computed. */
  retirement?: { projection: Projection; shortfall: Shortfall };
  /** Liquid accounts, from `cashAccountsFrom`; absent means the better-rate check was not run. */
  accounts?: ReadonlyArray<LadderAccount>;
  /** From `idleCash`; absent means the check was not run. */
  idle?: LadderIdle;
  /** The reader's risk tolerance and what they hold; both absent means no plan is made (khipu-private#301). */
  riskTolerance?: string;
  invest?: IdleInvest;
  /** `YYYY-MM-DD`. */
  today: string;
};

export type Ladder = { candidates: Candidate[]; notApplicable: NotApplicable[] } | { withheld: string };

/** `goals.purpose` of the Goal created by accepting the emergency candidate. */
export const EMERGENCY_PURPOSE = "emergency";
export const EMERGENCY_FUND_NAME = "Emergency fund";
export const LONG_HORIZON_NAME = "Long-term savings";
export const SINKING_FUND_NAME = "Yearly bills";
export const RETIREMENT_GAP_NAME = "Retirement top-up";
export const BETTER_RATE_NAME = "Move cash to a better rate";
export const IDLE_CASH_NAME = "Move idle cash to investing";

/** khipu-private#66's reasons for withholding the shortfall, in words that need no finance vocabulary. */
const RETIREMENT_WITHHELD: Record<ShortfallWithheld, string> = {
  "no-target": "You have not said how much monthly income you want in retirement, and Khipu will not guess it.",
  "bad-assumption": "The growth or withdrawal percentage you chose for retirement is not one Khipu can use.",
  "state-unconvertible": "A state pension is paid in another currency and Khipu has no exchange rate for it, so it cannot say what is missing.",
  "no-retirement-date": "You have not set a retirement date.",
  "date-not-ahead": "Your retirement date is today or already past.",
  "no-provision": "No pension or retirement savings are recorded yet.",
  "provision-unvalued": "A pension cannot be valued yet, so Khipu cannot say what it will grow to.",
  "pension-conflict": "The same pension is recorded twice, and Khipu cannot tell which record is right.",
  "reported-undated": "A pension figure has no date it was given for, so it cannot be grown forward.",
  "reported-future-dated": "A pension figure is dated in the future.",
  "nothing-to-project": "Your recorded pensions are worth nothing and you are not paying in, so there is nothing to grow.",
};

const norm = (s: string) => s.trim().toLowerCase();
const slug = (s: string) => norm(s).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** A sentence's pieces that differ between the screen (a real name) and the model (a generic label). */
type Say = (real: string, generic: string) => string;

/** Builds one list of lines twice: as the reader sees it, and as a model is sent it. */
function both(f: (say: Say) => string[]): { basis: string[]; forModel?: string[] } {
  const basis = f((real) => real);
  const model = f((_real, generic) => generic);
  return { basis, forModel: model.some((l, n) => l !== basis[n]) ? model : undefined };
}

/** At most this many names are quoted from a list; the count says how many there are. */
export const EXAMPLE_NAMES = 3;

/** ` (such as A, B and C)` for a long list, or ` (A and B)` for a short one; empty for none. */
function exampleNames(names: string[]): string {
  const shown = names.slice(0, EXAMPLE_NAMES);
  if (shown.length === 0) return "";
  const list = shown.length === 1 ? shown[0]! : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
  return ` (${names.length > shown.length ? "such as " : ""}${list})`;
}

const DEBT_LABEL = { loan: "a loan", card: "a credit card" } as const;

export function goalLadder(input: LadderInput): Ladder {
  const { cash, today, currency } = input;
  /* EVERY AMOUNT A READER SEES IS FORMATTED HERE, by the app's own `money`, so a
     card says "£1,200" where the pure code used to say "1200 GBP". The same strings
     go to the model's copy of a line: it only ever echoes a figure it was handed, and
     one spelling on screen and in the prompt means a reason can be checked against
     the card word for word. Whole amounts drop the pence; any other keeps two places. */
  const $ = (n: number) => { const r = round(n); return money(r, currency, { decimals: !Number.isInteger(r) }); };
  if ("withheld" in cash) return { withheld: cash.withheld };

  const taken = new Set(input.existing.map((g) => norm(g.name)));
  const out: Candidate[] = [];
  const notApplicable: NotApplicable[] = [];
  let left = Math.max(0, cash.surplus);

  /* 1. Emergency fund. Withheld buffer data means no claim about a gap, and the
        rungs below still stand on the surplus alone. */
  /* THE EMERGENCY TARGET, as the candidate below sizes it, kept for idle cash: cash is
     excess only ABOVE it, so the two candidates cannot claim the same money. */
  let emergencyTarget: number | undefined;
  const emergencyTakenUp = input.existing.some((g) => g.purpose === EMERGENCY_PURPOSE);
  if (!("withheld" in cash.emergency) && input.living > 0) {
    const dependants = Math.max(0, Math.floor(input.dependants));
    const scale = 1 + DEPENDANT_BUFFER_STEP * dependants;
    const target = input.living * input.emergencyMonths * scale;
    emergencyTarget = target;
    const liquid = cash.emergency.liquid;
    const gap = Math.max(0, target - liquid);
    if (gap > EPS) {
      /* The draw is what the buffer needs a month, but never more than the surplus:
         the same cap every rung below applies, so the draws can never sum past it. */
      const monthly = Math.min(gap / EMERGENCY_BUILD_MONTHS, left);
      const basis = [
        `Keeping ${input.emergencyMonths} months of spending (${$(target)}, at ${$(input.living)} a month) ` +
          "set aside covers you if your income stops.",
      ];
      if (dependants > 0) {
        basis.push(
          `That is raised by ${DEPENDANT_BUFFER_STEP * 100}% for each of the ${dependants} ` +
          `${dependants === 1 ? "person" : "people"} who rely on your income. ` +
          "This is Khipu's own cautious choice, not an official rule.");
      }
      basis.push(
        `You hold ${$(liquid)} in easy-to-reach accounts, so ${$(gap)} is missing. ` +
        `Building it over ${EMERGENCY_BUILD_MONTHS} months takes about ${$(gap / EMERGENCY_BUILD_MONTHS)} a month.`);
      /* TAKEN UP, or MET, and nothing else. A Goal whose `purpose` is 'emergency' (set
         only by accepting this very candidate) means the reader has already taken it
         up; a met buffer (no gap, above) means it is not needed. Deleting that Goal
         brings the candidate back. NOT A NAME MATCH: a Goal that happens to be called "Emergency fund" but targets a
         token sum says nothing about whether the buffer exists, and hiding the
         candidate on its name would hide the one gap that must come first. */
      if (emergencyTakenUp) notApplicable.push({
        kind: "emergency", reason: "You already have a Goal for it.",
      });
      else out.push({
        id: "emergency", kind: "emergency", name: EMERGENCY_FUND_NAME,
        target: round(target), by: addMonths(today, EMERGENCY_BUILD_MONTHS), currency, basis, monthly: round(monthly),
      });
      /* The buffer takes its share of the surplus whether or not a Goal for it
         already exists: the money is still spoken for. */
      left = Math.max(0, left - monthly);
    } else {
      notApplicable.push({ kind: "emergency", reason: "You already have one: your savings cover the months of spending you chose as your safety net." });
    }
  } else {
    notApplicable.push({ kind: "emergency", reason: "Khipu cannot tell yet how much you would need, because it has no record of your monthly spending." });
  }

  /* 1a. A BETTER RATE FOR CASH THE READER KEEPS AS CASH (khipu-private#300). A one-off move, no
        monthly draw, from liquid accounts to the best-paying LIQUID account the reader
        already holds, so the safety net stays as easy to reach as it was. Accounts in
        another currency are left out: a rate in one currency is not comparable to one
        in another, and the gain would need a guessed exchange rate.

        WHY HERE: it costs nothing, earns more at no added risk, and does not touch
        the surplus, so it belongs right after the emergency fund (whose cash it
        improves) and before anything that asks for money.

        NO DOUBLE COUNT WITH IDLE CASH. Idle cash proposes to INVEST what sits above
        the emergency target (`min(idle.total, liquid - target)`). Those euros are
        reserved first, taken from the lowest-paying accounts (the ones idle cash is
        made of), and only what is left in each account, the safety net and short-term
        money, can move here. When the target is unknown idle cash offers nothing, so
        nothing is reserved. When the idle check was not run, everything above the
        target is reserved, the cautious side. */
  {
    const accs = input.accounts;
    if (!accs) {
      notApplicable.push({ kind: "better-rate", reason: "Khipu has not checked your accounts for a better rate yet." });
    } else {
      const held = accs.filter((a) => a.balance !== null && a.balance > EPS && a.currency === currency)
        .map((a) => ({ ...a, balance: a.balance as number }));
      const unrated = held.filter((a) => a.rate === undefined);
      if (unrated.length > 0) {
        const one = unrated.length === 1;
        const tail = `${one ? "has" : "have"} no interest rate recorded, so Khipu cannot say whether a better rate would help. ` +
          `Add the rate to include ${one ? "it" : "them"}.`;
        notApplicable.push({
          kind: "better-rate", reason: `${unrated.map((a) => a.name).join(", ")} ${tail}`,
          forModel: `${one ? "An account" : "Some accounts"} ${tail}`,
        });
      }
      const rated = held.filter((a): a is typeof a & { rate: number } => a.rate !== undefined);
      /* The DESTINATION is the best rate among accounts the reader already holds, and an
         empty one is held: a zero balance cannot be moved FROM (`sources` below needs
         money to move) but is the natural place to move TO. */
      const destinations = accs
        .filter((a) => a.balance !== null && a.balance >= 0 && a.currency === currency && a.rate !== undefined)
        .map((a) => ({ ...a, balance: a.balance as number, rate: a.rate as number }));
      const best = [...destinations].sort((a, b) => b.rate - a.rate || b.balance - a.balance || a.id.localeCompare(b.id))[0];
      /* What idle cash claims, taken off the lowest-paying accounts first. */
      const above = emergencyTarget !== undefined && !("withheld" in cash.emergency)
        ? Math.max(0, cash.emergency.liquid - emergencyTarget) : 0;
      let reserve = input.idle ? Math.min(input.idle.total, above) : above;
      const keepable = new Map<string, number>();
      for (const a of [...held].sort((x, y) => (x.rate ?? 0) - (y.rate ?? 0) || x.id.localeCompare(y.id))) {
        const eligible = !input.idle || (a.rate ?? 0) < input.idle.rate;
        const claimed = eligible ? Math.min(reserve, a.balance) : 0;
        reserve -= claimed;
        keepable.set(a.id, a.balance - claimed);
      }
      const sources = best ? rated
        .filter((a) => best.rate - a.rate > MIN_RATE_GAP + 1e-9 && (keepable.get(a.id) ?? 0) > EPS)
        .map((a) => ({ ...a, move: keepable.get(a.id)!, gain: (keepable.get(a.id)! * (best.rate - a.rate)) / 100 }))
        .sort((a, b) => b.gain - a.gain || a.id.localeCompare(b.id)) : [];
      if (!best) {
        if (unrated.length === 0) notApplicable.push({ kind: "better-rate", reason: "You have no cash account with money in it to compare." });
      } else if (sources.length === 0) {
        notApplicable.push({
          kind: "better-rate",
          reason: `None of the cash you keep as cash earns at least ${MIN_RATE_GAP} points a year less than your best-paying account.`,
        });
      } else if (taken.has(norm(BETTER_RATE_NAME))) {
        notApplicable.push({ kind: "better-rate", reason: `${BETTER_RATE_NAME} is already one of your Goals.` });
      } else {
        const move = sources.reduce((n, a) => n + a.move, 0);
        const gain = sources.reduce((n, a) => n + a.gain, 0);
        const avg = sources.reduce((n, a) => n + a.move * a.rate, 0) / move;
        const pct = (r: number) => `${Number(r.toFixed(2))}%`;
        const { basis, forModel } = both((say) => [
          `Move ${$(move)} to ${say(best.name, "your best-paying savings account")}, which pays ${pct(best.rate)} a year ` +
            `instead of ${sources.length === 1 ? pct(avg) : `an average of ${pct(avg)}`} — about ${$(gain)} more a year.`,
          `That is ${sources.map((a) => `${$(a.move)} from ${say(a.name, "an account")} (${pct(a.rate)})`).join(", ")}.`,
          "Both stay in accounts you can reach at any time, so your safety net is not affected.",
        ]);
        out.push({
          id: "better-rate", kind: "better-rate", name: BETTER_RATE_NAME, target: round(move), currency, basis,
          ...(forModel ? { forModel: { name: BETTER_RATE_NAME, basis: forModel } } : {}),
        });
      }
    }
  }

  /* 1b. High-interest debt, highest rate first. Each is a certain return at its rate,
        so it comes before every way of investing. A mortgage below the threshold is
        not a candidate and is not named: it is only said that nothing qualified. */
  const threshold = input.highInterestRate ?? DEFAULT_PREFERENCES.highInterestRate;
  const qualifying: Array<LadderDebt & { balance: number; rate: number }> = [];
  const aDebt = (d: LadderDebt) => DEBT_LABEL[d.kind ?? "card"];
  for (const dbt of input.debts ?? []) {
    if (dbt.balance === null) {
      notApplicable.push({
        kind: "high-interest-debt",
        reason: `${dbt.name} is left out because Khipu has no exchange rate to say what it costs you in ${currency}.`,
        forModel: `${aDebt(dbt)} is left out because Khipu has no exchange rate to say what it costs you in ${currency}.`,
      });
    } else if (dbt.rate === undefined) {
      notApplicable.push({
        kind: "high-interest-debt",
        reason: `${dbt.name} has no interest rate recorded, so Khipu cannot say whether it is expensive. Add the rate to include it.`,
        forModel: `${aDebt(dbt)} has no interest rate recorded, so Khipu cannot say whether it is expensive. Add the rate to include it.`,
      });
    } else if (dbt.balance > EPS && dbt.rate >= threshold) {
      qualifying.push({ ...dbt, balance: dbt.balance, rate: dbt.rate });
    }
  }
  qualifying.sort((a, b) => b.rate - a.rate || a.id.localeCompare(b.id));
  for (const dbt of qualifying) {
    const name = `Pay off ${dbt.name}`;
    const modelName = `Pay off ${aDebt(dbt)}`;
    if (taken.has(norm(name))) {
      notApplicable.push({
        kind: "high-interest-debt", reason: `${name} is already one of your Goals.`,
        forModel: "A goal to pay this off already exists.",
      });
      continue;
    }
    if (left <= EPS) {
      notApplicable.push({
        kind: "high-interest-debt", reason: `Nothing is left each month to repay ${dbt.name} once the steps above are covered.`,
        forModel: `Nothing is left each month to repay ${aDebt(dbt)} once the steps above are covered.`,
      });
      continue;
    }
    /* THE DRAW IS CAPPED AT WHAT IS LEFT, like every rung. When it is, the debt is not
       cleared in the usual twelve months: the date moves out to when the capped amount
       reaches the balance, and the line says so. */
    const full = dbt.balance / DEBT_PAYOFF_MONTHS;
    const monthly = Math.min(full, left);
    const capped = full > left + EPS;
    const months = capped ? Math.ceil(dbt.balance / monthly) : DEBT_PAYOFF_MONTHS;
    if (months > DEBT_MAX_MONTHS) {
      notApplicable.push({
        kind: "high-interest-debt",
        reason: `Only ${$(left)} a month is left, which would take more than ${DEBT_MAX_MONTHS / 12} years to pay off ${dbt.name}.`,
        forModel: `Only ${$(left)} a month is left, which would take more than ${DEBT_MAX_MONTHS / 12} years to pay off ${aDebt(dbt)}.`,
      });
      continue;
    }
    const { basis, forModel } = both((say) => [
      capped
        ? `Only ${$(monthly)} a month is left after the goals before it, so paying off the ` +
          `${$(dbt.balance)} balance on ${say(dbt.name, aDebt(dbt))} takes about ${months} months.`
        : `Clearing the ${$(dbt.balance)} balance on ${say(dbt.name, aDebt(dbt))} in ${months} months ` +
          `takes about ${$(monthly)} a month.`,
      `It charges ${dbt.rate}% a year, at or above the ${threshold}% you treat as expensive debt.`,
    ]);
    out.push({
      id: `debt-${slug(dbt.id)}`, kind: "high-interest-debt", name,
      target: round(dbt.balance), by: addMonths(today, months), currency, basis, monthly: round(monthly),
      ...(forModel ? { forModel: { name: modelName, basis: forModel } } : {}),
    });
    left = Math.max(0, left - monthly);
  }
  if (out.every((c) => c.kind !== "high-interest-debt")
    && !notApplicable.some((n) => n.kind === "high-interest-debt")) {
    notApplicable.push({
      kind: "high-interest-debt",
      reason: (input.debts ?? []).length === 0
        ? "You have no debts recorded."
        : `None of your debts charge ${threshold}% a year or more.`,
    });
  }

  /* 1b'. Known large payments (khipu-private#299), earliest due date first, each drawing on what is
        left. They come before the bills fund: a dated, sized obligation is not a guess
        at a rhythm, and the earliest has the least time to be saved for. A payment is
        saved for over the whole months until it falls due (at least one), and when
        the draw is capped the candidate's figure is what that draw reaches by then. */
  for (const p of input.payments ?? []) {
    const name = `${p.name} (${longDate(p.date)})`;
    if (taken.has(norm(name))) {
      notApplicable.push({ kind: "known-payment", reason: `${name} is already one of your Goals.` });
      continue;
    }
    if (left <= EPS) {
      notApplicable.push({
        kind: "known-payment",
        reason: `Nothing is left each month for ${p.name} on ${longDate(p.date)} once the steps above are covered.`,
      });
      continue;
    }
    const months = monthsUntil(today, p.date);
    const full = p.total / months;
    const monthly = Math.min(full, left);
    const capped = full > left + EPS;
    const covered = round(monthly * months);
    out.push({
      id: p.id, kind: "known-payment", name, target: capped ? covered : round(p.total), by: p.date, currency,
      monthly: round(monthly),
      basis: [
        `${p.name} — ${$(p.total)} is due on ${longDate(p.date)}.` +
          (capped ? "" : ` Putting aside ${$(monthly)} a month gets you there.`),
        ...(capped
          ? [`Only ${$(monthly)} a month is left after the goals before it, so you'd have about ${$(covered)} by then. Plan for the rest.`]
          : []),
      ],
    });
    left = Math.max(0, left - monthly);
  }

  /* 1c. Sinking funds: known charges only, a twelfth of the year's total each month. */
  const sf = input.sinking;
  if (!sf) {
    notApplicable.push({ kind: "sinking-fund", reason: "Khipu has not looked at your yearly bills yet." });
  } else {
    if (sf.excluded.length > 0) {
      const one = sf.excluded.length === 1;
      const tail = `${one ? "is" : "are"} left out of your yearly bills because Khipu has no exchange rate ` +
        `to say what ${one ? "it costs" : "they cost"} in ${currency}.`;
      notApplicable.push({
        kind: "sinking-fund", reason: `${sf.excluded.map((e) => e.name).join(", ")} ${tail}`,
        forModel: `${one ? "A bill" : "Some bills"} ${tail}`,
      });
    }
    if (sf.total <= EPS) {
      notApplicable.push({
        kind: "sinking-fund",
        reason: "No bill that comes less often than monthly is recorded, and Khipu does not guess at them from your spending.",
      });
    } else if (taken.has(norm(SINKING_FUND_NAME))) {
      notApplicable.push({ kind: "sinking-fund", reason: `${SINKING_FUND_NAME} is already one of your Goals.` });
    } else if (left <= EPS) {
      notApplicable.push({ kind: "sinking-fund", reason: "Nothing is left each month for yearly bills once the steps above are covered." });
    } else {
      /* CAPPED AT WHAT IS LEFT. Setting aside less than a twelfth covers only part of
         the year's bills, and the line says how much. */
      const monthly = Math.min(sf.perMonth, left);
      const capped = sf.perMonth > left + EPS;
      const covered = round(monthly * SINKING_WINDOW_MONTHS);
      const { basis, forModel } = both((say) => [
        capped
          ? `Only ${$(monthly)} a month is left, so putting that aside covers ${$(covered)} ` +
            `of the ${$(sf.total)} due in the next 12 months.`
          : `${$(sf.total)} falls due in the next 12 months, so putting aside about ` +
            `${$(sf.perMonth)} a month covers it.`,
        `That is ${sf.bySource.map((s) => {
          const n = s.names.length;
          const noun = n === 1 ? SOURCE_NOUN[s.source].one : SOURCE_NOUN[s.source].many;
          return `${$(s.total)} from ${n} ${noun}` + say(`${exampleNames(s.names)}`, "");
        }).join(", ")}.`,
        "Only bills you have already recorded are counted, never a guess from your past spending.",
      ]);
      out.push({
        id: "sinking-fund", kind: "sinking-fund", name: SINKING_FUND_NAME,
        target: capped ? covered : round(sf.total), by: addMonths(today, SINKING_WINDOW_MONTHS), currency, basis,
        monthly: round(monthly), ...(forModel ? { forModel: { name: SINKING_FUND_NAME, basis: forModel } } : {}),
      });
      left = Math.max(0, left - monthly);
    }
  }

  /* 1d. The retirement gap: khipu-private#66's shortfall, closed with the projection's own compounding. */
  const rt = input.retirement;
  if (!rt) {
    notApplicable.push({ kind: "retirement-gap", reason: "Khipu has not looked at your retirement plan yet." });
  } else if (rt.shortfall.kind === "withheld") {
    notApplicable.push({ kind: "retirement-gap", reason: RETIREMENT_WITHHELD[rt.shortfall.reason] });
  } else if (rt.shortfall.kind === "surplus" || rt.projection.kind !== "projected") {
    notApplicable.push({
      kind: "retirement-gap",
      reason: "You are on track: your pensions are expected to pay at least the monthly income you want in retirement.",
    });
  } else if (taken.has(norm(RETIREMENT_GAP_NAME))) {
    notApplicable.push({ kind: "retirement-gap", reason: `${RETIREMENT_GAP_NAME} is already one of your Goals.` });
  } else if (left <= EPS) {
    notApplicable.push({ kind: "retirement-gap", reason: "Nothing is left each month for retirement once the steps above are covered." });
  } else {
    const needed = contributionToClose(rt.shortfall, rt.projection);
    const paid = Math.min(needed, left);
    const a = rt.projection.assumptions;
    out.push({
      id: "retirement-gap", kind: "retirement-gap", name: RETIREMENT_GAP_NAME,
      target: round(paid * rt.projection.months), by: a.retirementDate, currency, monthly: round(paid),
      basis: [
        `You want ${$(rt.shortfall.assumptions.targetMonthlyIncome)} a month in retirement, in today's money. ` +
          `Your pensions are expected to cover all but ${$(rt.shortfall.perMonth)} of it.`,
        `Paying in ${$(needed)} a month until ${a.retirementDate} closes that gap. ` +
          `This assumes your savings grow ${a.realReturn}% a year above prices and you take out ${rt.shortfall.assumptions.withdrawalRate}% a year.`,
        ...(needed > paid + EPS
          ? [`Only ${$(paid)} a month is left, so this closes part of the gap, not all of it.`] : []),
      ],
    });
    left = Math.max(0, left - paid);
  }

  /* 2. Saving with tax benefits: only a dated savings wrapper in the reporting
        currency, sized to what the surplus can fill in the year. */
  const wrappers = input.jurisdiction.allowances.filter((a) => a.wrapper && a.amount !== undefined && a.currency === currency);
  if (wrappers.length === 0) {
    notApplicable.push({
      kind: "tax-advantaged",
      reason: input.jurisdiction.code === "XX"
        ? "Khipu does not know where you pay tax, so it is not suggesting anything here."
        : `Khipu does not know ${input.jurisdiction.name}'s rules for tax-free saving in ${currency}, so it is not suggesting anything here.`,
    });
  }
  for (const a of wrappers) {
    if (a.amount === undefined) continue;
    if (left <= EPS) {
      notApplicable.push({ kind: "tax-advantaged", reason: `Nothing is left each month for ${a.label} once the steps above are covered.` });
      break;
    }
    const reachable = Math.min(a.amount, left * 12);
    const name = a.label;
    if (taken.has(norm(name))) {
      notApplicable.push({ kind: "tax-advantaged", reason: `${a.label} is already one of your Goals.` });
    } else {
      out.push({
        id: `tax-${slug(a.label)}`, kind: "tax-advantaged", name,
        target: round(reachable), by: addMonths(today, 12), currency, monthly: round(reachable / 12),
        basis: [
          `${a.label} lets you put in up to ${$(a.amount)} a period, under ${input.jurisdiction.name}'s rules as last checked in ${input.jurisdiction.reviewedYear}.`,
          reachable < a.amount
            ? `Only ${$(left)} a month is left, so twelve months of it fills ${$(reachable)} of that.`
            : `The ${$(left)} a month you have left is enough to fill it in a year.`,
        ],
      });
    }
    left = Math.max(0, left - reachable / 12);
  }

  /* Idle cash: a ONE-OFF move, not a monthly draw on the surplus. Its target is the
     cash held ABOVE THE EMERGENCY TARGET (not above zero), capped at what actually
     sits under the idle-cash rate; so while the buffer has a gap this is empty and
     the two candidates never claim the same money. */
  if (!input.idle) {
    notApplicable.push({ kind: "idle-cash", reason: "Khipu has not checked your accounts for spare cash yet." });
  } else if (emergencyTarget === undefined || "withheld" in cash.emergency) {
    notApplicable.push({
      kind: "idle-cash", reason: "Khipu cannot tell yet how much to keep as a safety net, so it cannot say what is spare.",
    });
  } else {
    const excess = Math.min(input.idle.total, cash.emergency.liquid - emergencyTarget);
    if (excess <= EPS) {
      notApplicable.push({
        kind: "idle-cash",
        reason: input.idle.total <= EPS
          ? `None of your cash earns less than ${input.idle.rate}% a year.`
          : "The cash that earns little is all needed for your safety net.",
      });
    } else if (taken.has(norm(IDLE_CASH_NAME))) {
      notApplicable.push({ kind: "idle-cash", reason: `${IDLE_CASH_NAME} is already one of your Goals.` });
    } else {
      const plan = input.invest && input.riskTolerance
        ? idlePlan({ amount: round(excess), currency, riskTolerance: input.riskTolerance, invest: input.invest })
        : null;
      out.push({
        id: "idle-cash", kind: "idle-cash", name: IDLE_CASH_NAME, target: round(excess), currency,
        ...(plan ? { plan } : {}),
        basis: [
          `You have ${$(excess)} in cash beyond your safety net, earning little. You could move it into long-term investing.`,
          `${$(input.idle.total)} sits in ${input.idle.accounts} account${input.idle.accounts === 1 ? "" : "s"} paying under ${input.idle.rate}% a year.`,
          `Your safety net is ${$(emergencyTarget)} and you hold ${$(cash.emergency.liquid)}, so only the cash above the safety net is counted.`,
        ],
      });
    }
  }

  /* 3. Long horizon: what is left, held for the horizon, no return assumed. */
  if (left <= EPS) {
    notApplicable.push({ kind: "long-horizon", reason: "Nothing is left each month once the steps above are covered." });
  } else if (taken.has(norm(LONG_HORIZON_NAME))) {
    notApplicable.push({ kind: "long-horizon", reason: `${LONG_HORIZON_NAME} is already one of your Goals.` });
  } else {
    const years = input.horizonYears ?? DEFAULT_LADDER_HORIZON_YEARS;
    out.push({
      id: "long-horizon", kind: "long-horizon", name: LONG_HORIZON_NAME,
      target: round(left * 12 * years), by: addMonths(today, years * 12), currency, monthly: round(left),
      basis: [
        `You have ${$(left)} a month left after the goals above.`,
        `Saving it for ${years} years adds up to ${$(left * 12 * years)}.`,
        "This counts only what you put in, with no investment growth added.",
      ],
    });
  }

  return { candidates: out, notApplicable };
}

const round = (n: number) => Math.round(n * 100) / 100;

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** `2027-03-15` as "15 March 2027": the full month, since a beginner reads "Mar" as a guess. */
function longDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${Number(d)} ${MONTH_NAMES[Number(m) - 1] ?? m} ${y}`;
}

/** Whole months from `from` to `to`, counting a started month, never less than one. */
function monthsUntil(from: string, to: string): number {
  const [fy, fm, fd] = from.split("-").map(Number) as [number, number, number];
  const [ty, tm, td] = to.split("-").map(Number) as [number, number, number];
  return Math.max(1, (ty - fy) * 12 + (tm - fm) + (td > fd ? 1 : 0));
}
