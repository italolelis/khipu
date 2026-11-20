/* ---------------------------------------------------------------------------
   THE RETIREMENT ENDPOINTS (khipu-private#284), over the SAME Operations the Retirement
   reading on the Goals page calls (`src/services/goals.ts`). `provisionFrom`,
   `stateIncomeFrom`, `projectPot` and `shortfallAgainstTarget` compute every
   figure; this file says them on the wire.

   FOUR READINGS, FOUR SIBLINGS, NEVER A SUM. Provision today is already inside
   net worth; state provision is a rate of income and in no net worth, so it is
   its own member and never a line of `provision` (GLOSSARY § State provision);
   the pot and the Shortfall are conditional. Nothing here adds one to another.

   WHERE A REASON COMES FROM:
     - the pot, its parts and every Shortfall figure carry the domain's own
       sentence, `projectPot`'s `why` or `shortfallAgainstTarget`'s. A part of a
       pot that was not projected is no more known than the whole, so
       `from_holdings` and `from_funding` carry the pot's reason;
     - a pension or an entitlement with no exchange rate carries the reason
       `provisionFrom` or `stateIncomeFrom` gave it;
     - the TWO TOTALS are withheld HERE, by the rule the Retirement hero applies on
       screen: nothing recorded is "told nothing", not "worth nothing" (the reason
       net worth withholds an empty total), and a total over items every one of
       which was excluded is the domain's sum of nothing. When only some are
       excluded, the total is KNOWN for the rest and `excluded` names what it misses;
     - a funded pension's market value names its unpriced holdings in the words
       `projectPot` uses for the same condition.
   No fallback sentence is written for a state the domain never produces: a value
   that is null always comes with its reason there, and `withheld()` throws on a
   missing one, which is a 500 that surfaces the bug rather than a vague sentence
   that hides it (`../figure.ts`).

   PROVENANCE. A figure that rests on a funded pension whose balance Khipu summed
   from transactions is DERIVED and names it, as net worth's pensions bucket does:
   the provision total, that pension's own two figures, and the pot and the
   Shortfall figures it grows into. `from_funding` and `from_state` rest on none.

   A STORED ASSUMPTION THAT IS NOT A NUMBER is null on the wire. The domain has
   already refused on it (`bad-assumption`); `money()` would throw on it and turn
   the reader's refusal into a 500.

   PATCH IS A MERGE PATCH, and the Operation does the merge, so the page and the
   API cannot differ in what "change only the value" does to the date.
--------------------------------------------------------------------------- */
import type { StatePeriod } from "@/domain/state-provisions";
import type { ProvisionItem } from "@/lib/goals";
import {
  createPension as createPensionOp, createStateProvision as createStateProvisionOp,
  deletePension as deletePensionOp, deleteStateProvision as deleteStateProvisionOp,
  getRetirement as getRetirementOp, updatePension as updatePensionOp,
  updateStateProvision as updateStateProvisionOp,
  type PensionChange, type RetirementData, type StateProvisionChange,
} from "@/services/goals";
import type { components } from "../generated/openapi";
import { money, moneyFigure, type FigureSource, type Money } from "../figure";
import { need, type Handler } from "../handler-types";
import { deleted, memberLocation, writeCall } from "./writes";

type Schemas = components["schemas"];

const numberOrNull = (n: number): number | null => (Number.isFinite(n) ? n : null);
const moneyOrNull = (n: number, cur: string): Money | null => (Number.isFinite(n) ? money(n, cur) : null);
/* THE WIRE'S ENUMS ARE UPPER SNAKE CASE and the domain's period is lower case. The
   cast is not a check: a period outside the two reaches `validateStateProvision`,
   which refuses it with a sentence, and that is the 422 a caller reads. */
const periodFromWire = (p: string): StatePeriod => p.toLowerCase() as StatePeriod;

