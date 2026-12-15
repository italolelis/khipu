import { memo } from "@/lib/cache";
import { INVESTMENT_INSTITUTION_LIST } from "@/lib/transfers";
import type { Scope } from "@/lib/scope";
import { analyseDividends } from "@/lib/dividends";
import { analysePerformance, reconcilePositions } from "@/lib/performance";
import { analysePortfolio, overlapsRaised } from "@/lib/portfolio";
import { slugOf } from "@/lib/category-tree";
import { listOtherLoans, listProperties } from "@/lib/property";
import { propertySignals } from "@/lib/property/signal";
import { getProfile } from "@/lib/profile";
import { getFinanceData } from "@/db/queries";
import { baselineFor } from "@/lib/baseline-read";
import { spanOf } from "@/lib/overview-period";
import { scoreFor, scoreHistory } from "@/lib/health-score-read";
import type { HealthScore } from "@/lib/health-score";
import type { YearTotals } from "@/lib/baseline";
import type { OwnTransfers } from "@/lib/own-transfers";
import type { HealthScorePoint } from "@/domain/health-scores";
import { defaultBenchmark } from "@/lib/prices/benchmark";
import { listSubscriptions } from "@/lib/subscriptions";
import { committedOfScope } from "@/lib/planning";
import { isPrimaryKind } from "@/lib/subscriptions/kinds";
import { cliffPins, type Pin } from "@/lib/subscriptions/pins";
import { money as fmtMoney, monthLabel } from "@/lib/format";
import {
  emergencyRunway, idleCash, monthlyBars, netWorth, ownedByKind, portfolioHoldings, type MonthBar,
} from "@/lib/selectors";
import type { FinanceData } from "@/lib/schema";
import type { Preferences } from "@/lib/preferences";
import { allowanceAmount, getJurisdiction } from "@/lib/tax/registry";
import type { Allowance } from "@/lib/tax/types";
import { goalsPlanFor, retirementReadingFor } from "@/lib/goals/read";
import { retirementSignals } from "@/lib/goals/retirement-signal";
import { today as todayIso } from "@/lib/subscriptions/cadence";
import { goalSignals } from "@/lib/goals/signal";
import { categorySpikes } from "@/lib/category-spike";
import { review as reviewCommitments } from "@/lib/subscriptions";
import type { Insight, InsightKind } from "@/lib/subscriptions/insights";
import { equitySignals } from "@/lib/equity-signal";
import { listEmployers, listGrants } from "@/lib/equity-records";
import { taxYearEndSignals } from "@/lib/tax/year-end-read";

/* ---------------------------------------------------------------------------
   Signals: everything worth telling the user, computed and ranked.

   THE RANKING PROBLEM IS THE WHOLE PROBLEM.

   Producing observations across cash, portfolio and tax is easy. Ordering them
   is not: "move EUR 90,000 of idle cash" and "a position drifted three points"
   are not comparable until both carry a number. Advice that cannot be ordered
   is advice the user has to triage themselves, which is precisely what makes
   finance apps feel like nagging — twelve amber badges, no idea which matters.

   So every signal must be one of two kinds, and they are never interleaved:

     WORTH MONEY      carries `annualValue`, in the reporting currency, and is
                      ranked by it. Nothing enters this group without a figure
                      that can be defended.
     WORTH ATTENTION  a risk or a data problem with no honest euro value.
                      Ranked by severity, shown separately, never padded out
                      with things that merely look important.

   Faking comparability — scoring a data-quality warning as "worth EUR 400" so
   it sorts nicely — would make the ordering meaningless while looking rigorous.

   Everything here is DETERMINISTIC. No model is involved. A model's job, if it
   runs at all, is to explain and prioritise these, never to invent them or to
   compute their value.
--------------------------------------------------------------------------- */

/* `property`, `retirement` and `equity` WERE ADDED AHEAD OF THEIR PRODUCERS, so
   that each engine that followed added one pure module and touched none of the
   rendering, the wire form or the icon maps. `buildSignals` now emits all three
   (`lib/property/signal.ts`, `lib/goals/retirement-signal.ts`,
   `lib/equity-signal.ts`); a further area is added the same way. */
export type Domain =
  | "cash" | "portfolio" | "tax" | "income" | "commitments" | "data"
  | "property" | "retirement" | "equity";

export type Signal = {
  id: string;
  domain: Domain;
  title: string;
  /** One or two sentences. What is true and why it matters. */
  detail: string;
  /** What to do. Imperative, specific, and honest about effort. */
  action?: string;
  /** Where in the app to go. */
  href?: string;
  /** Estimated value per year, in the reporting currency. Drives ranking. */
  annualValue?: number;
  /** Used only for signals with no monetary value. */
  severity?: "critical" | "high" | "medium" | "low";
  /** The figures this rests on, so any claim can be checked. */
  basedOn: string[];
};

export type SignalReport = {
  /** Ranked by annual value, descending. */
  worthMoney: Signal[];
  /** Ranked by severity. */
  worthAttention: Signal[];
  /** Sum of the monetary signals — the headline "this is on the table". */
  totalOnTheTable: number;
  currency: string;
};

const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3 } as const;

/**
 * The commitment findings whose `impact` is a per-year figure by construction.
 *
 * A SET RATHER THAN A PREDICATE ON THE NUMBER, because `impact > 0` is true of
 * every kind that carries money and says nothing about what the money MEANS.
 * `notice-due` carries a real figure that is not annual; reading the sign would
 * file it beside a yield and make the ranking meaningless while looking
 * rigorous. Adding a kind to `insights.ts` therefore requires a decision here,
 * which is the point.
 */
