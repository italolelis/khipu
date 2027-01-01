/* ---------------------------------------------------------------------------
   SUBSCRIPTIONS OVER HTTP (khipu-private#253). Every handler calls the SAME Operation the
   Subscriptions screen calls, so the page and an agent cannot disagree about a
   price, a deadline or what a proposal is. This file's own work is the wire:
   snake_case, UPPER_SNAKE enum values (Zalando 240; the domain keeps its
   lowercase on the inside), figures instead of bare numbers, and links.

   AMOUNTS ARE FIGURES. A subscription's price is read from its attached charges
   where there are enough of them and from what was typed otherwise, and the wire
   says which (`DERIVED` names the charges). A row with neither has no price, and
   saying `0` would put a free subscription in a list of costs, so it is withheld
   with the reason. The yearly and monthly cost are derived from price and cycle
   and are withheld with it.

   NAMES, because the task is to justify them. A subscription is a resource and
   its charges and terms are sub-resources. What the screen calls "confirm",
   "dismiss", "rematch" and "apply" are EVENTS and not things, so they are nouns
   in the way `rule-applications` is: `subscription-proposal-confirmations`,
   `subscription-proposal-dismissals`, `subscription-charge-matches` and
   `subscriptions/{id}/term-applications`. An event is not stored, so it answers
   `200` with what it did and has no `Location`. Attaching a charge IS a stored
   link, so it is `PUT /subscriptions/{id}/charges/{transaction_id}` and detaching
   it `DELETE`.
--------------------------------------------------------------------------- */
import { money, moneyFigure, type MoneyFigure } from "../figure";
import {
  applyTerms as applyTermsOp, confirmSubscriptionProposals as confirmProposalsOp, confirmTerms as confirmTermsOp,
  createSubscription as createOp, deleteSubscription as deleteOp, dismissSubscriptionProposals as dismissProposalsOp,
  draftCancellation as draftOp, getCommitmentForecast as getForecastOp, getSubscription as getOp, getSubscriptionCharges as getChargesOp,
  getSubscriptionProposals as getProposalsOp, getSubscriptions as getListOp, getSubscriptionTerms as getTermsOp,
  getUnattachedSubscriptionCharges as getCandidatesOp, InvalidCursor, linkSubscriptionCharge as linkOp,
  rematchSubscriptions as rematchOp, unlinkSubscriptionCharge as unlinkOp,
  updateSubscription as updateOp, type Proposal, type Subscription, type SubscriptionInput,
  type SubscriptionTerms,
} from "@/services/subscriptions";
import { ApiProblem } from "../problem";
import { need, type Handler } from "../handler-types";
import { memberLocation, writeCall, deleted } from "./writes";
import type { components } from "../generated/openapi";

type S = components["schemas"];

/* --------------------------------- the wire -------------------------------- */

/** `half-yearly` is `HALF_YEARLY` on the wire; the domain keeps its own spelling inside. */
const up = (v: string): string => v.toUpperCase().replaceAll("-", "_");
const down = (v: string): string => v.toLowerCase().replaceAll("_", "-");

const NO_PRICE = "no price is recorded and no charges are attached to read one from";

const optionalMoney = (v: number | null, currency: string, why: string): MoneyFigure =>
  moneyFigure(v === null ? { withheld: why } : v, currency);

