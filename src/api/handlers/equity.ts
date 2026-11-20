/* ---------------------------------------------------------------------------
   EMPLOYER EQUITY OVER HTTP (khipu-private#256). The Operations are `services/equity.ts`'s,
   the ones the Equity screens and their actions call, so a screen and an agent
   that record a grant reach one validation, one audit row and one dry run.

   THE SHAPE, AND WHY. Two collections, because there are two things somebody
   records: `/employers` (a company, its dated price, its news consent) and
   `/equity-grants` (an award under one, with tranches and liquidations as
   sub-resources because neither exists without its grant). The price and the news
   switch are sub-resources of the employer rather than members of a PATCH, since
   each is its own act with its own consent: a price is a dated claim that can be
   put on file and taken off (`PUT`/`DELETE`), and the news switch is the consent
   for a second hop. `/equity-grants` and not `/grants`, which would claim a word
   that other parts of Khipu are going to want.

   WHAT IS A FIGURE. A scenario, a vested count, a share price, the realised, owed
   and withheld totals: each is a `MoneyFigure`/`NumberFigure`, WITHHELD with its
   reason rather than zero, because "nothing priced" and "worth nothing" are
   different facts and only one of them is true of a private company with no price
   on file. What was typed (units, strike, dates) is a plain field; an absent one
   is OMITTED, not null.

   THE SLOW ONE, the news check, answers `202` with `Location` at its job and turns
   a `JobBusy` into `already-running`, exactly as `./jobs.ts` says. The refusals
   that cost no job (no key, the company is not watched) are `422` out of the
   Operation.
--------------------------------------------------------------------------- */
import {
  addLiquidation as addLiquidationOp, addTranche as addTrancheOp, createEmployer as createEmployerOp,
  createGrant as createGrantOp, deleteEmployer as deleteEmployerOp, deleteGrant as deleteGrantOp,
  getEmployer as getEmployerOp, getEmployers as getEmployersOp, getEquityGrant as getEquityGrantOp,
  getEquityGrants as getEquityGrantsOp, getEquitySummary as getEquitySummaryOp,
  getTranches as getTranchesOp, removeLiquidation as removeLiquidationOp,
  removeTranche as removeTrancheOp, requestNewsCheck as requestNewsCheckOp,
  setEmployerPrice as setEmployerPriceOp,
  setNewsWatch as setNewsWatchOp, updateEmployer as updateEmployerOp, updateGrant as updateGrantOp,
  type EmployerInput, type EquitySummary, type GrantInput, type GrantView,
} from "@/services/equity";
import type { EmployerRow } from "@/lib/equity-records";
import type { AssumptionInput, GrantState, InstrumentKind, PriceSource, VestingTerms } from "@/lib/equity";
import { money, moneyFigure, numberFigure, withheld } from "../figure";
import { need, type Handler } from "../handler-types";
import { acceptedJob } from "./jobs";
import { memberLocation, writeCall, deleted } from "./writes";
import type { components } from "../generated/openapi";

type S = components["schemas"];

/** What is not known is absent, not `null`; see `./portfolio.ts` § opt. */
function opt<T extends Record<string, unknown>>(o: T): Partial<{ [K in keyof T]: NonNullable<T[K]> }> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as never;
}

/* ------------------------- enums: stored lower, wire UPPER ------------------- */

const upper = (v: string) => v.toUpperCase().replace(/-/g, "_");
const lower = (v: string) => v.toLowerCase().replace(/_/g, "-");

/* ---------------------------------- employer -------------------------------- */

const NO_PRICE = "no dated share price is on file for this company";
const NO_SHARES = "the price on file states a valuation but no share count to divide it by";

export function employerToWire(e: EmployerRow): S["Employer"] {
  const p = e.price;
  const typed = p.on && p.source && p.currency
    ? opt({
      share_price: p.sharePrice, valuation: p.valuation, fully_diluted_shares: p.fullyDilutedShares,
    })
    : null;
  const stated = p.sharePrice === null && p.valuation !== null && p.fullyDilutedShares === null;
  return {
    id: e.id, name: e.name,
    ...opt({ location: e.where, note: e.note, left_on: e.leftOn, website: e.website }),
    grant_count: e.grants,
    ...(typed ? { price: { ...typed, currency: p.currency!, on: p.on!, source: upper(p.source!) } } : {}),
    share_price: e.assumption
      ? moneyFigure(e.assumption.sharePrice, e.assumption.currency, {
        derivedFrom: p.sharePrice === null ? ["valuation", "fully_diluted_shares"] : [],
      })
      : withheld(stated ? NO_SHARES : NO_PRICE),
    news: {
      watching: e.news.watching,
      ...opt({ checked_at: e.news.checkedAt }),
      events: e.news.events.map((v) => ({
        id: v.id, event: v.event, announced_on: v.on, url: v.url, source: v.source,
        ...(v.valuation !== null && v.valuationCurrency ? { valuation: money(v.valuation, v.valuationCurrency) } : {}),
        found_at: v.foundAt,
      })),
    },
  };
}

