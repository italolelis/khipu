/* ---------------------------------------------------------------------------
   PROPERTY OVER HTTP (khipu-private#254): properties, their costs and cost proposals, their
   valuations, and the lookup of a property's value, which is a job.

   EVERY HANDLER CALLS THE SAME OPERATION THE PROPERTY SCREENS CALL (the server
   actions in `app/property/actions.ts`, the pages in `app/(dashboard)/property`),
   so an agent and the screen cannot disagree about a figure or about what a write
   does. The work here is the mapping to the wire: snake_case, UPPER_SNAKE enum
   values, and every figure through `../figure.ts`.

   A MEMBER THAT IS NOT THERE IS ABSENT, NEVER `null`. A property with no address
   has no `address`; the figure-guard in the tests walks every body for a `null`
   and fails on one, because a reader that sees `null` where it expected a figure
   invents one.

   WHEN A FIGURE CANNOT BE STATED IT IS WITHHELD, WITH THE CONDITION:
     - `base_*`: no exchange rate is stored for the property's currency. The
       app's own list page names such a property as unconvertible and leaves it out
       of its totals; the API says the same thing in the figure;
     - `debt`, `committed_costs`, `instalments_outstanding`: the domain sums only
       what is in the property's own currency and names the rest as excluded. A
       total that looks complete and is not is the failure the exclusion exists to
       make visible, so on the wire a partial total is withheld and says which rows
       it left out.

   A MANUAL VALUATION THAT A COMPUTED ONE DISAGREES WITH IS A `conflicts` ENTRY
   ON THE PROPERTY, ON THE VALUATION LIST AND IN THE REPLY TO THE WRITE THAT
   CREATED IT. It is never resolved: the property is still carried at the figure
   the owner chose, and the conflict says the computed one does not agree.

   `key` OF A PROPOSAL IS PERCENT-ENCODED IN A PATH; the router decodes it.
--------------------------------------------------------------------------- */
import type { CostView, ValuationView } from "@/lib/property";
import type { CostProposal } from "@/lib/property/detect";
import type { InstalmentProposal } from "@/lib/property/series";
import type { CostInput, PropertyInput } from "@/services/property";
import {
  acceptCostProposal as acceptCostProposalOp, acceptInstalmentSeries as acceptInstalmentSeriesOp,
  addCost as addCostOp, chooseValuation as chooseValuationOp, createProperty as createPropertyOp,
  deleteProperty as deletePropertyOp, dismissProposal as dismissProposalOp,
  getCostProposals as getCostProposalsOp, getProperties as getPropertiesOp,
  getProperty as getPropertyOp, listCosts as listCostsOp, listValuations as listValuationsOp,
  removeCost as removeCostOp, removeValuation as removeValuationOp,
  requestValuationResearch as requestValuationResearchOp, restoreProposal as restoreProposalOp,
  saveValuation as saveValuationOp, updateCost as updateCostOp,
  updateProperty as updatePropertyOp,
  type PropertyWithConflicts, type ValuationConflict,
} from "@/services/property";
import { moneyFigure, money, numberFigure, type Withhold } from "../figure";
import { need, type Handler } from "../handler-types";
import { memberLocation, writeCall, deleted } from "./writes";
import { acceptedJob } from "./jobs";
import type { components } from "../generated/openapi";

type S = components["schemas"];

/* --------------------------------- helpers -------------------------------- */

/** `sale-comparable` -> `SALE_COMPARABLE`: the wire's enum spelling. */
const up = (s: string): string => s.toUpperCase().replace(/-/g, "_");
const down = (s: string): string => s.toLowerCase().replace(/_/g, "-");

/** Drop the members that are null or undefined; an absent member is absent on the wire. */
function compact<T extends Record<string, unknown>>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined)) as T;
}

/** Wire member -> domain member, for the members a body may carry. */
function pick<T>(body: object, table: Record<string, string>): T {
  const out: Record<string, unknown> = {};
  for (const [wire, domain] of Object.entries(table)) {
    if (Object.hasOwn(body, wire)) out[domain] = (body as Record<string, unknown>)[wire];
  }
  return out as T;
}

const PROPERTY_FIELDS = {
  name: "name", country_code: "countryCode", purchase_price: "purchasePrice",
  contract_date: "contractDate", address: "address", region: "region", use: "use",
  area_sqm: "areaSqm", currency: "currency", completion_date: "completionDate",
  handover_date: "handoverDate", sold_date: "soldDate", sold_price: "soldPrice", note: "note",
  /* --- #48 --- */
  land_share_pct: "landSharePct", land_share_source: "landShareSource", ownership_share: "ownershipShare",
  /* --- end #48 --- */
};

