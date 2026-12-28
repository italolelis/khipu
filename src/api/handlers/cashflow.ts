/* ---------------------------------------------------------------------------
   THE CASHFLOW ENDPOINTS (khipu-private#252), over the SAME Operations the Cashflow page
   calls (`src/services/cashflow.ts`).

   WHAT IS WITHHELD: the savings rate, when no income landed in the month. The
   domain returns 0 there (`hasIncome` is its flag), and "you saved 0% of
   nothing" is a claim; on the wire it is WITHHELD with that reason. Everything
   else about a month is a sum of what is recorded and is KNOWN, a month that has
   only part of its statements saying so in `coverage` and `coverage_note`.

   `GET /signals` AND `GET /cash-position` (spec story 25/26) are the overview's
   substance. Signals are the page's own `SignalReport`, each amount given its
   currency; the runway is WITHHELD with the condition when no month has closed or
   nothing was spent in it (the domain says `undefined`; 0 months would claim an
   empty emergency fund), and idle cash is KNOWN even when it is nothing, because
   a count of nothing is zero. `target_months` and the two rates are the owner's
   settings, plain numbers by design: they are inputs, not measurements.

   AN UNKNOWN MONTH IS 404, where the page falls back to the latest: a person
   hand-editing a URL is better served by a real month than an empty page, an
   agent that asked for March must not be handed April under March's name.
--------------------------------------------------------------------------- */
import {
  getCashflow as getCashflowOp, getCashflowMonths as getCashflowMonthsOp,
  getCashPosition as getCashPositionOp, getSignals as getSignalsOp, type MonthFigures,
} from "@/services/cashflow";
import type { Signal } from "@/lib/signals";
import { ApiProblem } from "../problem";
import { money, moneyFigure, numberFigure, type DomainFigure, type Withhold } from "../figure";
import { need, type Handler } from "../handler-types";

const coverage = (c: string) => (c === "partial" ? "PARTIAL" : "FULL") as "FULL" | "PARTIAL";

/** Three years: how far back the money flow reaches too (`lib/money-flow-read.ts`). */
const MAX_RANGE_MONTHS = 36;

const monthNumber = (id: string) => Number(id.slice(0, 4)) * 12 + Number(id.slice(5)) - 1;

/** The range a list query asks for, or undefined for the plain list. Half a range is not guessed at. */
function rangeOf(from: string | undefined, to: string | undefined) {
  if (from === undefined && to === undefined) return undefined;
  if (from === undefined || to === undefined) {
    throw new ApiProblem("invalid-request", "Give `from` and `to` together, or neither.");
  }
  if (from > to) throw new ApiProblem("invalid-request", "`from` is after `to`.");
  if (monthNumber(to) - monthNumber(from) >= MAX_RANGE_MONTHS) {
    throw new ApiProblem("invalid-request", `A range covers at most ${MAX_RANGE_MONTHS} months.`);
  }
  return { from, to };
}

/** One month in full: what `GET /cashflow-months/{month}` answers, and what a range carries per month. */
function monthToWire({ period: p, metrics: m, variance, currency: cur }: MonthFigures) {
  return {
    id: p.id, label: p.label, coverage: coverage(p.coverage), coverage_note: p.coverageNote ?? null,
    derived: p.derived, base_currency: cur,
    net_income: moneyFigure(p.netIncome, cur),
    spending: {
      fixed: moneyFigure(m.fixed, cur), invest: moneyFigure(m.invest, cur),
      variable: moneyFigure(m.variable, cur), total: moneyFigure(m.spend, cur),
      surplus: moneyFigure(m.surplus, cur),
    },
    savings_rate: numberFigure(m.savingsWithheld ? { withheld: m.savingsWithheld } : m.savingsRate),
    net_sales: money(p.netSales ?? 0, cur),
    own_transfers: { in: money(p.ownTransfers?.in ?? 0, cur), out: money(p.ownTransfers?.out ?? 0, cur) },
    income_sources: (p.income ?? []).map((i) => ({ source: i.source, amount: money(i.amount, cur) })),
    budget_variance: variance.map((v) => ({
      category_id: v.categoryId, name: v.category, limit: money(v.monthly, cur),
      actual: money(v.actual, cur), difference: money(v.delta, cur), over: v.over,
    })),
    lines: p.lines.map((l) => ({
      category_id: l.categoryId ?? null, category: l.category,
      bucket: l.bucket.toUpperCase() as "FIXED" | "INVEST" | "VARIABLE",
      amount: money(l.amount, cur), reconstructed: l.reconstructed === true,
    })),
  };
}