function provisionItem(i: ProvisionItem, cur: string, source: FigureSource): Schemas["ProvisionItem"] {
  if (i.basis === "reported") {
    /* A reported pension's value is the stored figure, never null (`provisionFrom`). */
    return {
      basis: "REPORTED", id: i.id, name: i.name, kind: i.provider,
      value: money(i.value!, cur), value_date: i.valueDate,
    };
  }
  /* A null market value is the account's missing rate (`withheld`) or an unpriced holding. */
  const unpriced = `${i.unpriced.join(", ")} ${i.unpriced.length === 1 ? "has" : "have"} no market value yet, `
    + "and a market value beside a full cost would be a gain that is simply wrong";
  return {
    basis: "FUNDED", id: i.id, name: i.name,
    cost_basis: moneyFigure(i.value ?? { withheld: i.withheld! }, cur, source),
    market_value: moneyFigure(i.marketValue ?? { withheld: i.withheld ?? unpriced }, cur, source),
    unpriced: i.unpriced,
  };
}

function projectionToWire(d: RetirementData, cur: string, grown: FigureSource): Schemas["ProjectedPot"] {
  const p = d.projection;
  const a = p.assumptions;
  const assumptions = {
    real_return: numberOrNull(a.realReturn),
    monthly_funding: moneyOrNull(a.monthlyFunding, cur),
    retirement_date: a.retirementDate,
  };
  if (p.kind === "refused") {
    const w = { withheld: p.why };
    return {
      pot: moneyFigure(w, cur), from_holdings: moneyFigure(w, cur), from_funding: moneyFigure(w, cur),
      parts: [], months: null, assumptions, basis: "TODAYS_MONEY",
    };
  }
  return {
    pot: moneyFigure(p.pot, cur, grown),
    from_holdings: moneyFigure(p.fromHoldings, cur, grown),
    from_funding: moneyFigure(p.fromFunding, cur),
    parts: p.parts.map((x) => ({
      id: x.id, name: x.name, basis: x.basis.toUpperCase(),
      today: money(x.today, cur), projected: money(x.projected, cur),
    })),
    months: p.months, assumptions, basis: "TODAYS_MONEY",
  };
}

function shortfallToWire(d: RetirementData, cur: string, grown: FigureSource): Schemas["Shortfall"] {
  const s = d.shortfall;
  const a = s.assumptions;
  const assumptions = {
    /* Zero or less is "none set", and the domain withholds on it: a target is never assumed. */
    target_monthly_income: Number.isFinite(a.targetMonthlyIncome) && a.targetMonthlyIncome > 0
      ? money(a.targetMonthlyIncome, cur) : null,
    withdrawal_rate: numberOrNull(a.withdrawalRate),
  };
  if (s.kind === "withheld") {
    const w = { withheld: s.why };
    return {
      kind: null, per_year: moneyFigure(w, cur), per_month: moneyFigure(w, cur),
      from_pot: moneyFigure(w, cur), from_state: moneyFigure(w, cur),
      state_counted: [], state_converted: [], state_not_started: [], assumptions, basis: "TODAYS_MONEY",
    };
  }
  const named = (x: { id: string; name: string }) => ({ id: x.id, name: x.name });
  return {
    kind: s.kind === "shortfall" ? "SHORTFALL" : "SURPLUS",
    per_year: moneyFigure(s.perYear, cur, grown),
    per_month: moneyFigure(s.perMonth, cur, grown),
    from_pot: moneyFigure(s.fromPot, cur, grown),
    from_state: moneyFigure(s.fromState, cur),
    state_counted: s.stateItems.map(named),
    state_converted: s.converted.map(named),
    state_not_started: s.notStarted.map(named),
    assumptions, basis: "TODAYS_MONEY",
  };
}