export function toWire(s: Subscription): S["Subscription"] {
  const price = s.effectiveAmount;
  /* The price is DERIVED when the charges produced a figure other than the typed
     one; where they agree, or none exist, it is what the owner said. */
  const fromCharges = s.observed !== null && price !== null && price !== s.amount;
  const cost = (v: number): MoneyFigure =>
    price === null ? moneyFigure({ withheld: NO_PRICE }, s.currency)
      : moneyFigure(v, s.currency, { derivedFrom: ["amount", "cycle"] });
  return {
    id: s.id,
    name: s.name,
    kind: up(s.kind),
    status: up(s.status),
    currency: s.currency,
    cycle: up(s.cycle),
    amount: price === null ? moneyFigure({ withheld: NO_PRICE }, s.currency)
      : moneyFigure(price, s.currency, fromCharges ? { derivedFrom: ["attached charges"] } : {}),
    per_month: cost(s.perMonth),
    per_year: cost(s.perYear),
    trial_amount: optionalMoney(s.trialAmount, s.currency, "no trial price was recorded"),
    annual_price: optionalMoney(s.annualPrice, s.currency, "no yearly price was recorded"),
    category_id: s.categoryId,
    account_id: s.accountId,
    anchor_on: s.anchorOn,
    started_on: s.startedOn,
    ended_on: s.endedOn,
    trial_ends_on: s.trialEndsOn,
    notice_days: s.noticeDays,
    min_term_months: s.minTermMonths,
    cancel_at_term_only: s.cancelAtTermOnly,
    rollover: up(s.rollover),
    cancel_url: s.cancelUrl,
    reference: s.reference,
    provider_contact: s.providerContact,
    domain: s.domain,
    note: s.note,
    terms_source: up(s.termsSource),
    terms_note: s.termsNote,
    committed_until: s.committedUntil,
    observed: s.observed && {
      charges: s.observed.charges,
      first: s.observed.first,
      last: s.observed.last,
      lifetime_paid: moneyFigure(s.observed.lifetimePaid, s.currency, { derivedFrom: ["attached charges"] }),
      price_rose: s.observed.priceRose && {
        from: s.observed.priceRose.from, to: s.observed.priceRose.to,
        pct: s.observed.priceRose.pct, on: s.observed.priceRose.on,
      },
      overdue_days: s.observed.overdueDays,
    },
    decision: s.decision && {
      next_renewal: s.decision.nextRenewal,
      next_stoppable: s.decision.nextStoppable,
      renews_on: s.decision.renewsOn,
      decide_by: s.decision.decideBy,
      days_left: s.decision.daysLeft,
      cost_of_missing: moneyFigure(s.decision.costOfMissing, s.currency, { derivedFrom: ["amount", "terms"] }),
      lock_in_months: s.decision.lockInMonths,
      basis: up(s.decision.basis),
    },
  };
}

const termsToWire = (t: SubscriptionTerms): S["SubscriptionTerms"] => ({
  notice_days: t.noticeDays, min_term_months: t.minTermMonths, cancel_at_term_only: t.cancelAtTermOnly,
  rollover: up(t.rollover), cancel_url: t.cancelUrl, source: up(t.source), note: t.note,
});

function proposalToWire(p: Proposal): S["SubscriptionProposal"] {
  return {
    key: p.key,
    name: p.name,
    domain: p.domain,
    currency: p.currency,
    amount: moneyFigure(p.amount, p.currency, { derivedFrom: ["charges"] }),
    cycle: up(p.rhythm.cycle),
    first: p.first,
    last: p.last,
    next_charge: p.nextCharge,
    overdue_days: p.overdueDays,
    status: up(p.status),
    charge_count: p.transactionIds.length,
    lifetime_paid: moneyFigure(p.lifetimePaid, p.currency, { derivedFrom: ["charges"] }),
    price_history: p.priceHistory.map((h) => ({
      amount: money(h.amount, p.currency), from: h.from, to: h.to, charges: h.charges,
    })),
    category_id: p.categoryId,
    account_id: p.accountId,
    confidence: up(p.confidence),
    existing_subscription_id: p.existing,
  };
}

/** Wire member -> domain field. Only these are settable; terms go through `term-applications`. */
const FIELDS = {
  name: "name", kind: "kind", status: "status", category_id: "categoryId", account_id: "accountId",
  amount: "amount", currency: "currency", cycle: "cycle", anchor_on: "anchorOn", started_on: "startedOn",
  ended_on: "endedOn", notice_days: "noticeDays", min_term_months: "minTermMonths",
  cancel_at_term_only: "cancelAtTermOnly", rollover: "rollover", trial_ends_on: "trialEndsOn",
  trial_amount: "trialAmount", annual_price: "annualPrice", cancel_url: "cancelUrl", reference: "reference",
  provider_contact: "providerContact", domain: "domain", note: "note",
} as const;
const ENUMS = new Set(["kind", "status", "cycle", "rollover"]);