const COST_FIELDS = {
  kind: "kind", amount: "amount", currency: "currency", due_on: "dueOn", paid_on: "paidOn",
  transaction_id: "transactionId", split_id: "splitId", note: "note",
};

/* ---------------------------------- figures -------------------------------- */

const noRate = (from: string, to: string): Withhold => ({
  withheld: `no exchange rate is stored for ${from}, so this cannot be stated in ${to}`,
});

export function valuationToWire(v: ValuationView): S["Valuation"] {
  return compact({
    id: v.id,
    value: money(v.value, v.currency),
    low: v.low === null ? null : money(v.low, v.currency),
    high: v.high === null ? null : money(v.high, v.currency),
    as_of: v.asOf,
    method: up(v.method),
    method_label: v.methodLabel,
    admissible: v.admissible,
    chosen: v.usedForNetWorth,
    source: v.source, url: v.url, confidence: v.confidence, basis: v.basis,
  }) as S["Valuation"];
}

export function conflictToWire(c: ValuationConflict): S["ValuationConflict"] {
  const dir = c.differencePct < 0 ? "below" : "above";
  return {
    manual: valuationToWire(c.manual),
    computed: valuationToWire(c.computed),
    difference_pct: numberFigure(c.differencePct, { derivedFrom: ["computed estimate relative to the manual valuation"] }),
    message:
      `The ${c.computed.methodLabel.toLowerCase()} is ${Math.abs(c.differencePct)}% ${dir} the `
      + `${c.manual.methodLabel.toLowerCase()}. Khipu has not chosen between them: the property stays `
      + "at the figure a person stands behind, and a gap this size usually means an input is wrong.",
  };
}

export function costToWire(c: CostView): S["Cost"] {
  return compact({
    id: c.id, kind: c.kind, label: c.label, purpose: up(c.purpose),
    amount: money(c.amount, c.currency),
    due_on: c.dueOn, paid_on: c.paidOn, state: up(c.state),
    transaction_id: c.transactionId, split_id: c.splitId, note: c.note,
  }) as S["Cost"];
}

export function propertyToWire(p: PropertyWithConflicts, baseCurrency: string): S["Property"] {
  const cur = p.currency;
  /* A TOTAL THAT LEFT ROWS OUT IS WITHHELD, naming them. */
  const partial = (rows: Array<{ currency: string }>, what: string, value: number): number | Withhold =>
    rows.length
      ? { withheld: `${rows.length} ${what} in another currency (${[...new Set(rows.map((r) => r.currency))].join(", ")}) `
          + "are left out of a total that would otherwise look complete" }
      : value;
  const converted = (v: number | null): number | Withhold => (v === null ? noRate(cur, baseCurrency) : v);
  const derivedBase = { derivedFrom: ["converted at today's exchange rate"] };

  return compact({
    id: p.id, name: p.name, address: p.address, country_code: p.countryCode ?? "",
    region: p.region, use: p.use, status: up(p.status), currency: cur,
    area_sqm: p.areaSqm, contract_date: p.contractDate, completion_date: p.completionDate,
    handover_date: p.handoverDate, sold_date: p.soldDate,
    sold_price: p.soldPrice === null ? null : money(p.soldPrice, cur),
    note: p.note,
    /* --- #48 --- */
    land_share_pct: p.landSharePct, land_share_source: p.landShareSource,
    ownership_share: p.ownershipShare,
    /* --- end #48 --- */
    purchase_price: money(p.purchasePrice, cur),
    at_cost: moneyFigure(p.atCost, cur),
    acquisition_costs: moneyFigure(p.acquisitionCosts, cur),
    financing_costs: moneyFigure(p.financingCosts, cur),
    running_costs: moneyFigure(p.runningCosts, cur),
    committed_costs: moneyFigure(partial(p.committedExcluded, "unpaid costs", p.committedCosts), cur),
    value: moneyFigure(p.value, cur),
    value_basis: up(p.valueBasis),
    chosen_valuation_id: p.chosenValuation?.id,
    debt: moneyFigure(partial(p.debtExcluded, "loans", p.debt), cur),
    equity_at_cost: moneyFigure(
      p.debtExcluded.length ? { withheld: "debt is incomplete (a loan is in another currency), so equity cannot be stated" }
        : p.equityAtCost,
      cur, { derivedFrom: ["at cost less debt"] },
    ),
    instalments_outstanding: moneyFigure(
      partial(p.instalmentsExcluded, "instalments", p.instalmentsOutstanding), cur,
    ),
    base_currency: baseCurrency,
    base_value: moneyFigure(converted(p.baseValue), baseCurrency, derivedBase),
    base_at_cost: moneyFigure(converted(p.baseAtCost), baseCurrency, derivedBase),
    base_debt: moneyFigure(
      p.baseDebt === null ? { withheld: "a loan's currency has no stored exchange rate, so the debt cannot be stated in " + baseCurrency } : p.baseDebt,
      baseCurrency, derivedBase,
    ),
    overdue_costs: p.overdueCosts.map((c) => ({
      cost_id: c.id, kind: c.kind, due_on: c.dueOn, amount: money(c.amount, c.currency),
      days_overdue: c.daysOverdue,
    })),
    conflicts: p.conflicts.map(conflictToWire),
  }) as S["Property"];
}