/** The domain's reading on the wire. Exported so a test can hand it a provenance the store cannot easily produce. */
export function toWire(d: RetirementData): Schemas["Retirement"] {
  const cur = d.currency;
  const { provision: p, stateIncome: s } = d;
  /* WHAT RESTS ON A DERIVED BALANCE: the provision total over the pensions it
     counts, and the pot over the parts it grew. Each funded pension names itself. */
  const derivedIds = new Set(d.derived.map((x) => x.id));
  const named = (ids: string[]): FigureSource => ({
    derivedFrom: d.derived.filter((x) => ids.includes(x.id)).map((x) => x.name),
  });
  const totalSource = named(p.items.filter((i) => i.value !== null).map((i) => i.id));
  const grown = named(d.projection.kind === "projected" ? d.projection.parts.map((x) => x.id) : []);

  const provisionTotal = p.items.length === 0
    ? { withheld: "no pension is recorded, so there is no pot to total" }
    : p.items.every((i) => i.value === null)
      ? { withheld: `no pension recorded can be stated in ${cur}, because none has an exchange rate` }
      : p.total;
  const statePerYear = s.items.length === 0
    ? { withheld: "no state provision is recorded, so there is no income from it to total" }
    : s.items.every((i) => i.perYearBase === null)
      ? { withheld: `none of it can be stated in ${cur}, because no exchange rate is available` }
      : s.perYear;

  return {
    as_of: d.today,
    base_currency: cur,
    provision: {
      total: moneyFigure(provisionTotal, cur, totalSource),
      items: p.items.map((i) => provisionItem(i, cur, derivedIds.has(i.id) ? named([i.id]) : {})),
      conflicts: p.conflicts,
      excluded: p.excluded,
    },
    state_provision: {
      per_year: moneyFigure(statePerYear, cur),
      items: s.items.map((i) => ({
        id: i.id, name: i.name, amount: money(i.amount, i.currency), period: i.period.toUpperCase(),
        starts_on: i.startsOn, per_year: money(i.perYear, i.currency),
        /* A null base figure is always named in `excluded`, with the reason (`stateIncomeFrom`). */
        per_year_base: moneyFigure(i.perYearBase ?? { withheld: s.excluded.find((e) => e.id === i.id)!.reason }, cur),
      })),
      excluded: s.excluded,
    },
    projection: projectionToWire(d, cur, grown),
    shortfall: shortfallToWire(d, cur, grown),
  };
}

export const getRetirement: Handler<"getRetirement"> = async ({ ctx }) => {
  return { status: 200, body: toWire(await getRetirementOp(need(ctx), undefined)) };
};

/* ---------------------------- reported pensions --------------------------- */

export const createPension: Handler<"createPension"> = async ({ request, ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await createPensionOp(need(ctx), {
    name: body.name, kind: body.kind ?? null, currentValue: body.value, valueDate: body.value_date,
  }, w.options);
  return {
    status: 201,
    body: { ...out, ...w.marker() },
    headers: { location: memberLocation(request, out.id), ...w.headers() },
  };
};

export const updatePension: Handler<"updatePension"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const change: PensionChange = {};
  if (body.name !== undefined) change.name = body.name;
  if (body.kind !== undefined) change.kind = body.kind;
  if (body.value !== undefined) change.currentValue = body.value;
  if (body.value_date !== undefined) change.valueDate = body.value_date;
  const out = await updatePensionOp(need(ctx), { id: path.id, change }, w.options);
  return { status: 200, body: { ...out, ...w.marker() }, headers: w.headers() };
};

export const deletePension: Handler<"deletePension"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await deletePensionOp(need(ctx), { id: path.id }, w.options);
  return deleted(w, path.id, out);
};

/* ----------------------------- state provision ---------------------------- */

export const createStateProvision: Handler<"createStateProvision"> = async ({ request, ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await createStateProvisionOp(need(ctx), {
    name: body.name, amount: body.amount, period: periodFromWire(body.period),
    startsOn: body.starts_on, currency: body.currency,
  }, w.options);
  return {
    status: 201,
    body: { ...out, ...w.marker() },
    headers: { location: memberLocation(request, out.id), ...w.headers() },
  };
};

export const updateStateProvision: Handler<"updateStateProvision"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const change: StateProvisionChange = {};
  if (body.name !== undefined) change.name = body.name;
  if (body.amount !== undefined) change.amount = body.amount;
  if (body.period !== undefined) change.period = periodFromWire(body.period);
  if (body.starts_on !== undefined) change.startsOn = body.starts_on;
  if (body.currency !== undefined) change.currency = body.currency;
  const out = await updateStateProvisionOp(need(ctx), { id: path.id, change }, w.options);
  return { status: 200, body: { ...out, ...w.marker() }, headers: w.headers() };
};

export const deleteStateProvision: Handler<"deleteStateProvision"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await deleteStateProvisionOp(need(ctx), { id: path.id }, w.options);
  return deleted(w, path.id, out);
};