/**
 * A request body as a domain patch. A member left out stays out (merge-patch:
 * absent is "leave it"), `null` is kept, because `null` is "clear it".
 */
function fromWire(body: Partial<Record<keyof typeof FIELDS, unknown>>): Partial<SubscriptionInput> {
  const out: Record<string, unknown> = {};
  for (const [wire, domain] of Object.entries(FIELDS)) {
    const v = body[wire as keyof typeof FIELDS];
    if (v === undefined) continue;
    out[domain] = ENUMS.has(wire) && typeof v === "string" ? down(v) : v;
  }
  return out as Partial<SubscriptionInput>;
}

const invalid = (location: string, message: string) =>
  new ApiProblem("invalid-request", `${location} ${message}`, { errors: [{ location, message }] });

/** The same request with `cursor` set: Zalando 161 wants `next` as a link, and a client never builds one. */
function nextLink(request: Request, cursor: string | null): { next?: string } {
  if (!cursor) return {};
  const url = new URL(request.url);
  url.searchParams.set("cursor", cursor);
  return { next: `${url.pathname}${url.search}` };
}

/* --------------------------------- the reads -------------------------------- */

export const NO_DEADLINE_COST = "no price is recorded, so what missing this date costs is unknown";

export const getCommitmentForecast: Handler<"getCommitmentForecast"> = async ({ ctx }) => {
  const f = await getForecastOp(need(ctx), undefined);
  const inBase = (n: number) => money(n, f.currency);
  return {
    status: 200,
    body: {
      currency: f.currency,
      total: inBase(f.total),
      months: f.months.map((m) => ({
        month: m.month,
        total: inBase(m.total),
        charges: m.charges.map((c) => ({
          subscription_id: c.subscriptionId, name: c.name, date: c.date, amount: inBase(c.amount),
        })),
      })),
      subscriptions: f.subscriptions.map((x) => ({
        subscription_id: x.subscriptionId, name: x.name, total: inBase(x.total),
      })),
      notice_deadlines: f.pins.map((p) => ({
        subscription_id: p.subscriptionId,
        name: p.name,
        date: p.date,
        cost: optionalMoney(p.cost, p.currency, NO_DEADLINE_COST),
        urgent: p.urgent,
      })),
      left_out: f.leftOut.map((x) => ({
        subscription_id: x.subscriptionId, name: x.name, currency: x.currency, reason: x.reason,
      })),
    },
  };
};

export const getSubscriptions: Handler<"getSubscriptions"> = async ({ ctx }) =>
  ({ status: 200, body: { items: (await getListOp(need(ctx), undefined)).map(toWire) } });

export const getSubscription: Handler<"getSubscription"> = async ({ ctx, path }) =>
  ({ status: 200, body: toWire(await getOp(need(ctx), { id: path.id })) });

export const getSubscriptionCharges: Handler<"getSubscriptionCharges"> = async ({ request, ctx, path, query }) => {
  try {
    const out = await getChargesOp(need(ctx), { id: path.id, limit: query.limit, cursor: query.cursor });
    return { status: 200, body: { items: out.items, ...nextLink(request, out.next) } };
  } catch (e) {
    if (e instanceof InvalidCursor) throw invalid("query.cursor", e.message);
    throw e;
  }
};

export const getUnattachedSubscriptionCharges: Handler<"getUnattachedSubscriptionCharges"> =
  async ({ request, ctx, query }) => {
    try {
      const out = await getCandidatesOp(need(ctx), { limit: query.limit, cursor: query.cursor });
      return { status: 200, body: { items: out.items, ...nextLink(request, out.next) } };
    } catch (e) {
      if (e instanceof InvalidCursor) throw invalid("query.cursor", e.message);
      throw e;
    }
  };

export const getSubscriptionTerms: Handler<"getSubscriptionTerms"> = async ({ ctx, path }) =>
  ({ status: 200, body: termsToWire(await getTermsOp(need(ctx), { id: path.id })) });