const ANNUAL_KINDS = new Set<InsightKind>(["price-rose", "annual-cheaper", "trial-ending"]);

/**
 * How many overspending categories reach the report.
 *
 * A BOUND, BECAUSE THIS ONE SCALES WITH THE READER'S CATEGORY LIST rather than
 * with how wrong anything is. Every other signal here is at most one row; a
 * month in which several categories ran hot could otherwise fill the page with
 * findings that share one cause. They are ranked by money, so the cut keeps the
 * ones worth the most.
 */
const SPIKES_SHOWN = 3;

/**
 * The tax-free investment income allowance, read against what the reader is
 * projected to receive.
 *
 * WHICH ALLOWANCE IS THE QUESTION. A jointly assessed couple has the larger one,
 * so the same income is above the single allowance and under the joint one. The
 * allowance comes from the reader's assessment, and when that is not known the
 * finding says so and works out no taxable amount: asserting one would be
 * authoritative about a figure the reader may not have.
 */
export function allowanceSignals(i: {
  projected: number; allowance: Allowance; joint: boolean | undefined; currency: string;
}): Signal[] {
  const { projected, allowance, currency } = i;
  const money = (n: number) => fmtMoney(n, currency);
  const inAllowanceCurrency = (n: number) => fmtMoney(n, allowance.currency ?? currency);
  const amount = allowanceAmount(allowance, i.joint);

  if (amount === undefined) {
    const single = allowance.amount;
    const joint = allowance.jointAmount;
    // Under even the single allowance, the assessment changes nothing that a reader needs to hear.
    if (single === undefined || joint === undefined || projected <= single) return [];
    return [{
      id: "allowance-status-unknown",
      domain: "tax",
      title: `Investment income may be above the ${allowance.localName ?? allowance.label}`,
      detail:
        `Projected ${money(projected)}. The allowance is ${inAllowanceCurrency(single)} for a single ` +
        `assessment and ${inAllowanceCurrency(joint)} for a joint one. Your tax profile does not say ` +
        `which applies, ` +
        `so no taxable amount is worked out.`,
      action: "Set whether you are assessed jointly on your tax profile, and this reads against the right allowance.",
      href: "/settings",
      severity: "low",
      basedOn: [`projected ${money(projected)}`, `allowance ${single} single, ${joint} joint`],
    }];
  }

  const unused = amount - projected;
  /* THE JOINT ALLOWANCE IS SHARED, AND KHIPU SEES ONE PERSON'S RECORDS. A spouse's
     investment income held elsewhere uses the same room, so "unused" is only what the
     income Khipu holds leaves, and says so. */
  const sharedRoom = allowance.jointAmount !== undefined && i.joint === true;
  if (unused > amount * 0.25) {
    return [{
      id: "allowance-unused",
      domain: "tax",
      title: `${allowance.localName ?? allowance.label} largely unused${sharedRoom ? " by the income Khipu holds" : ""}`,
      detail:
        `Projected investment income is ${money(projected)} against an allowance of ` +
        `${allowance.currency ?? currency} ${amount.toLocaleString("en-US")}. ` +
        (sharedRoom
          ? `${money(unused)} of the joint allowance is left by the investment income Khipu holds; ` +
            `a spouse's income held elsewhere is not counted and uses the same room.`
          : `${money(unused)} of tax-free room goes unused this year.`),
      action:
        "Tax-free room does not carry forward. Distributing funds or interest-bearing " +
        "cash held inside the allowance costs nothing to use.",
      href: "/settings",
      severity: "low",
      basedOn: [`projected dividends ${money(projected)}`, `allowance ${amount}`],
    }];
  }
  if (unused < 0) {
    // Above the allowance the excess is taxed, so the saving from a filed
    // exemption order is real money and can be ranked.
    const taxed = -unused;
    const rate = 26.375;   // flat investment-income rate where one applies
    return [{
      id: "allowance-exceeded",
      domain: "tax",
      title: `Investment income above the ${allowance.localName ?? allowance.label}`,
      detail:
        `Projected ${money(projected)} against an allowance of ${inAllowanceCurrency(amount)}. ` +
        `About ${money(taxed)} is taxable.`,
      action: allowance.note,
      href: "/settings",
      annualValue: taxed * (rate / 100),
      basedOn: [`projected ${money(projected)}`, `allowance ${amount}`],
    }];
  }
  return [];
}

/**
 * How urgent a fund that is short of its target is, by how far short.
 *
 * Under half the target is critical. Between half and 80% is high. Nearer the
 * target than that is medium: a fund at 90% is a gap to close, and ranking it
 * with an empty fund sends the reader to the wrong thing first.
 */
export function shortfallSeverity(months: number, target: number): Signal["severity"] {
  if (months < target / 2) return "critical";
  if (months < target * 0.8) return "high";
  return "medium";
}

/** A deadline, on the severity scale the rest of the report already uses. */
function severityOfDeadline(daysLeft: number | null): Signal["severity"] {
  if (daysLeft === null) return "medium";
  if (daysLeft <= 14) return "critical";
  if (daysLeft <= 30) return "high";
  return "medium";
}