export const getCashflowMonths: Handler<"getCashflowMonths"> = async ({ ctx, query }) => {
  const months = await getCashflowMonthsOp(need(ctx), rangeOf(query.from, query.to));
  return {
    status: 200,
    body: {
      items: months.map((m) => ({
        id: m.id, label: m.label, coverage: coverage(m.coverage),
        coverage_note: m.coverageNote ?? null, derived: m.derived,
        ...(m.figures ? { figures: monthToWire(m.figures) } : {}),
      })),
    },
  };
};

export const getCashflow: Handler<"getCashflow"> = async ({ ctx, path }) => {
  const c = await getCashflowOp(need(ctx), { month: path.month, lean: true });
  const { period: p, metrics } = c;
  if (!p || !metrics || p.id !== path.month) throw new ApiProblem("not-found", "There is no cashflow for that month.");
  return { status: 200, body: monthToWire({ period: p, metrics, variance: c.variance, currency: c.data.meta.currency }) };
};

export const signalToWire = (sig: Signal, currency: string) => ({
  id: sig.id,
  domain: sig.domain.toUpperCase() as "CASH" | "PORTFOLIO" | "INCOME" | "COMMITMENTS" | "DATA" | "PROPERTY" | "EQUITY",
  title: sig.title,
  detail: sig.detail,
  ...(sig.action !== undefined ? { action: sig.action } : {}),
  ...(sig.href !== undefined ? { href: sig.href } : {}),
  ...(sig.annualValue !== undefined ? { annual_value: money(sig.annualValue, currency) } : {}),
  ...(sig.severity !== undefined ? { severity: sig.severity.toUpperCase() as "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" } : {}),
  based_on: sig.basedOn,
});

export const getSignals: Handler<"getSignals"> = async ({ ctx }) => {
  const r = await getSignalsOp(need(ctx), undefined);
  return {
    status: 200,
    body: {
      base_currency: r.currency,
      total_on_the_table: moneyFigure(r.totalOnTheTable, r.currency),
      worth_money: r.worthMoney.map((x) => signalToWire(x, r.currency)),
      worth_attention: r.worthAttention.map((x) => signalToWire(x, r.currency)),
    },
  };
};

const NO_CLOSED_MONTH: Withhold = {
  withheld: "no month has closed yet, so there are no living costs to measure liquid assets against",
};
const NO_LIVING_COSTS: Withhold = {
  withheld: "nothing was spent on living costs in the closed months, so liquid assets cannot be divided into months (this is not a runway of zero)",
};

export const getCashPosition: Handler<"getCashPosition"> = async ({ ctx }) => {
  const c = await getCashPositionOp(need(ctx), undefined);
  const cur = c.currency;
  const r = c.runway;
  const months: DomainFigure = !r ? NO_CLOSED_MONTH : r.months === undefined ? NO_LIVING_COSTS : r.months;
  return {
    status: 200,
    body: {
      base_currency: cur,
      runway: {
        months: numberFigure(months),
        target_months: c.prefs.emergencyMonths,
        liquid: moneyFigure(r ? r.liquid : NO_CLOSED_MONTH, cur),
        living_costs_monthly: moneyFigure(!r ? NO_CLOSED_MONTH : c.living > 0 ? c.living : NO_LIVING_COSTS, cur),
      },
      idle_cash: {
        total: moneyFigure(c.idle.total, cur),
        forgone_per_year: moneyFigure(c.idle.forgone, cur),
        threshold_rate: c.prefs.idleCashRate,
        benchmark_rate: c.idle.benchmarkRate,
        // `idleCash` keeps only accounts with a base balance above zero, so `baseBalance` is present.
        accounts: c.idle.accounts.map((a) => ({
          account_id: a.id, name: a.name, balance: money(a.baseBalance!, cur),
          ...(a.interestRate !== undefined && a.interestRate !== null ? { interest_rate: a.interestRate } : {}),
        })),
      },
    },
  };
};