const proposalToWire = (p: CostProposal): S["CostProposal"] => {
  const match = (m: CostProposal["best"]): S["CostMatch"] => ({
    kind: m.kind, label: m.label, local_name: m.localName, matched: m.matched,
    matched_in: up(m.matchedIn) as S["CostMatch"]["matched_in"],
  });
  return compact({
    key: p.key, transaction_id: p.transactionId, split_id: p.splitId, date: p.date,
    amount: money(p.amount, p.currency), description: p.description,
    best: match(p.best), alternatives: p.alternatives.map(match),
  }) as S["CostProposal"];
};

const seriesToWire = (p: InstalmentProposal): S["SeriesProposal"] => ({
  key: p.key, name: p.name, currency: p.currency, cycle: p.cycle,
  charges: p.charges.map((c) => ({ transaction_id: c.id, date: c.date, amount: c.amount })),
  first: p.first, last: p.last, latest_amount: p.latestAmount,
  implied_rate_pct: p.impliedRatePct, indexed: p.indexed, next_due: p.nextDue,
});

/** Where a cost sits, derived from the proposal path: `/properties/1/costs/5`. */
const costLocation = (request: Request, id: number): string =>
  `${new URL(request.url).pathname.replace(/\/(cost-proposals|costs)\/.*$/, "")}/costs/${id}`;

/* ---------------------------------- reads ---------------------------------- */

export const getProperties: Handler<"getProperties"> = async ({ ctx }) => {
  const data = await getPropertiesOp(need(ctx), undefined);
  return {
    status: 200,
    body: {
      items: data.properties.map((p) => propertyToWire(p, data.baseCurrency)),
      base_currency: data.baseCurrency,
      unconvertible: data.unconvertible.map((u) => ({ id: u.id, name: u.name, currency: u.currency })),
    },
  };
};

/** The reporting currency, read the way the list reads it, for one property. */
async function baseCurrencyOf(ctx: ReturnType<typeof need>): Promise<string> {
  return (await getPropertiesOp(ctx, undefined)).baseCurrency;
}

export const getProperty: Handler<"getProperty"> = async ({ ctx, path }) => {
  const c = need(ctx);
  const p = await getPropertyOp(c, { id: path.id });
  return { status: 200, body: propertyToWire(p, await baseCurrencyOf(c)) };
};

export const listCosts: Handler<"listCosts"> = async ({ ctx, path }) => {
  const out = await listCostsOp(need(ctx), { propertyId: path.id });
  return { status: 200, body: { items: out.costs.map(costToWire), currency: out.currency } };
};

export const getCostProposals: Handler<"getCostProposals"> = async ({ ctx, path }) => {
  const out = await getCostProposalsOp(need(ctx), { propertyId: path.id });
  return {
    status: 200,
    body: {
      proposals: out.proposals.map(proposalToWire),
      dismissed: out.dismissed.map((d) => compact({
        key: d.key, kind: up(d.kind), date: d.date, amount: d.amount, description: d.description,
      }) as S["DismissedProposal"]),
      series: out.series.map(seriesToWire),
    },
  };
};

export const listValuations: Handler<"listValuations"> = async ({ ctx, path }) => {
  const out = await listValuationsOp(need(ctx), { propertyId: path.id });
  return {
    status: 200,
    body: { items: out.valuations.map(valuationToWire), conflicts: out.conflicts.map(conflictToWire) },
  };
};

/* --------------------------------- properties ------------------------------ */