function priceFromWire(b: S["EmployerPrice"]): AssumptionInput {
  return {
    sharePrice: b.share_price, valuation: b.valuation, fullyDilutedShares: b.fully_diluted_shares,
    currency: b.currency, on: b.on, source: lower(b.source) as PriceSource,
  };
}

export const getEmployers: Handler<"getEmployers"> = async ({ ctx }) =>
  ({ status: 200, body: { items: (await getEmployersOp(need(ctx), undefined)).map(employerToWire) } });

export const getEmployer: Handler<"getEmployer"> = async ({ ctx, path }) =>
  ({ status: 200, body: employerToWire(await getEmployerOp(need(ctx), { id: path.id })) });

export const createEmployer: Handler<"createEmployer"> = async ({ request, ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const input: EmployerInput = {
    name: body.name, where: body.location, note: body.note, leftOn: body.left_on,
    website: body.website, ...(body.price ? { price: priceFromWire(body.price) } : {}),
  };
  const out = await createEmployerOp(need(ctx), input, w.options);
  return {
    status: 201,
    body: { ...employerToWire(out.employer), ...w.marker() },
    headers: { location: memberLocation(request, String(out.id)), ...w.headers() },
  };
};

export const updateEmployer: Handler<"updateEmployer"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  /* ONLY THE MEMBERS PRESENT: a merge patch's absent member is "leave it", and
     `null` is "clear it", which the records read as `undefined` and `null`. */
  const patch: Partial<EmployerInput> = {};
  if (body.name !== undefined) patch.name = body.name;
  if (body.location !== undefined) patch.where = body.location;
  if (body.note !== undefined) patch.note = body.note;
  if (body.left_on !== undefined) patch.leftOn = body.left_on;
  if (body.website !== undefined) patch.website = body.website;
  const out = await updateEmployerOp(need(ctx), { id: path.id, patch }, w.options);
  return { status: 200, body: { ...employerToWire(out.employer), ...w.marker() }, headers: w.headers() };
};

export const deleteEmployer: Handler<"deleteEmployer"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await deleteEmployerOp(need(ctx), { id: path.id }, w.options);
  return deleted(w, path.id, out, { grants: out.grants });
};

export const setEmployerPrice: Handler<"setEmployerPrice"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await setEmployerPriceOp(need(ctx), { employerId: path.id, price: priceFromWire(body) }, w.options);
  return { status: 200, body: { ...employerToWire(out.employer), ...w.marker() }, headers: w.headers() };
};

export const clearEmployerPrice: Handler<"clearEmployerPrice"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await setEmployerPriceOp(need(ctx), { employerId: path.id, price: null }, w.options);
  return deleted(w, path.id, out);
};

export const setNewsWatch: Handler<"setNewsWatch"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await setNewsWatchOp(need(ctx), { id: path.id, on: body.watching }, w.options);
  return { status: 200, body: { ...employerToWire(out.employer), ...w.marker() }, headers: w.headers() };
};

/* ------------------------------------ grant --------------------------------- */

const NO_SCHEDULE = "needs a vesting schedule — this counts vested units only";