/**
 * One commitment finding, as a cross-domain signal.
 *
 * EXPORTED AND PURE SO THE JUDGEMENT CAN BE TESTED. `buildSignals` needs a
 * database, a profile and a clock; this needs a literal. The decision worth
 * guarding is not that the fold happened — it is which side of the report each
 * kind lands on, and that is decidable from the finding alone.
 */
export function commitmentSignal(i: Insight): Signal {
  const annual = ANNUAL_KINDS.has(i.kind) && i.impact > 0;
  return {
    id: `commitment-${i.kind}-${i.subscriptionId ?? i.ids.join("-")}`,
    domain: "commitments",
    title: i.title,
    detail: i.detail,
    href: "/subscriptions",
    ...(annual ? { annualValue: i.impact } : { severity: severityOfDeadline(i.daysLeft) }),
    basedOn: i.impact > 0
      ? [`${fmtMoney(i.impact, i.currency)}${annual ? " a year" : " at stake"}`,
         ...(i.daysLeft !== null ? [`${i.daysLeft} days left`] : [])]
      : [`${i.ids.length} commitment${i.ids.length === 1 ? "" : "s"}`],
  };
}

/**
 * The cash position: what sits idle and how many months liquid assets cover.
 *
 * ONE DEFINITION, TWO READERS: the idle-cash and emergency-fund signals below
 * and `GET /cash-position` both read it, so the figure an agent is handed is the
 * one the signal quoted, not a re-derivation that could drift.
 */
async function cashPositionOf(scope: Scope, d: FinanceData, prefs: Preferences) {
  const idle = idleCash(d, prefs);
  /* THE CLOSED MONTHS, NOT THE RUNNING ONE. This read "the newest full month,
     else the newest month", and every imported month is partial — so the
     runway below was judged against however many days of the current month
     had happened, and an emergency-fund alarm could fire on the 3rd of the
     month. `lib/baseline.ts` carries the whole argument. */
  const m = (await baselineFor(scope)).baseline.metrics ?? null;
  /* LIVING COSTS, NOT COMMITTED SPEND. This divided by `committed` — fixed
     costs plus investing — which left out the groceries a shock does not stop
     and counted the contributions it does: the more a reader saved, the
     shorter their runway read. A runway is how long cash covers living. */
  const living = m ? m.fixed + m.variable : 0;
  const runway = m ? emergencyRunway(d, living, prefs) : null;
  return { idle, living, runway, metrics: m };
}

/** `computeCashPosition` for a caller with no read model of its own. */
export async function computeCashPosition(scope: Scope) {
  const [d, profile] = await Promise.all([getFinanceData(scope), getProfile(scope)]);
  const position = await cashPositionOf(scope, d, profile.preferences);
  return { ...position, currency: profile.currency, prefs: profile.preferences };
}

export function computeSignals(scope: Scope): Promise<SignalReport> {
  /* THE PROMISE IS MEMOISED, NOT THE REPORT, and `db/rollup.ts` § allPeriods
     carries the argument: the overview asks for this, the signals rail asks for
     it, and caching the promise means the second joins the first read rather
     than starting its own. That is the 1.9-second render `cache.ts` was written
     for. */
  return memo(`signals:${scope.userId}`, () => buildSignals(scope));
}

/**
 * ASYNC BECAUSE THE ROLLUP IS, AND `getProfile` IS STILL SYNCHRONOUS.
 *
 * khipu-private#143 moved the rollup onto the reporting port, so `getFinanceData` returns a
 * promise and everything that reads it follows. The profile did not move — it is
 * read synchronously at fifty-odd call sites and belongs to the batch that owns
 * settings, which is why `Reporting.baseCurrency()` exists rather than a profile
 * repository. So this function awaits one read and not the other, which is the
 * honest state of a module-by-module sweep rather than an oversight.
 */