export const createProperty: Handler<"createProperty"> = async ({ request, ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const c = need(ctx);
  const out = await createPropertyOp(c, { input: pick<PropertyInput>(body, PROPERTY_FIELDS) }, w.options);
  return {
    status: 201,
    body: { ...propertyToWire(out.property, await baseCurrencyOf(c)), ...w.marker() },
    headers: { location: memberLocation(request, String(out.id)), ...w.headers() },
  };
};

export const updateProperty: Handler<"updateProperty"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const c = need(ctx);
  const out = await updatePropertyOp(
    c, { id: path.id, patch: pick<Partial<PropertyInput>>(body, PROPERTY_FIELDS) }, w.options,
  );
  return {
    status: 200,
    body: { ...propertyToWire(out.property, await baseCurrencyOf(c)), ...w.marker() },
    headers: w.headers(),
  };
};

export const deleteProperty: Handler<"deleteProperty"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await deletePropertyOp(need(ctx), { id: path.id }, w.options);
  return deleted(w, path.id, out);
};

/* ----------------------------------- costs --------------------------------- */

export const addCost: Handler<"addCost"> = async ({ request, ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await addCostOp(
    need(ctx), { input: { ...pick<CostInput>(body, COST_FIELDS), propertyId: path.id } }, w.options,
  );
  return {
    status: 201,
    body: { ...costToWire(out.cost), ...w.marker() },
    headers: { location: memberLocation(request, String(out.id)), ...w.headers() },
  };
};

export const updateCost: Handler<"updateCost"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await updateCostOp(
    need(ctx), { id: path.cost_id, patch: pick<Partial<CostInput>>(body, COST_FIELDS), propertyId: path.id },
    w.options,
  );
  return { status: 200, body: { ...costToWire(out.cost), ...w.marker() }, headers: w.headers() };
};

export const removeCost: Handler<"removeCost"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await removeCostOp(need(ctx), { id: path.cost_id, propertyId: path.id }, w.options);
  return deleted(w, path.cost_id, out);
};

/* ---------------------------- proposals and series ------------------------- */

export const acceptCostProposal: Handler<"acceptCostProposal"> = async ({ request, ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await acceptCostProposalOp(
    need(ctx), { propertyId: path.id, key: path.key, kind: body.kind }, w.options,
  );
  return {
    status: 201,
    body: { ...costToWire(out.cost), ...w.marker() },
    headers: { location: costLocation(request, out.id), ...w.headers() },
  };
};

export const acceptInstalmentSeries: Handler<"acceptInstalmentSeries"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await acceptInstalmentSeriesOp(
    need(ctx), { propertyId: path.id, key: path.key, kind: down(body.kind) as never }, w.options,
  );
  return {
    status: 200,
    body: { instalment_ids: out.ids, message: out.message, ...w.marker() },
    headers: w.headers(),
  };
};

export const dismissProposal: Handler<"dismissProposal"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  await dismissProposalOp(need(ctx), { propertyId: path.id, key: path.key }, w.options);
  return { status: 204, headers: w.headers() };
};

export const restoreProposal: Handler<"restoreProposal"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await restoreProposalOp(need(ctx), { propertyId: path.id, key: path.key }, w.options);
  return deleted(w, path.key, out);
};

/* -------------------------------- valuations ------------------------------- */

export const saveValuation: Handler<"saveValuation"> = async ({ request, ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await saveValuationOp(need(ctx), {
    input: {
      propertyId: path.id, value: body.value, low: body.low, high: body.high,
      currency: body.currency, asOf: body.as_of, method: down(body.method),
      source: body.source, url: body.url, confidence: body.confidence, basis: body.basis,
    },
  }, w.options);
  return {
    status: 201,
    body: {
      valuation: valuationToWire(out.valuation), conflicts: out.conflicts.map(conflictToWire),
      ...w.marker(),
    },
    headers: { location: memberLocation(request, String(out.id)), ...w.headers() },
  };
};

export const removeValuation: Handler<"removeValuation"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await removeValuationOp(need(ctx), { id: path.valuation_id, propertyId: path.id }, w.options);
  return deleted(w, path.valuation_id, out);
};

export const chooseValuation: Handler<"chooseValuation"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const c = need(ctx);
  const out = await chooseValuationOp(
    c, { propertyId: path.id, valuationId: body.valuation_id }, w.options,
  );
  return {
    status: 200,
    body: { ...propertyToWire(out.property, await baseCurrencyOf(c)), ...w.marker() },
    headers: w.headers(),
  };
};

/* ---------------------------- researching a value -------------------------- */

export const requestValuationResearch: Handler<"requestValuationResearch"> = async ({ request, ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  return acceptedJob(request, w, await requestValuationResearchOp(
    need(ctx), { propertyId: path.id, sendAddress: body.send_address === true }, w.options,
  ));
};