export function grantToWire(v: GrantView, baseCurrency: string): S["EquityGrant"] {
  const { row, vesting } = v;
  const g = row.grant;
  const sc = row.scenario;
  const sources = { derivedFrom: ["vesting_schedule"] };
  const scenarioReason = sc.withheld ?? "this scenario could not be worked out";
  return {
    id: g.id, employer_id: g.employerId, employer: g.employer,
    kind: upper(g.kind) as S["InstrumentKind"],
    units: g.units, granted_on: g.grantedOn, currency: g.currency,
    ...opt({ strike: g.strike, hurdle: g.hurdle, state_reason: g.stateReason, note: g.note }),
    state: upper(g.state) as S["GrantState"],
    ...(g.vesting
      ? {
        vesting: {
          start: g.vesting.start, cliff_months: g.vesting.cliffMonths,
          total_months: g.vesting.totalMonths, interval_months: g.vesting.intervalMonths,
        },
      }
      : {}),
    schedule_source: upper(vesting.source) as S["ScheduleSource"],
    tranches: vesting.tranches.map((t) => ({ vests_on: t.vestsOn, units: t.units })),
    vested_units: vesting.vested === null ? withheld(NO_SCHEDULE) : numberFigure(vesting.vested, sources),
    held_units: vesting.held === null ? withheld(NO_SCHEDULE) : numberFigure(vesting.held, sources),
    scenario: sc.value === null
      ? withheld(scenarioReason)
      : moneyFigure(sc.value, sc.currency, { derivedFrom: ["share_price", "vesting_schedule"] }),
    scenario_in_base: sc.value === null
      ? withheld(scenarioReason)
      : row.baseValue === null
        ? withheld(`no exchange rate for ${sc.currency} on the price's date`)
        : moneyFigure(row.baseValue, baseCurrency, { derivedFrom: ["share_price", "vesting_schedule", "fx_rate"] }),
    liquidations: g.liquidations.map(liquidationToWire),
  };
}

type StoredLiquidation = GrantView["row"]["grant"]["liquidations"][number];

function liquidationToWire(l: StoredLiquidation): S["Liquidation"] {
  return {
    id: l.id, units: l.units, currency: l.currency,
    ...(l.amount !== null ? { net: money(l.amount, l.currency) } : {}),
    ...(l.gross !== null ? { gross: money(l.gross, l.currency) } : {}),
    ...opt({
      received_on: l.receivedOn, due_on: l.dueOn, transaction_id: l.transactionId, note: l.note,
    }),
  };
}

const vestingFromWire = (v: S["VestingTerms"]): VestingTerms => ({
  start: v.start, cliffMonths: v.cliff_months, totalMonths: v.total_months, intervalMonths: v.interval_months,
});

export const getEquityGrants: Handler<"getEquityGrants"> = async ({ ctx, query }) => {
  const out = await getEquityGrantsOp(need(ctx), { employerId: query.employer_id });
  return {
    status: 200,
    body: { items: out.grants.map((g) => grantToWire(g, out.baseCurrency)), base_currency: out.baseCurrency, as_of: out.asOf },
  };
};

export const getEquityGrant: Handler<"getEquityGrant"> = async ({ ctx, path }) => {
  const out = await getEquityGrantOp(need(ctx), { id: path.id });
  return { status: 200, body: grantToWire(out, out.baseCurrency) };
};

export const createGrant: Handler<"createGrant"> = async ({ request, ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const input: GrantInput = {
    employerId: body.employer_id, kind: lower(body.kind) as InstrumentKind, units: body.units,
    grantedOn: body.granted_on, currency: body.currency, strike: body.strike, hurdle: body.hurdle,
    ...(body.state ? { state: lower(body.state) as GrantState } : {}),
    stateReason: body.state_reason, note: body.note,
    ...(body.vesting ? { vesting: vestingFromWire(body.vesting) } : {}),
  };
  const out = await createGrantOp(need(ctx), input, w.options);
  return {
    status: 201,
    body: { ...grantToWire(out, out.baseCurrency), ...w.marker() },
    headers: { location: memberLocation(request, String(out.id)), ...w.headers() },
  };
};

export const updateGrant: Handler<"updateGrant"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const patch: Partial<GrantInput> = {};
  if (body.employer_id !== undefined) patch.employerId = body.employer_id;
  if (body.kind !== undefined) patch.kind = lower(body.kind) as InstrumentKind;
  if (body.units !== undefined) patch.units = body.units;
  if (body.granted_on !== undefined) patch.grantedOn = body.granted_on;
  if (body.currency !== undefined) patch.currency = body.currency;
  if (body.strike !== undefined) patch.strike = body.strike;
  if (body.hurdle !== undefined) patch.hurdle = body.hurdle;
  if (body.state !== undefined) patch.state = lower(body.state) as GrantState;
  if (body.state_reason !== undefined) patch.stateReason = body.state_reason;
  if (body.note !== undefined) patch.note = body.note;
  if (body.vesting !== undefined) patch.vesting = body.vesting === null ? null : vestingFromWire(body.vesting);
  const out = await updateGrantOp(need(ctx), { id: path.id, patch }, w.options);
  return { status: 200, body: { ...grantToWire(out, out.baseCurrency), ...w.marker() }, headers: w.headers() };
};