async function buildSignals(scope: Scope): Promise<SignalReport> {
  const d = await getFinanceData(scope);
  const profile = (await getProfile(scope));
  const prefs = profile.preferences;
  const currency = profile.currency;
  const out: Signal[] = [];

  // Same formatter the UI uses, so a figure quoted inside a recommendation
  // matches the tile it refers to character for character.
  const money = (n: number) => fmtMoney(n, currency);

  /* --------------------------------- cash --------------------------------- */

  const { idle, living, runway, metrics: m } = await cashPositionOf(scope, d, prefs);
  if (idle.total > 0 && idle.forgone > 0) {
    out.push({
      id: "idle-cash",
      domain: "cash",
      title: "Cash earning nothing",
      detail:
        `${money(idle.total)} sits in ${idle.accounts.length} account` +
        `${idle.accounts.length === 1 ? "" : "s"} paying under ${prefs.idleCashRate}%. ` +
        `Against a ${idle.benchmarkRate}% money-market rate that is ${money(idle.forgone)} a year ` +
        `given up for no additional risk.` +
        // An account with no rate entered is not counted above: the yield claim
        // is made only about rates the reader stated.
        (idle.unrated.length
          ? ` A further ${money(idle.unratedTotal)} in ${idle.unrated.length} account` +
            `${idle.unrated.length === 1 ? "" : "s"} has no rate set, so it is not counted.`
          : ""),
      action:
        "Move what you do not need within a month into a money-market fund or a " +
        "notice account. Keep the emergency fund itself instantly accessible.",
      href: "/#networth",
      annualValue: idle.forgone,
      basedOn: [
        ...idle.accounts.map((a) => `${a.name} ${money(a.balance)} @ ${a.interestRate}%`),
        ...idle.unrated.map((a) => `${a.name} ${money(a.balance)} — rate not set`),
      ],
    });
  }

  if (runway?.months !== undefined && m && !runway.ok) {
    const shortfall = (runway.target - runway.months) * living;
    out.push({
      id: "emergency-short",
      domain: "cash",
      title: "Emergency fund below target",
      // No annual value: this is a risk, not a yield. Inventing one to make it
      // sort above a real cash saving would be dishonest.
      detail:
        `Liquid assets cover ${runway.months.toFixed(1)} months of living costs against ` +
        `your ${runway.target}-month target — a shortfall of about ${money(shortfall)}.`,
      action: `Direct surplus here before any new investment until it reaches ${runway.target} months.`,
      href: "/#networth",
      severity: shortfallSeverity(runway.months, runway.target),
      basedOn: [
        `liquid ${money(runway.liquid)}`,
        `living costs ${money(living)}/mo`,
      ],
    });
  }

  if (runway?.months !== undefined && m && runway.months > runway.target * 2) {
    const excess = runway.liquid - runway.target * living;
    out.push({
      id: "emergency-excess",
      domain: "cash",
      title: "More cash than the plan needs",
      detail:
        `Liquid assets cover ${runway.months.toFixed(0)} months against a ${runway.target}-month ` +
        `target. ${money(excess)} beyond the buffer is sitting out of the market.`,
      action:
        "Decide whether this is earmarked for something. If not, it belongs in the " +
        "portfolio or in a higher-yielding account.",
      href: "/#networth",
      severity: "medium",
      basedOn: [`liquid ${money(runway.liquid)}`, `target ${runway.target} months`],
    });
  }

  /* ------------------------------- portfolio ------------------------------ */

  /* ACCOUNT NAMES, because the findings below now print where a fund is held
     — "trading212-invest and traderepublic-depot" read like a stack trace. */
  const pf = analysePortfolio(portfolioHoldings(d), new Map(d.accounts.map((a) => [a.id, a.name])));

  if (pf.positions.length && pf.concentration.top1 > prefs.concentrationWarn) {
    out.push({
      id: "concentration",
      domain: "portfolio",
      title: "One position dominates",
      detail:
        `${pf.positions[0]!.name} is ${pf.concentration.top1.toFixed(1)}% of the portfolio, ` +
        `above your ${prefs.concentrationWarn}% threshold. Top three together are ` +
        `${pf.concentration.top3.toFixed(1)}%.`,
      action:
        "Direct new contributions elsewhere rather than selling — it rebalances without " +
        "realising a gain.",
      href: "/#portfolio",
      severity: pf.concentration.top1 > prefs.concentrationWarn * 1.6 ? "high" : "medium",
      basedOn: [`top position ${pf.concentration.top1.toFixed(1)}%`,
                `Herfindahl ${pf.concentration.herfindahl}`],
    });
  }

  for (const dup of pf.duplicates) {
    out.push({
      id: `duplicate-${dup.isin}`,
      domain: "portfolio",
      title: "Same fund at two brokers",
      detail:
        `${dup.name} (${dup.isin}) is held at ${dup.accounts.length} brokers, together ` +
        `${money(dup.value)} — ${dup.weight.toFixed(1)}% of the portfolio. Two lines in a ` +
        `table read as diversification when they are one position.`,
      action:
        "Consolidate at one broker when you next transact. Cost base and annual tax " +
        "reporting are tracked per broker, so this duplicates the paperwork too.",
      href: "/#portfolio",
      severity: "low",
      basedOn: [`${dup.isin} ${money(dup.value)}`, `held at ${dup.accounts.join(" and ")}`],
    });
  }

  /* EVERY RAISED OVERLAP, AND WHICH FUNDS MAKE IT UP. This raised only the
     largest and counted its funds, while the Allocation reading listed them —
     so the detail a reader needed lived on the surface this app is moving
     observations off. `overlapsRaised` is the shared bar. */
  for (const o of overlapsRaised(pf.overlaps)) {
    out.push({
      id: `overlap-${slugOf(o.theme)}`,
      domain: "portfolio",
      title: "Less diversified than it looks",
      detail:
        `${o.weight.toFixed(1)}% of the portfolio (${money(o.value)}) is the ` +
        `same underlying exposure — ${o.theme} — bought through ` +
        `${o.names.length} different funds.`,
      action: "Holding more funds is not the same as holding more diversification. Check whether the split is deliberate.",
      href: "/portfolio",
      severity: "medium",
      basedOn: [`${o.theme} ${o.weight.toFixed(1)}%`, ...o.names],
    });
  }

  /* ---------------------------------- tax --------------------------------- */

  const dividends = await analyseDividends(scope, pf.total);
  const jurisdiction = getJurisdiction(profile.residence);
  const allowance = jurisdiction.allowances[0];

  if (allowance?.amount && dividends.projected12 > 0 && profile.residence) {
    out.push(...allowanceSignals({
      projected: dividends.projected12,
      allowance,
      joint: jurisdiction.jointlyAssessed?.(profile.taxAnswers),
      currency,
    }));
  }

  /* -------------------------------- income -------------------------------- */

  if (m && !m.savingsWithheld && m.surplus > 0 && m.savingsRate < prefs.targetSavingsRate) {
    const gap = ((prefs.targetSavingsRate - m.savingsRate) / 100) * m.netIncome;
    /* THE WINDOW IS NAMED. This is a typical month of the last closed months, and the
       Overview's tiles are a window the reader picked; two honest rates for one
       target read as one wrong figure until each says which months it is of. */
    const window = spanOf((await baselineFor(scope)).baseline.months);
    out.push({
      id: "savings-gap",
      domain: "income",
      title: "Below your savings target",
      detail:
        `Saving ${m.savingsRate.toFixed(1)}% in a typical month (the median of ${window}) ` +
        `against a ${prefs.targetSavingsRate}% target. ` +
        `Closing the gap is ${money(gap)} a month, and there is ${money(m.surplus)} of ` +
        `unallocated surplus to do it with.`,
      action: "Automate the difference on payday. A standing order beats intention.",
      href: "/#cashflow",
      severity: "medium",
      basedOn: [`savings rate ${m.savingsRate.toFixed(1)}% (${window} median)`, `surplus ${money(m.surplus)}/mo`],
    });
  }

  /* ------------------------------ data health ----------------------------- */

  const mismatches = await reconcilePositions(scope);
  if (mismatches.length) {
    out.push({
      id: "reconcile",
      domain: "data",
      title: "Reconstructed positions do not match the broker",
      detail:
        `${mismatches.length} position${mismatches.length === 1 ? "" : "s"} differ from what the ` +
        `broker reports — worst is ${mismatches[0]!.name} at ` +
        `${mismatches[0]!.deltaPct > 0 ? "+" : ""}${mismatches[0]!.deltaPct.toFixed(1)}%. ` +
        `Every return figure is built on these quantities.`,
      action: "Usually a missing corporate action or a partial export. Re-import the full history.",
      href: "/sources/import",
      severity: "critical",
      basedOn: mismatches.slice(0, 3).map(
        (x) => `${x.name}: ${x.reconstructed.toFixed(2)} vs ${x.actual.toFixed(2)}`),
    });
  }

  // Onto the port: `Reporting.uncategorisedSpend()`, shared with
  // `src/lib/onboarding.ts` — see `src/domain/reporting.ts` § UncategorisedSpend
  // for why one query answers both.
  const uncategorised = await scope.store.reports.uncategorisedSpend(INVESTMENT_INSTITUTION_LIST);

  if (uncategorised.uncategorised > 0) {
    out.push({
      id: "uncategorised",
      domain: "data",
      title: "Spending not categorised",
      detail:
        `${uncategorised.uncategorised} transactions totalling ` +
        `${money(uncategorised.uncategorisedAmount)} have no category, ` +
        `so they are missing from every budget and trend.`,
      action: "Ask for rule suggestions — one approved pattern usually clears dozens of rows.",
      href: "/transactions",
      severity: uncategorised.uncategorisedAmount > 2000 ? "high" : "medium",
      basedOn: [`${uncategorised.uncategorised} rows`, money(uncategorised.uncategorisedAmount)],
    });
  }

  if (pf.positions.length && pf.pricedCoverage < 95) {
    out.push({
      id: "unpriced",
      domain: "data",
      title: "Portfolio not fully priced",
      detail:
        `${(100 - pf.pricedCoverage).toFixed(0)}% of the portfolio by value has no market price, ` +
        `so the total is part cost basis and no return can be reported for it.`,
      action: "Run a price refresh, or set the symbol by hand for anything that will not resolve.",
      href: "/settings",
      severity: "high",
      basedOn: [`${pf.pricedCoverage.toFixed(0)}% priced`,
                `${pf.positions.length - pf.pricedCount} positions unpriced`],
    });
  }

  // `cutoff` COMPUTED HERE, NOT INLINED AS `date('now', '-7 day')` IN THE
  // QUERY: a `.sql` file has no business knowing what day it is.
  const staleCutoff = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
  const staleCount = await scope.store.reports.stalePrices(staleCutoff);
  if (staleCount > 0) {
    out.push({
      id: "stale-prices",
      domain: "data",
      title: "Prices are going stale",
      detail: `${staleCount} instrument${staleCount === 1 ? " has" : "s have"} no close in the last week.`,
      action: "Refresh market data in Settings.",
      href: "/settings",
      severity: "low",
      basedOn: [`${staleCount} instrument${staleCount === 1 ? "" : "s"}`],
    });
  }

  /* ------------------------------- spending ------------------------------- */

  /* ONE MONTH THAT COST A LOT MORE THAN THAT CATEGORY USUALLY DOES.
     `lib/category-spike.ts` carries the arithmetic and the argument for it —
     most notably that the baseline excludes the month being measured, which is
     the step the familiar version of this finding skips.

     NO ANNUAL VALUE, DELIBERATELY. A single month of overspending is not a
     yearly saving, and multiplying it by twelve would put the largest figure on
     the page against the least durable finding. It ranks by severity, and the
     severity is how far over it went. */
  const spikes = categorySpikes(
    await scope.store.reports.categorySpend(currency, INVESTMENT_INSTITUTION_LIST),
    { thisMonth: new Date().toISOString().slice(0, 7) },
  );
  for (const sp of spikes.slice(0, SPIKES_SHOWN)) {
    out.push({
      id: `category-spike-${sp.categoryId}`,
      domain: "cash",
      title: `${sp.name} cost more than usual`,
      detail:
        `${sp.name} came to ${money(sp.spent)} in ${monthLabel(sp.month)}, against a typical ` +
        `${money(sp.typical)} over the ${sp.months} months before it — ${money(sp.overBy)} more, ` +
        `or ${sp.pct}% over. It is the most that category has cost in a month.`,
      action:
        "Worth a look at the transactions behind it: a one-off is nothing to do, a new " +
        "recurring charge is.",
      href: "/transactions",
      /* NEVER ABOVE `medium`, WHICH IS A CLAIM ABOUT WHAT THIS FINDING IS.
         The first cut graded it by percentage — 150% over and up was "high" —
         and in testing every spike cleared that bar: 412%, 1180%, 1760%. A
         small category doubling produces a huge percentage and a modest amount
         of money, so the grade measured the size of the denominator. Worse, it
         put three overspent months above an emergency fund seven months short
         of its target, which is the ranking failing at the only job it has.

         A SINGLE MONTH THAT COST MORE THAN USUAL IS NOT A RISK TO THE READER'S
         POSITION. It is worth a look — it may be a one-off, and it may be a new
         recurring charge — and `worthAttention` is ordered so that things which
         are genuinely one or the other sit above it. The euro amounts still
         rank the spikes against each other, in `categorySpikes`. */
      severity: "medium",
      basedOn: [
        `${monthLabel(sp.month)} ${money(sp.spent)}`,
        `typical ${money(sp.typical)}`,
        `${sp.months} months of history`,
      ],
    });
  }

  /* ----------------------------- commitments ------------------------------ */

  /* THE SECOND RANKED-ADVICE ENGINE, FOLDED IN.
     `lib/subscriptions/insights.ts` has produced ranked findings with a money
     figure since Subscriptions was built, and they reached exactly one page.
     Two engines ranking the same reader's money against different scales is how
     "€152 a year you could cancel" stayed invisible to a cross-domain view that
     was busy reporting a €40 allowance gap.

     WHICH SIDE A FINDING LANDS ON IS THE WHOLE CARE HERE, and the rule is the
     one this file opens with: a signal enters `worthMoney` only when its figure
     is a PER-YEAR figure by construction. Three of the six kinds are —

       price-rose      the difference, annualised by the cycle, at the same service
       annual-cheaper  the yearly price against twelve of the monthly one
       trial-ending    a recurring charge that has not started yet

     — and three are not:

       notice-due      `costOfMissing` is one lock-in term, which may be two
                       years. Dividing it by the term to make it annual would be
                       inventing the comparability this file refuses to fake.
       stopped         the figure is what it costs, but the finding is "your
                       payment may have failed", which is not money on the table.
       terms-unknown   impact is zero because it is a gap in the DATA.

     THE DEADLINE BECOMES SEVERITY RATHER THAN A SECOND SORT KEY. The
     subscriptions module argues, correctly, that a saving expiring on Thursday
     outranks a larger one that will still be there next month. Encoding that as
     its own ordering field would give this report a third ranking rule for one
     list; mapping `daysLeft` onto the severity scale already in use puts the
     urgent ones at the top of `worthAttention` using the machinery that exists. */
  for (const i of await reviewCommitments(scope)) out.push(commitmentSignal(i));

  /* -------------------------------- goals --------------------------------- */

  /* A GOAL FALLING BEHIND, from the plan the Goals page reads — the same memoised
     promise, so the overview pays for no second plan. Severity, no annual value:
     `lib/goals/signal.ts`. */
  {
    const { plan, currency: goalCurrency } = await goalsPlanFor(
      scope, { living, runway, metrics: m });
    out.push(...goalSignals(plan, goalCurrency));
  }

  /* ------------------------------- property ------------------------------- */

  /* MONEY ALREADY LATE, A FIXED RATE ENDING, A LARGE INSTALMENT AHEAD, read off
     the property read model the property pages share — the same memoised promise,
     no new query. Loans with no property come from `listOtherLoans`, memoised the
     same way, because a car loan's rate ends as surely as a mortgage's. Severity, no annual value: `lib/property/signal.ts`. */
  out.push(...propertySignals(await listProperties(scope), todayIso(), await listOtherLoans(scope)));

  /* ------------------------------ retirement ------------------------------ */

  /* A RETIREMENT SHORTFALL, from the reading the Retirement panel and the Goal
     ladder share (`retirementReadingFor`, once per request). Severity, no annual
     value: `lib/goals/retirement-signal.ts`. */
  out.push(...retirementSignals(await retirementReadingFor(scope, d, prefs, todayIso()), currency));

  /* -------------------------------- equity -------------------------------- */

  /* A CLIFF COMING UP AND A STALE SHARE PRICE, from the Grants and the employer's
     price on file. Severity, no annual value, and no currency in the words: equity
     stays outside net worth and outside "on the table" — `lib/equity-signal.ts`. */
  {
    const [employers, grants] = await Promise.all([listEmployers(scope), listGrants(scope)]);
    out.push(...equitySignals(grants, employers, todayIso()));
  }

  /* ------------------------------ tax year-end ----------------------------- */

  /* DATED THINGS TO DO BEFORE A DATE, from the residence's Tax pack: a loss
     certificate request, next year's allowance split, a coin lot's one-year mark.
     Each is gone the day after its date and none carries an annual value, so they
     reach `worthAttention` and never the headline total. A residence with no forms
     yields none: `lib/tax/year-end.ts`. */
  out.push(...await taxYearEndSignals(scope, todayIso()));

  /* -------------------------------- ranking ------------------------------- */

  return rankSignals(out, currency);
}