export const draftCancellation: Handler<"draftCancellation"> = async ({ ctx, path, query }) => {
  /* The spec's enum is extensible, so the validator lets a new value through; a
     language this handler cannot write is refused rather than answered in English. */
  if (query.language !== undefined && query.language !== "EN" && query.language !== "DE") {
    throw invalid("query.language", "must be EN or DE.");
  }
  const letter = await draftOp(need(ctx), { id: path.id, language: query.language === "DE" ? "de" : "en" });
  return {
    status: 200,
    body: {
      subject: letter.subject, body: letter.body, effective_on: letter.effectiveOn,
      arrive_by: letter.arriveBy, warnings: letter.warnings,
    },
  };
};

export const getSubscriptionProposals: Handler<"getSubscriptionProposals"> = async ({ ctx }) => {
  const out = await getProposalsOp(need(ctx), undefined);
  return {
    status: 200,
    body: { active: out.active.map(proposalToWire), ended: out.ended.map(proposalToWire), scanned: out.scanned },
  };
};

/* --------------------------------- the writes ------------------------------- */

export const createSubscription: Handler<"createSubscription"> = async ({ request, ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await createOp(need(ctx), { input: fromWire(body) as SubscriptionInput }, w.options);
  return {
    status: 201,
    body: { ...toWire(out.subscription), ...w.marker() },
    headers: { location: memberLocation(request, String(out.id)), ...w.headers() },
  };
};

export const updateSubscription: Handler<"updateSubscription"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await updateOp(need(ctx), { id: path.id, patch: fromWire(body) }, w.options);
  return { status: 200, body: { ...toWire(out.subscription), ...w.marker() }, headers: w.headers() };
};

export const deleteSubscription: Handler<"deleteSubscription"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await deleteOp(need(ctx), { id: path.id }, w.options);
  return deleted(w, path.id, out, { charges_released: out.releasedCharges });
};

export const linkSubscriptionCharge: Handler<"linkSubscriptionCharge"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  await linkOp(need(ctx), { id: path.id, transactionId: path.transaction_id }, w.options);
  return { status: 204, headers: w.headers() };
};

export const unlinkSubscriptionCharge: Handler<"unlinkSubscriptionCharge"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await unlinkOp(need(ctx), { id: path.id, transactionId: path.transaction_id }, w.options);
  return deleted(w, path.transaction_id, out);
};

export const applyTerms: Handler<"applyTerms"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await applyTermsOp(need(ctx), {
    id: path.id,
    terms: {
      noticeDays: body.notice_days ?? null, minTermMonths: body.min_term_months ?? null,
      cancelAtTermOnly: body.cancel_at_term_only ?? null, cancelUrl: body.cancel_url ?? null,
      basis: body.basis,
    },
  }, w.options);
  return {
    status: 200,
    body: { terms: termsToWire(out.terms), dropped: out.dropped, message: out.message, ...w.marker() },
    headers: w.headers(),
  };
};

export const confirmTerms: Handler<"confirmTerms"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await confirmTermsOp(need(ctx), { id: path.id }, w.options);
  return { status: 200, body: { terms: termsToWire(out.terms), message: out.message, ...w.marker() }, headers: w.headers() };
};

export const confirmSubscriptionProposals: Handler<"confirmSubscriptionProposals"> =
  async ({ ctx, query, headers, body }) => {
    const w = writeCall({ query, headers });
    const out = await confirmProposalsOp(need(ctx), { keys: body.keys }, w.options);
    return {
      status: 200,
      body: { confirmed: out.confirmed, charges: out.charges, message: out.message, ...w.marker() },
      headers: w.headers(),
    };
  };

export const dismissSubscriptionProposals: Handler<"dismissSubscriptionProposals"> =
  async ({ ctx, query, headers, body }) => {
    const w = writeCall({ query, headers });
    const out = await dismissProposalsOp(need(ctx), { keys: body.keys }, w.options);
    return { status: 200, body: { dismissed: out.dismissed, message: out.message, ...w.marker() }, headers: w.headers() };
  };

export const rematchSubscriptions: Handler<"rematchSubscriptions"> = async ({ ctx, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await rematchOp(need(ctx), undefined, w.options);
  return { status: 200, body: { attached: out.attached, message: out.message, ...w.marker() }, headers: w.headers() };
};