export const deleteGrant: Handler<"deleteGrant"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await deleteGrantOp(need(ctx), { id: path.id }, w.options);
  return deleted(w, path.id, out);
};

/* ---------------------------------- tranches -------------------------------- */

export const getTranches: Handler<"getTranches"> = async ({ ctx, path }) => {
  const rows = await getTranchesOp(need(ctx), { grantId: path.id });
  return { status: 200, body: { items: rows.map((t) => ({ vests_on: t.vestsOn, units: t.units })) } };
};

export const addTranche: Handler<"addTranche"> = async ({ request, ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await addTrancheOp(need(ctx), { grantId: path.id, vestsOn: body.vests_on, units: body.units }, w.options);
  return {
    status: 201,
    body: { vests_on: out.vestsOn, units: out.units, message: out.message, ...w.marker() },
    headers: { location: memberLocation(request, out.vestsOn), ...w.headers() },
  };
};

export const removeTranche: Handler<"removeTranche"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await removeTrancheOp(need(ctx), { grantId: path.id, vestsOn: path.vests_on }, w.options);
  return deleted(w, path.vests_on, out);
};

/* -------------------------------- liquidations ------------------------------ */

export const addLiquidation: Handler<"addLiquidation"> = async ({ request, ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await addLiquidationOp(need(ctx), {
    grantId: path.id, units: body.units, amount: body.amount, gross: body.gross, currency: body.currency,
    receivedOn: body.received_on, dueOn: body.due_on, transactionId: body.transaction_id, note: body.note,
  }, w.options);
  return {
    status: 201,
    body: { ...liquidationToWire(out.liquidation), message: out.message, ...w.marker() },
    headers: { location: memberLocation(request, String(out.id)), ...w.headers() },
  };
};

export const removeLiquidation: Handler<"removeLiquidation"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await removeLiquidationOp(need(ctx), { id: path.liquidation_id, grantId: path.id }, w.options);
  return deleted(w, path.liquidation_id, out);
};

/* ---------------------------------- summary --------------------------------- */

const NO_GRANTS = "no grants are recorded";
const MIXED = "grants are withheld for different reasons — read each grant's scenario";

export function summaryToWire(s: EquitySummary): S["EquitySummary"] {
  const base = s.baseCurrency;
  const why = s.withheldReason ?? (s.withheld > 0 || s.unconvertible.length > 0 ? MIXED : NO_GRANTS);
  const priced = { derivedFrom: ["share_price", "vesting_schedule", "fx_rate"] };
  return {
    as_of: s.asOf, base_currency: base,
    ...(s.employerId !== null ? { employer_id: s.employerId } : {}),
    scenario_total: s.total === null ? withheld(why) : moneyFigure(s.total, base, priced),
    scenario_if_you_stay: s.totalIfYouStay === null ? withheld(why) : moneyFigure(s.totalIfYouStay, base, priced),
    realised: s.realised.total === null
      ? withheld(s.realised.count === 0
        ? "no payout has been recorded as received"
        : "no received payout states a net amount in a currency with a rate on its date")
      : moneyFigure(s.realised.total, base, { derivedFrom: ["fx_rate"] }),
    realised_payouts: s.realised.count, traced_payouts: s.realised.traced,
    owed: s.owed.total === null
      ? withheld(s.owed.count === 0
        ? "nothing is recorded as owed"
        : "what is owed has no stated amount or no rate on its due date")
      : moneyFigure(s.owed.total, base, { derivedFrom: ["fx_rate"] }),
    ...(s.owed.nextOn ? { owed_next_due: s.owed.nextOn } : {}),
    withheld_at_payout: s.withheldTax === null
      ? withheld("no payout states both a gross and a net amount")
      : moneyFigure(s.withheldTax, base, { derivedFrom: ["fx_rate"] }),
    priced_grants: s.priced, withheld_grants: s.withheld,
  };
}

export const getEquitySummary: Handler<"getEquitySummary"> = async ({ ctx, query }) =>
  ({ status: 200, body: summaryToWire(await getEquitySummaryOp(need(ctx), { employerId: query.employer_id })) });

/* ----------------------------------- the jobs ------------------------------- */

export const requestNewsCheck: Handler<"requestNewsCheck"> = async ({ request, ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  return acceptedJob(request, w, await requestNewsCheckOp(need(ctx), { id: path.id }, w.options));
};