/** The two-group ranking, pure so a test can hand it literals. */
export function rankSignals(out: Signal[], currency: string): SignalReport {
  const worthMoney = out
    .filter((x): x is Signal & { annualValue: number } => (x.annualValue ?? 0) > 0)
    .sort((a, b) => b.annualValue - a.annualValue);

  const worthAttention = out
    .filter((x) => !(x.annualValue && x.annualValue > 0))
    .sort((a, b) =>
      SEVERITY_ORDER[a.severity ?? "low"] - SEVERITY_ORDER[b.severity ?? "low"]);

  return {
    worthMoney,
    worthAttention,
    totalOnTheTable: worthMoney.reduce((s, x) => s + x.annualValue, 0),
    currency,
  };
}

/* --------------------------------- summary -------------------------------- */

export type Overview = {
  currency: string;
  /**
   * Who the greeting is for: the first word of the account's name, or absent.
   * NEVER THE EMAIL, which the profile falls back to — "Welcome back,
   * alex@example.com" reads as a system talking to an address, not to a person.
   */
  greetName?: string;
  netWorth: ReturnType<typeof netWorth>;
  /**
   * Change in PORTFOLIO value over the last year — not net worth.
   *
   * The distinction is not pedantry. Net worth needs a history of total
   * balances, and balances are only snapshotted when a source syncs, so there
   * are a handful of dates covering different accounts each time. Presenting
   * the portfolio's change under a net-worth heading would be a real lie: the
   * percentage is against the portfolio's own base, not the total.
   */
  portfolioChange?: { amount: number; pct: number; since: string };
  /** True once enough balance history exists to trend net worth honestly. */
  netWorthTrendAvailable: boolean;
  /* THE FOUR GAUGES, measured over the closed months in `baseline` — the
     Financial Health Network's Spend, Save and Borrow pillars as the figures a
     reader can check: surplus, savings rate, runway, debt against assets. */
  monthlySurplus?: number;
  savingsRate?: number;
  savingsLabel?: string;
  /** Why `savingsRate` is absent while `monthlySurplus` is not: the condition, in words. */
  savingsWithheld?: string;
  /** Money moved to or from accounts Khipu does not hold in the typical month: in neither the surplus nor the rate. */
  ownTransfers?: OwnTransfers;
  savingsTarget: number;
  /** What the gauges average over: "Jun–Aug 2026". Absent when nothing is closed. */
  baselineLabel?: string;
  /** The source whose last sync holds the baseline back, if one does. */
  heldBackBy?: { name: string; since: string };
  /** API sources that have stopped feeding the figures. */
  gaps: Array<{ name: string; since: string; failing: boolean }>;
  /** The financial health score — the overview's headline. `lib/health-score.ts`. */
  health: HealthScore;
  /** Its daily snapshots over the last year, oldest first. */
  healthHistory: HealthScorePoint[];
  /** The year of closed months the score's flow checks read. */
  year?: YearTotals;
  /* THE CHARTS UNDER THE SCORE, each pointing at something to do — and each
     read from data this request already loaded (the 15-month window, the
     portfolio, the memoised subscription list), so none is a new query. */
  /** What is owned, by class — the Spread check's subject. */
  assets: Array<{ label: string; value: number }>;
  /** Committed spending, the next twelve months, and its notice cliffs. */
  committed: Array<{ month: string; total: number; charges: Array<{ name: string; date: string; amount: number }> }>;
  /** Commitments in that scope with no exchange rate, so in no month. The figure is short by them. */
  committedLeftOut: number;
  pins: Pin[];
  /** This month so far, against a typical one; absent before any closed month. */
  soFar?: {
    label: string; day: number; days: number;
    spentVariable: number; typicalVariable: number;
    /** A source that has stopped syncing, so this month is short of its spending. */
    incompleteBecause?: string;
  };
  periodLabel?: string;
  portfolioValue: number;
  portfolioReturn?: number;
  portfolioReturnLabel?: string;
  runwayMonths?: number;
  runwayTarget: number;
  projectedDividends: number;
  signals: SignalReport;
  /** Recent months for the spend-trend chart, oldest first. See `monthlyBars`. */
  months: MonthBar[];
};

