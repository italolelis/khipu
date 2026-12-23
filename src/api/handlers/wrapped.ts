/* ---------------------------------------------------------------------------
   WRAPPED OVER HTTP (#152, ADR-0042), over the Operations the story's page calls
   (`src/services/wrapped.ts`). Nothing here computes: the facts are the frozen
   snapshot's, said on the wire in snake_case.

   THREE FAILURES, THREE PROBLEM TYPES (user story 71). The Service throws a
   not-found for "not open" and for "not wrapped", and a refusal for "already
   wrapped"; the dispatcher would answer all three with a generic `not-found` or
   `refused`, so they are mapped here to `wrapped-not-open` (404), `not-wrapped`
   (404) and `already-wrapped` (409), each listed in the spec's `ProblemType`.

   A WITHHELD RATE IS A `NumberFigure` WITH ITS REASON, never `null` and never 0.

   PROVENANCE IS SET AS THE OTHER HANDLERS SET IT (`../figure.ts`: it is about
   INPUTS). The savings rate is Cashflow's rate over the same rows, a sum of stated
   transactions over another, so it is REPORTED as Cashflow's is; so is the
   personality's invested share, the same kind of ratio. What Khipu works out is
   DERIVED and names what it was worked out from: a subscription's cost a year is
   its price spread over its cycle (`GET /subscriptions` says the same of
   `per_year`), and the month-to-month change in spending is a reading no
   institution states. This comment once said every input was REPORTED.
--------------------------------------------------------------------------- */
import {
  AlreadyWrapped, getWrapped as getWrappedOp, NotWrapped, WrappedNotOpen, wrapYear as wrapYearOp,
  type WrappedSnapshot,
} from "@/services/wrapped";
import type { Figure } from "@/lib/wrapped/facts";
/* --- #154 --- */
import type { CategoryChange } from "@/lib/wrapped/facts";
/* --- end #154 --- */
/* --- #157 --- */
import type { TravelFacts } from "@/lib/wrapped/facts";
/* --- end #157 --- */
/* --- #158 --- */
import type { Personality } from "@/lib/wrapped/personality";
import type { WrappedBenchmarks } from "@/lib/wrapped/benchmarks";
/* --- end #158 --- */
import type { components } from "../generated/openapi";
import { money, numberFigure, withheld } from "../figure";
/* --- #156 --- */
import type { PortfolioFacts } from "@/lib/wrapped/portfolio";
/* --- end #156 --- */
import type { WrappedMerchant, WrappedSubscriptions } from "@/lib/wrapped/facts"; // #155
import { moneyFigure } from "../figure"; // #155
import { need, type Handler } from "../handler-types";
import { ApiProblem } from "../problem";
import { acceptedJob } from "./jobs";
import { writeCall } from "./writes";

type S = components["schemas"];

const figure = (f: Figure, derivedFrom?: readonly string[]): S["NumberFigure"] =>
  numberFigure(f.kind === "known" ? f.value : { withheld: f.reason }, derivedFrom ? { derivedFrom } : {});

/* --- #156 --- */
const portfolioToWire = (p: PortfolioFacts, cur: string): S["WrappedPortfolio"] => {
  if (p.kind === "withheld") return withheld(p.reason);
  return {
    status: "KNOWN",
    time_weighted_return: p.twr,
    months: p.months,
    best_month: p.bestMonth, worst_month: p.worstMonth,
    dividends: p.dividends.kind === "withheld"
      ? withheld(p.dividends.reason)
      : { status: "KNOWN", count: p.dividends.count, total: money(p.dividends.total, cur) },
  };
};
/* --- end #156 --- */
/* --- #158 --- */
/** camelCase to the wire's UPPER_SNAKE: "investedShare" → "INVESTED_SHARE". */
const upper = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase();

function personalityToWire(p: Personality): S["WrappedPersonality"] {
  const r = p.result;
  return {
    savings_rate: figure(p.savingsRate),
    spend_change: figure(p.spendChange, ["each whole month's spending, month to month"]),
    invested_share: figure(p.investedShare),
    animal: r.kind === "animal" ? upper(r.animal) : null,
    traits: r.kind === "animal" ? r.traits.map(upper) : [],
    missing: r.kind === "egg" ? r.missing.map(upper) : [],
  };
}

function benchmarksToWire(b: WrappedBenchmarks): S["WrappedBenchmarks"] {
  const r = b.householdSavingRate;
  return r ? {
    household_saving_rate: {
      country: r.country, country_name: r.countryName, value: r.value, period: r.period,
      source: r.source, url: r.url, published: r.published, measures: r.measures,
    },
  } : {};
}
/* --- end #158 --- */

export function wrappedToWire(w: WrappedSnapshot): S["Wrapped"] {
  const { facts } = w;
  const cur = facts.currency;
  const left = facts.intro.partialMonthLeftOut;
  return {
    year: w.year,
    wrapped_at: new Date(w.wrappedAt * 1000).toISOString(),
    facts_version: w.factsVersion,
    design_version: w.designVersion,
    currency: cur,
    window: {
      from: facts.window.from, through: facts.window.through,
      whole_months: facts.window.wholeMonths, partial_month: facts.window.partialMonth,
    },
    intro: {
      transactions: facts.intro.transactions,
      sources: facts.intro.sources,
      unconverted: facts.intro.unconverted ?? 0,
      sync_skipped: facts.intro.syncSkipped ?? false,
      ...(left ? { partial_month_left_out: { month: left.month, covered_by: left.coveredBy } } : {}),
    },
    money: {
      money_in: money(facts.money.moneyIn, cur),
      spent: money(facts.money.spent, cur),
      invested: money(facts.money.invested, cur),
      savings_rate: figure(facts.money.savingsRate),
      last_year_savings_rate: figure(facts.money.lastYearSavingsRate),
      months_spent_over_income: facts.money.monthsSpentOverIncome,
    },
    /* --- #154 --- */
    ...(facts.categories ? {
      categories: {
        top: facts.categories.top.map((c) => ({ category: c.name, amount: money(c.amount, cur), share: c.share })),
        uncategorised: money(facts.categories.uncategorised, cur),
        biggest_change: changeToWire(facts.categories.biggestChange),
      },
    } : {}),
    ...(facts.months ? {
      months: {
        spend: facts.months.spend.map((m) => ({ month: m.month, amount: money(m.amount, cur), partial: m.partial })),
        ranked: facts.months.ranked.kind === "known"
          ? { status: "KNOWN" as const, biggest: facts.months.ranked.biggest, quietest: facts.months.ranked.quietest }
          : { status: "WITHHELD" as const, reason: facts.months.ranked.reason },
      },
    } : {}),
    /* --- end #154 --- */
    sync_failures: w.syncFailures,
    /* --- #157 --- */
    ...(facts.travel ? { travel: travelToWire(facts.travel) } : {}),
    /* --- end #157 --- */
    /* --- #156 --- */
    ...(facts.portfolio ? { portfolio: portfolioToWire(facts.portfolio, cur) } : {}),
    /* --- end #156 --- */
    /* --- #158 --- */
    ...(facts.personality ? { personality: personalityToWire(facts.personality) } : {}),
    benchmarks: benchmarksToWire(w.benchmarks),
    /* --- end #158 --- */
    /* --- #155 --- */
    ...(facts.merchant ? { merchant: merchantToWire(facts.merchant, cur) } : {}),
    ...(facts.subscriptions ? { subscriptions: subscriptionsToWire(facts.subscriptions, cur) } : {}),
    /* --- end #155 --- */
  };
}

/* --- #154 --- */
const changeToWire = (c: CategoryChange): NonNullable<S["Wrapped"]["categories"]>["biggest_change"] =>
  c.kind === "known" ? { status: "KNOWN", category: c.name, rise: c.rise }
    : c.kind === "none-rose" ? { status: "NONE_ROSE" }
    : { status: "WITHHELD", reason: c.reason };
/* --- end #154 --- */
/* --- #157 --- */
const travelToWire = (t: TravelFacts): S["WrappedTravel"] => ({
  home: t.home,
  countries: { count: t.countries.count, at_least: t.countries.atLeast },
  currencies: { codes: t.currencies.codes, at_least: t.currencies.atLeast },
  days: t.days,
  no_country: t.noCountry,
  no_original_amount: t.noOriginalAmount,
});
/* --- end #157 --- */

/* --- #155 --- */
function merchantToWire(m: WrappedMerchant, cur: string): S["WrappedMerchant"] {
  return {
    most_visited: { name: m.mostVisited.name, days: m.mostVisited.days },
    most_spent: m.mostSpent.kind === "known"
      ? { status: "KNOWN", name: m.mostSpent.name, amount: money(m.mostSpent.amount, cur) }
      : withheld(m.mostSpent.reason),
    unconverted: m.unconverted,
  };
}

function subscriptionsToWire(s: WrappedSubscriptions, cur: string): S["WrappedSubscriptions"] {
  return {
    count: s.count,
    cost_per_year: moneyFigure(
      s.costPerYear.kind === "known" ? s.costPerYear.value : { withheld: s.costPerYear.reason }, cur, { derivedFrom: ["amount", "cycle"] },
    ),
    unpriced: s.unpriced,
    newest: { name: s.newest.name, since: s.newest.since },
  };
}
/* --- end #155 --- */

/** The Service's three Wrapped failures as their own problem types; anything else is the dispatcher's. */
function problemOf(e: unknown): never {
  if (e instanceof WrappedNotOpen) throw new ApiProblem("wrapped-not-open", e.message);
  if (e instanceof NotWrapped) throw new ApiProblem("not-wrapped", e.message);
  if (e instanceof AlreadyWrapped) throw new ApiProblem("already-wrapped", e.message);
  throw e;
}

export const getWrapped: Handler<"getWrapped"> = async ({ ctx, path }) => {
  try {
    return { status: 200, body: wrappedToWire(await getWrappedOp(need(ctx), { year: path.year })) };
  } catch (e) {
    return problemOf(e);
  }
};

export const wrapYear: Handler<"wrapYear"> = async ({ request, ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  try {
    return acceptedJob(request, w, await wrapYearOp(need(ctx), { year: path.year }, w.options));
  } catch (e) {
    return problemOf(e);
  }
};