/**
 * The home page's figures.
 *
 * Six numbers, chosen because each answers a different question — am I richer,
 * am I spending sustainably, are the investments working, could I absorb a
 * shock. Adding a seventh makes it a report rather than an overview.
 */
export function computeOverview(scope: Scope): Promise<Overview> {
  return memo(`overview:${scope.userId}`, () => buildOverview(scope));
}

/** The overview's charts, from what the request has already read. */
async function overviewCharts(
  scope: Scope, nw: ReturnType<typeof netWorth>, pf: ReturnType<typeof analysePortfolio>,
) {
  const subs = await listSubscriptions(scope);
  const today = new Date().toISOString().slice(0, 10);
  /* THE SAME LIST THE COMMITTED LADDER ADDS UP, narrowed to the scope the Overview names (#118). */
  const ahead = await committedOfScope(scope, "subscriptions");
  return {
    assets: ownedByKind(nw, pf.byAssetClass),
    committed: ahead.months,
    committedLeftOut: ahead.leftOut,
    pins: cliffPins(subs.filter((x) => isPrimaryKind(x.kind)), today),
  };
}

/** Async for the reason `buildSignals` above states. */
async function buildOverview(scope: Scope): Promise<Overview> {
  const d = await getFinanceData(scope);
  const profile = (await getProfile(scope));
  const prefs = profile.preferences;

  const nw = netWorth(d);
  /* THE CLOSED MONTHS, NOT THE NEWEST ONE — see `lib/baseline.ts` for the
     three-day month this used to put on the home screen. */
  const { baseline, gaps } = await baselineFor(scope);
  const m = baseline.metrics ?? null;
  // Living costs, as the findings divide by — see there.
  const runway = m ? emergencyRunway(d, m.fixed + m.variable, prefs) : null;
  const span = (months: string[]) => {
    const oldest = months.at(-1), newest = months[0];
    return !newest ? undefined
      : oldest === newest ? monthLabel(newest)
        : `${monthLabel(oldest!).split(" ")[0]}–${monthLabel(newest)}`;
  };
  const baselineLabel = span(baseline.months);

  /* THIS MONTH, AS IT STANDS — the one thing the gauges deliberately leave out.
     Discretionary spend only, against a typical month's; `lib/pillars.ts`
     § monthPace says why not the whole. */
  const now = new Date();
  const thisMonth = now.toISOString().slice(0, 7);
  const open = d.periods.find((p) => p.id === thisMonth);
  const soFar: Overview["soFar"] = m && open ? {
    label: monthLabel(thisMonth),
    day: now.getUTCDate(),
    days: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate(),
    spentVariable: open.lines.filter((l) => l.bucket === "variable").reduce((n, l) => n + l.amount, 0),
    typicalVariable: m.variable,
    incompleteBecause: gaps[0]?.name,
  } : undefined;
  const bars = monthlyBars(d.periods, baseline.closedThrough);
  const pf = analysePortfolio(portfolioHoldings(d));
  const dividends = await analyseDividends(scope, pf.total);
  /* THE SAME QUESTION THE PAGE ASKS, so it is answered once. This called
     `analysePerformance(scope)` with no benchmark while the overview page asked
     WITH one — and the memo key includes the benchmark, so the heaviest
     analysis in the app ran twice on every load of the home screen. */
  const bench = await defaultBenchmark(scope);
  const perf = (await analysePerformance(scope, { benchmarkSymbol: bench?.symbol, benchmarkLabel: bench?.label }));

  // Net worth trend needs a history of totals, which only exists once the app
  // has been running a while. Derived from the portfolio curve where present —
  // honest about covering only the priced part rather than inventing the rest.
  let portfolioChange: Overview["portfolioChange"];
  // Not from a curve that went negative: its last year is not a value.
  if (perf && !perf.curveWithheld && perf.points.length > 30) {
    const yearAgo = perf.points.find(
      (p) => p.date >= new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10),
    );
    const now = perf.points.at(-1)!;
    if (yearAgo && yearAgo.value > 0) {
      portfolioChange = {
        amount: now.value - yearAgo.value,
        pct: ((now.value - yearAgo.value) / yearAgo.value) * 100,
        since: yearAgo.date,
      };
    }
  }

  // A net-worth trend needs total balances observed repeatedly. Balances are
  // only written when a source syncs, so early on there are a few dates each
  // covering a different subset of accounts — enough to plot, not enough to
  // mean anything. Say so rather than draw it.
  //
  // Onto the port: `Reporting.multiAccountBalanceDates()`. Scoped INSIDE the
  // subquery there, for the reason its own doc comment gives: unscoped,
  // `HAVING COUNT(*) > 1` was satisfied by two DIFFERENT users each
  // snapshotting one account on the same day, and the net-worth trend unlocked
  // on data that did not exist.
  const snapshotDates = await scope.store.reports.multiAccountBalanceDates();

  const owner = profile.owner?.trim();
  return {
    currency: profile.currency,
    greetName: owner && !owner.includes("@") ? owner.split(/\s+/)[0] : undefined,
    netWorth: nw,
    portfolioChange,
    netWorthTrendAvailable: snapshotDates >= 3,
    monthlySurplus: m?.surplus,
    /* No rate on no income: a month with nothing earned has no share of it
       saved, and "0.0%" would claim one. */
    savingsRate: m && !m.savingsWithheld ? m.savingsRate : undefined,
    savingsLabel: m && !m.savingsWithheld ? m.savingsBand.label : undefined,
    ...(m?.savingsWithheld ? { savingsWithheld: m.savingsWithheld } : {}),
    ...(m?.ownTransfers ? { ownTransfers: m.ownTransfers } : {}),
    savingsTarget: prefs.targetSavingsRate,
    baselineLabel,
    heldBackBy: baseline.heldBackBy,
    gaps,
    periodLabel: baselineLabel,
    portfolioValue: pf.total,
    // Undefined when a trade could not be converted (khipu-private#162): silence over a return the reason disowns.
    portfolioReturn: perf?.tradesWithheld ? undefined : perf?.twrAnnualised ?? perf?.twr,
    portfolioReturnLabel: perf?.twrAnnualised !== undefined ? "a year, time-weighted" : "time-weighted",
    runwayMonths: runway?.months,
    runwayTarget: prefs.emergencyMonths,
    projectedDividends: dividends.projected12,
    signals: await computeSignals(scope),
    /* Oldest first, real months only, and the selection rules now live in
       `selectors.ts` beside the ranked list they have to agree with (khipu-private#76) —
       the bar is the height of a bucket and the ranked rows are what is inside
       it, so a change to one that is not a change to the other is a screen
       disagreeing with itself. It was inline here, where nothing could call it
       without a `Scope` and so nothing tested it. */
    months: bars,
    soFar,
    ...(await overviewCharts(scope, nw, pf)),
    health: await scoreFor(scope),
    healthHistory: await scoreHistory(scope),
    year: baseline.year,
  };
}
