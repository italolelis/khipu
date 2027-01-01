/* ---------------------------------------------------------------------------
   THE PROPERTY WRITES: a property, what it cost, what is owed to its seller, what it is
   worth and what was borrowed for it (ADR-0012). They mirror the operations under
   `/properties`, `/instalments` and `/loans`.

   SHAPED BY TASK, NOT ONE TOOL PER OPERATION. `add_instalments` covers one instalment and
   a series; `set_instalment_payment` covers paid and unpaid; `delete_property_item` covers
   the five kinds of row that hang off a property, because "remove that one" is one task
   and five near-identical tools are a list a model picks badly from. Deleting the property
   itself stays a tool of its own: it takes everything else with it.

   THE ARGUMENTS ARE DESCRIBED, NOT VALIDATED, HERE (see subscription-writes.ts): kinds,
   dates and amounts are checked by the API, whose refusal names the field.

   THESE TOOLS CHANGE KHIPU'S RECORD AND NOTHING ELSE. Recording an instalment as paid
   moves no money, and closing a loan tells no bank.

   ANNOTATIONS, DECIDED. Every create is destructive FALSE, idempotent FALSE (a second call
   adds a second row). Every update is destructive FALSE (one row's own terms, the old ones
   in the audit log), idempotent TRUE. Every delete is destructive TRUE, idempotent TRUE.
   set_instalment_payment is destructive TRUE: marking unpaid drops the payment and its link.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import type { Outcome } from "../api.js";
import { dropNulls } from "../compact.js";
import { failure } from "../errors.js";
import { formatMoney } from "../figures.js";
import { deletedResult, DeletedResult, describeEffects, writeParams } from "../write-params.js";
import { defineWriteTool } from "../write.js";
import { Loan, Property, Valuation } from "./properties.js";
import { Cost, Instalment } from "./property-records.js";

const WRITE = ["khipu.property.write"] as const;
const NEEDS = "Needs the khipu.property.write Permission.";
const RECORD_ONLY = "Changes Khipu's record only: no money moves and nobody is told.";
const PATCH_RULE = "Send only what changes; what is left out stays as stored, and null clears a field that may be empty.";

const CREATE = { destructiveHint: false, idempotentHint: false } as const;
const UPDATE = { destructiveHint: false, idempotentHint: true } as const;
const DELETE = { destructiveHint: true, idempotentHint: true } as const;
const MERGE_PATCH = { "content-type": "application/merge-patch+json" };

type DeletedWire = Parameters<typeof deletedResult>[0];

/** A written row without the dry-run marker (the envelope already says PREVIEW) and without nulls. */
const row = <T extends object>({ dry_run: _dryRun, ...rest }: T & { dry_run?: boolean }) => dropNulls(rest);

/** Rewrap an answer, leaving a failure as it is. */
const map = <A, B>(r: Outcome<A>, to: (a: A) => B): Outcome<B> => (r.ok ? { ok: true, data: to(r.data) } : r);

/** Undefined is "left out"; null is kept, because in a merge patch it means "clear". */
const sent = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/* Two lists of the same fields: a create takes them as they are, a patch makes each optional and lets the ones
   the API can clear be null. */
const day = (what: string) => z.string().describe(`YYYY-MM-DD: ${what}`);
const id = (what: string) => z.number().int().positive().describe(what);
const PropertyId = id("The property's `id`, from list_properties.");
const LoanId = id("The loan's `id`, from list_properties.");
const InstalmentId = id("The instalment's `id`, from get_property.");
const Currency = z.string().describe("ISO 4217 code in capitals, e.g. EUR. Left out, the property's own.");
const Note = z.string().describe("Free text the owner keeps with it.");

const property = {
  name: z.string().min(1),
  country_code: z.string().describe("ISO 3166-1 alpha-2, e.g. DE."),
  purchase_price: z.number(),
  contract_date: day("when the contract was signed."),
  currency: z.string().describe("ISO 4217 code in capitals. Left out on a new property, the country's own."),
  use: z.string().describe("What it is for, as list_properties spells it in `use`. Left out on a new property, investment."),
};
const propertyOptional = {
  address: z.string(), region: z.string(),
  area_sqm: z.number(),
  completion_date: day("when it is finished."), handover_date: day("when it is or was handed over."),
  sold_date: day("when it was sold."), sold_price: z.number(),
  note: Note,
  land_share_pct: z.number().describe("The part of the price that is land, in percent."),
  land_share_source: z.string().describe("contract, authority, valuation or estimate."),
};
const OwnershipShare = z.number().describe("The owner's part as a fraction: 0.5 is half, 1 is all of it.");

const loan = {
  name: z.string().min(1),
  facility: z.number().describe("The agreed amount. What has been paid out is recorded with add_loan_event."),
  annual_rate_pct: z.number().describe("The yearly interest rate in percent, e.g. 3.45."),
  method: z.string().describe("ANNUITY, CONSTANT_PRINCIPAL or BULLET."),
};
const loanOptional = {
  property_id: PropertyId.describe("The property it was taken out for. Leave out for a loan against none, e.g. a car loan."),
  lender: z.string(), reference: z.string(),
  day_count: z.string().describe("THIRTY_360, ACTUAL_360 or ACTUAL_365: how the contract counts a period's interest days. Leave it out when unknown (on a change, null for not declared); the forecast then assumes THIRTY_360."),
  term_months: z.number().int(), first_payment_on: day("the first repayment."),
  fixed_until: day("the end of the fixed-rate period."),
  commitment_rate_pct: z.number().describe("Interest on what is not drawn yet, in percent."),
  commitment_free_until: day("the last day without commitment interest."),
  monthly_fees: z.number(), overpay_allowance_pct: z.number().describe("How much may be overpaid a year, in percent."),
  note: Note,
};

const cost = {
  kind: z.string().describe("A cost kind key, as get_property spells it in `kind`, e.g. transfer-tax, notary, registry, agent, loan-fee, property-tax, service-charge, repair or other. An unknown one is refused."),
  amount: z.number().describe("Above zero."),
  currency: Currency,
};
const costOptional = {
  due_on: day("when it has to be paid."), paid_on: day("when it was paid. Left out, it is not paid yet."),
  transaction_id: z.number().int().describe("The Transaction that paid it, from search_transactions. Linking it stops it counting as spending."),
  note: Note,
};

const instalment = {
  kind: z.string().describe("DEPOSIT, INSTALMENT, TOP_UP or HANDOVER."),
  due_on: day("when it is due."),
  base_amount: z.number().describe("The contract figure, not an estimate of what it will have grown to."),
  currency: Currency,
};
const instalmentOptional = {
  index_code: z.string().describe("The index it moves with. Leave out when the figure is fixed."),
  note: Note,
};

const optional = <S extends z.ZodRawShape>(shape: S) => z.object(shape).partial().shape;
/** Every field optional and nullable: what a merge patch may clear. */
const clearable = <S extends Record<string, z.ZodType>>(shape: S) =>
  Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, v.nullable().optional()])) as { [K in keyof S]: z.ZodOptional<z.ZodNullable<S[K]>> };

// --- the property itself ---------------------------------------------------

const PropertyResult = z.object({ property: Property });
type PropertyWire = z.infer<typeof Property> & { dry_run?: boolean };

export const createProperty = defineWriteTool({
  name: "create_property",
  title: "Record a property",
  description: `Record a property the owner bought or contracted to buy. Its costs, instalments, valuations and loans are added afterwards. Calling it again adds a second property. ${RECORD_ONLY} ${NEEDS}`,
  permissions: [...WRITE],
  inputSchema: z.object({
    name: property.name, country_code: property.country_code, purchase_price: property.purchase_price, contract_date: property.contract_date,
    currency: property.currency.optional(), use: property.use.optional(), ownership_share: OwnershipShare.optional(),
    ...optional(propertyOptional),
  }),
  resultSchema: PropertyResult,
  annotations: CREATE,
  async send(args, api, w) {
    const r = await api.request<PropertyWire>((c) => c.POST("/properties", { params: writeParams(w), body: args }));
    return map(r, (p) => ({ property: row(p) }));
  },
  summarise: (r) => `property "${r.property.name}" (${r.property.id}) is recorded at ${formatMoney(r.property.purchase_price)}.`,
});

export const updateProperty = defineWriteTool({
  name: "update_property",
  title: "Change a property",
  description: `Change a property's own facts: name, address, price, dates, area, use, sale, land share or the owner's share. ${PATCH_RULE} A property that was sold gets \`sold_date\` and \`sold_price\`; it is not deleted. What it is worth is a valuation (add_valuation). ${RECORD_ONLY} ${NEEDS}`,
  permissions: [...WRITE],
  inputSchema: z.object({
    property_id: PropertyId, ...optional(property), ownership_share: OwnershipShare.optional(), ...clearable(propertyOptional),
  }),
  resultSchema: PropertyResult,
  annotations: UPDATE,
  async send({ property_id, ...changes }, api, w) {
    const r = await api.request<PropertyWire>((c) => c.PATCH("/properties/{id}", {
      params: { path: { id: property_id }, ...writeParams(w) }, headers: MERGE_PATCH, body: sent(changes),
    }));
    return map(r, (p) => ({ property: row(p) }));
  },
  summarise: (r) => `property "${r.property.name}" (${r.property.id}) is updated.`,
});

export const deleteProperty = defineWriteTool({
  name: "delete_property",
  title: "Delete a property",
  description: `Delete a property recorded by mistake, with its costs, instalments and valuations; the preview says what goes with it. A property that was SOLD is not deleted: set its sale with update_property, or its history is lost. ${NEEDS}`,
  permissions: [...WRITE],
  inputSchema: z.object({ property_id: PropertyId }),
  resultSchema: z.object({ deleted: DeletedResult }),
  annotations: DELETE,
  async send(args, api, w) {
    const r = await api.request<DeletedWire>((c) => c.DELETE("/properties/{id}", { params: { path: { id: args.property_id }, ...writeParams(w) } }));
    return map(r, (d) => ({ deleted: deletedResult(d) }));
  },
  summarise: (r) => `property ${r.deleted.id} is deleted.${describeEffects(r.deleted)}`,
});

// --- costs -----------------------------------------------------------------

const CostResult = z.object({ cost: Cost });
type CostWire = z.infer<typeof Cost> & { dry_run?: boolean };
const costLine = (c: z.infer<typeof Cost>) => `${c.label} of ${formatMoney(c.amount)} (${c.id}, ${c.state.toLowerCase()})`;

export const addPropertyCost = defineWriteTool({
  name: "add_property_cost",
  title: "Add a cost to a property",
  description: `Record one cost of a property: a tax, a notary or agent fee, a renovation, a running cost. What is owed to the seller is an instalment (add_instalments). Calling it again adds a second cost. ${RECORD_ONLY} ${NEEDS}`,
  permissions: [...WRITE],
  inputSchema: z.object({ property_id: PropertyId, ...cost, currency: cost.currency.optional(), ...optional(costOptional) }),
  resultSchema: CostResult,
  annotations: CREATE,
  async send({ property_id, ...body }, api, w) {
    const r = await api.request<CostWire>((c) => c.POST("/properties/{id}/costs", { params: { path: { id: property_id }, ...writeParams(w) }, body }));
    return map(r, (x) => ({ cost: row(x) }));
  },
  summarise: (r) => `${costLine(r.cost)} is recorded.`,
});

export const updatePropertyCost = defineWriteTool({
  name: "update_property_cost",
  title: "Change a property's cost",
  description: `Change one cost of a property, or record that it was paid (\`paid_on\`), by its \`cost_id\` from get_property. ${PATCH_RULE} ${RECORD_ONLY} ${NEEDS}`,
  permissions: [...WRITE],
  inputSchema: z.object({
    property_id: PropertyId, cost_id: id("The cost's `id`, from get_property."), ...optional(cost), ...clearable(costOptional),
  }),
  resultSchema: CostResult,
  annotations: UPDATE,
  async send({ property_id, cost_id, ...changes }, api, w) {
    const r = await api.request<CostWire>((c) => c.PATCH("/properties/{id}/costs/{cost_id}", {
      params: { path: { id: property_id, cost_id }, ...writeParams(w) }, headers: MERGE_PATCH, body: sent(changes),
    }));
    return map(r, (x) => ({ cost: row(x) }));
  },
  summarise: (r) => `${costLine(r.cost)} is updated.`,
});

// --- instalments -----------------------------------------------------------

const InstalmentResult = z.object({ instalment: Instalment });
type InstalmentWire = z.infer<typeof Instalment> & { dry_run?: boolean };
const instalmentLine = (i: z.infer<typeof Instalment>) => `instalment ${i.id} of ${formatMoney(i.base_amount)} due ${i.due_on}`;

export const addInstalments = defineWriteTool({
  name: "add_instalments",
  title: "Add what is owed to a property's seller",
  description: `Record one instalment owed to a property's seller, or, with \`count\` and \`every_months\`, a run of equal ones starting on \`due_on\`, written together or not at all. Loan repayments are not instalments: they follow from the loan's terms. Calling it again adds them again. ${RECORD_ONLY} ${NEEDS}`,
  permissions: [...WRITE],
  inputSchema: z.object({
    property_id: PropertyId, ...instalment, currency: instalment.currency.optional(), ...optional(instalmentOptional),
    count: z.number().int().min(2).optional().describe("How many, for a run. Needs `every_months`."),
    every_months: z.number().int().min(1).optional().describe("Months between two of a run. Needs `count`."),
  }),
  resultSchema: z.object({ instalments: z.array(Instalment) }),
  annotations: CREATE,
  async send({ property_id, count, every_months, due_on, ...body }, api, w) {
    const params = { path: { id: property_id }, ...writeParams(w) };
    if ((count === undefined) !== (every_months === undefined)) {
      return { ok: false, result: failure("A run of instalments needs both count and every_months; for a single one leave both out. Nothing was written.") };
    }
    if (count !== undefined && every_months !== undefined) {
      const r = await api.request<{ items: Array<z.infer<typeof Instalment>> }>((c) => c.POST("/properties/{id}/instalment-series", {
        params, body: { ...body, first_due_on: due_on, count, every_months },
      }));
      return map(r, (x) => ({ instalments: dropNulls(x.items) }));
    }
    const r = await api.request<InstalmentWire>((c) => c.POST("/properties/{id}/instalments", { params, body: { ...body, due_on } }));
    return map(r, (x) => ({ instalments: [row(x)] }));
  },
  summarise: ({ instalments: all }) => {
    const first = all[0], last = all.at(-1);
    return first && last && all.length > 1
      ? `${all.length} instalments of ${formatMoney(first.base_amount)} from ${first.due_on} to ${last.due_on} are recorded.`
      : first ? `${instalmentLine(first)} is recorded.` : "no instalment is recorded.";
  },
});

export const updateInstalment = defineWriteTool({
  name: "update_instalment",
  title: "Change an instalment",
  description: `Change one instalment's kind, due date, contract amount, index or note. ${PATCH_RULE} Whether it was paid is set_instalment_payment. ${RECORD_ONLY} ${NEEDS}`,
  permissions: [...WRITE],
  inputSchema: z.object({ instalment_id: InstalmentId, ...optional(instalment), ...clearable(instalmentOptional) }),
  resultSchema: InstalmentResult,
  annotations: UPDATE,
  async send({ instalment_id, ...changes }, api, w) {
    const r = await api.request<InstalmentWire>((c) => c.PATCH("/instalments/{id}", {
      params: { path: { id: instalment_id }, ...writeParams(w) }, headers: MERGE_PATCH, body: sent(changes),
    }));
    return map(r, (x) => ({ instalment: row(x) }));
  },
  summarise: (r) => `${instalmentLine(r.instalment)} is updated.`,
});

export const setInstalmentPayment = defineWriteTool({
  name: "set_instalment_payment",
  title: "Mark an instalment paid or unpaid",
  description: `With \`paid: true\`, record that an instalment was paid, on \`paid_on\` for \`paid_amount\` (what actually left the account). With \`paid: false\`, undo that, which also drops its link to a Transaction. ${RECORD_ONLY} ${NEEDS}`,
  permissions: [...WRITE],
  inputSchema: z.object({
    instalment_id: InstalmentId, paid: z.boolean(),
    paid_on: day("when it was paid. Needed with `paid: true`.").optional(),
    paid_amount: z.number().optional().describe("What left the account. Needed with `paid: true`."),
  }),
  resultSchema: z.object({ instalment_id: z.number(), paid: z.boolean(), instalment: Instalment.optional() }),
  annotations: DELETE,
  async send({ instalment_id, paid, paid_on, paid_amount }, api, w) {
    const params = { path: { id: instalment_id }, ...writeParams(w) };
    if (!paid) {
      const r = await api.request<DeletedWire>((c) => c.DELETE("/instalments/{id}/payment", { params }));
      return map(r, () => ({ instalment_id, paid }));
    }
    if (paid_on === undefined || paid_amount === undefined) {
      return { ok: false, result: failure("Marking an instalment paid needs paid_on and paid_amount. Nothing was written.") };
    }
    const r = await api.request<InstalmentWire>((c) => c.PUT("/instalments/{id}/payment", { params, body: { paid_on, paid_amount } }));
    return map(r, (x) => ({ instalment_id, paid, instalment: row(x) }));
  },
  summarise: (r) => r.instalment
    ? `${instalmentLine(r.instalment)} is paid on ${r.instalment.paid_on}${r.instalment.paid_amount ? ` with ${formatMoney(r.instalment.paid_amount)}` : ""}.`
    : `instalment ${r.instalment_id} is unpaid again.`,
});

// --- valuations ------------------------------------------------------------

export const addValuation = defineWriteTool({
  name: "add_valuation",
  title: "Record what a property is worth",
  description: `Record an estimate of a property's value and where it came from. It is used for net worth only once it is chosen (choose_valuation) or Khipu's own rule picks it; the result's \`chosen\` says. ${RECORD_ONLY} ${NEEDS}`,
  permissions: [...WRITE],
  inputSchema: z.object({
    property_id: PropertyId,
    value: z.number(), method: z.string().describe("APPRAISAL, SALE_COMPARABLE, AGENT, OWNER, INDEX or MODEL. The owner's own estimate is OWNER."),
    low: z.number().optional(), high: z.number().optional(), currency: Currency.optional(),
    as_of: day("the day the estimate describes. Left out, today.").optional(),
    source: z.string().optional().describe("Who or what said so."), url: z.string().optional(),
    confidence: z.string().optional(), basis: z.string().optional().describe("What it rests on, in a sentence."),
  }),
  resultSchema: z.object({ valuation: Valuation }),
  annotations: CREATE,
  async send({ property_id, ...body }, api, w) {
    const r = await api.request<{ valuation: z.infer<typeof Valuation> }>((c) => c.POST("/properties/{id}/valuations", {
      params: { path: { id: property_id }, ...writeParams(w) }, body,
    }));
    return map(r, (x) => ({ valuation: dropNulls(x.valuation) }));
  },
  summarise: ({ valuation: v }) => `a valuation (${v.id}) of ${formatMoney(v.value)} as of ${v.as_of} is recorded${v.chosen ? " and is the one in use" : ", but is not the one in use"}.`,
});

export const chooseValuation = defineWriteTool({
  name: "choose_valuation",
  title: "Choose the valuation a property is carried at",
  description: `Carry a property at one of its valuations, by \`valuation_id\` from get_property, or pass null to go back to no choice. This moves net worth. ${NEEDS}`,
  permissions: [...WRITE],
  inputSchema: z.object({ property_id: PropertyId, valuation_id: z.number().int().positive().nullable() }),
  resultSchema: PropertyResult,
  annotations: UPDATE,
  async send({ property_id, valuation_id }, api, w) {
    const r = await api.request<PropertyWire>((c) => c.PUT("/properties/{id}/chosen-valuation", {
      params: { path: { id: property_id }, ...writeParams(w) }, body: { valuation_id },
    }));
    return map(r, (p) => ({ property: row(p) }));
  },
  summarise: ({ property: p }) => `property "${p.name}" is carried at ${p.value.status === "KNOWN" ? formatMoney(p.value.value) : "no known value"} (${p.value_basis.toLowerCase()}).`,
});

// --- loans -----------------------------------------------------------------

const LoanResult = z.object({ loan: Loan });
type LoanWire = z.infer<typeof Loan> & { dry_run?: boolean };
const loanLine = (l: z.infer<typeof Loan>) =>
  `loan "${l.name}" (${l.id}), ${l.outstanding.status === "KNOWN" ? `${formatMoney(l.outstanding.value)} outstanding` : "balance withheld"}`;

export const createLoan = defineWriteTool({
  name: "create_loan",
  title: "Record a loan",
  description: `Record a loan, against a property or against none. The balance is worked out from the terms and the payouts (add_loan_event), never entered. Calling it again adds a second loan. ${RECORD_ONLY} ${NEEDS}`,
  permissions: [...WRITE],
  inputSchema: z.object({
    ...loan, currency: Currency.optional(), interest_only_months: z.number().int().optional(), ...optional(loanOptional),
  }),
  resultSchema: LoanResult,
  annotations: CREATE,
  async send(args, api, w) {
    const r = await api.request<LoanWire>((c) => c.POST("/loans", { params: writeParams(w), body: args }));
    return map(r, (l) => ({ loan: row(l) }));
  },
  summarise: (r) => `${loanLine(r.loan)}, is recorded.`,
});

export const updateLoan = defineWriteTool({
  name: "update_loan",
  title: "Change a loan",
  description: `Change a loan's terms: rate, term, lender, fixed period, fees, the property it is for. ${PATCH_RULE} The balance follows from the terms. ${RECORD_ONLY} ${NEEDS}`,
  permissions: [...WRITE],
  inputSchema: z.object({
    loan_id: LoanId, ...optional(loan), currency: Currency.optional(), interest_only_months: z.number().int().optional(), ...clearable(loanOptional),
  }),
  resultSchema: LoanResult,
  annotations: UPDATE,
  async send({ loan_id, ...changes }, api, w) {
    const r = await api.request<LoanWire>((c) => c.PATCH("/loans/{id}", {
      params: { path: { id: loan_id }, ...writeParams(w) }, headers: MERGE_PATCH, body: sent(changes),
    }));
    return map(r, (l) => ({ loan: row(l) }));
  },
  summarise: (r) => `${loanLine(r.loan)}, is updated.`,
});

export const closeLoan = defineWriteTool({
  name: "close_loan",
  title: "Mark a loan repaid",
  description: `Mark a loan as fully repaid: it stays as history and stops counting as owed. A loan entered by mistake is deleted instead (delete_property_item). ${RECORD_ONLY} ${NEEDS}`,
  permissions: [...WRITE],
  inputSchema: z.object({ loan_id: LoanId }),
  resultSchema: LoanResult,
  annotations: UPDATE,
  async send(args, api, w) {
    const r = await api.request<LoanWire>((c) => c.PUT("/loans/{id}/closure", { params: { path: { id: args.loan_id }, ...writeParams(w) } }));
    return map(r, (l) => ({ loan: row(l) }));
  },
  summarise: (r) => `loan "${r.loan.name}" (${r.loan.id}) is marked repaid. The bank has not been told.`,
});

export const addLoanEvent = defineWriteTool({
  name: "add_loan_event",
  title: "Record a loan payout or an overpayment",
  description: `Record money the bank paid out on a loan (DISBURSEMENT) or money paid off beyond the plan (OVERPAYMENT). Ordinary repayments follow from the terms and are not entered. Calling it again adds it again. ${RECORD_ONLY} ${NEEDS}`,
  permissions: [...WRITE],
  inputSchema: z.object({
    loan_id: LoanId, kind: z.string().describe("DISBURSEMENT or OVERPAYMENT."), date: day("when it happened."), amount: z.number(),
    transaction_id: z.number().int().optional().describe("The Transaction it was, from search_transactions."), note: Note.optional(),
  }),
  resultSchema: z.object({ event: Loan.shape.events.element, loan: Loan }),
  annotations: CREATE,
  async send({ loan_id, ...body }, api, w) {
    const r = await api.request<{ event: z.infer<typeof Loan>["events"][number]; loan: LoanWire }>((c) => c.POST("/loans/{id}/events", {
      params: { path: { id: loan_id }, ...writeParams(w) }, body,
    }));
    return map(r, (x) => ({ event: dropNulls(x.event), loan: row(x.loan) }));
  },
  summarise: (r) => `a ${r.event.kind.toLowerCase()} of ${formatMoney(r.event.amount)} on ${r.event.date} (${r.event.id}) is recorded; ${loanLine(r.loan)}.`,
});

// --- removing one row ------------------------------------------------------

const KINDS = ["COST", "INSTALMENT", "VALUATION", "LOAN", "LOAN_EVENT"] as const;

export const deletePropertyItem = defineWriteTool({
  name: "delete_property_item",
  title: "Delete a cost, instalment, valuation, loan or loan event",
  description: `Delete one row recorded by mistake. \`kind\` says what \`id\` is; a COST or VALUATION also needs its \`property_id\`, a LOAN_EVENT its \`loan_id\`. Deleting a LOAN takes its payouts and overpayments with it; one that was repaid is closed instead (close_loan). Ids come from get_property and list_properties. ${NEEDS}`,
  permissions: [...WRITE],
  inputSchema: z.object({
    kind: z.enum(KINDS), id: z.number().int().positive(),
    property_id: PropertyId.optional(), loan_id: LoanId.optional(),
  }),
  resultSchema: z.object({ kind: z.enum(KINDS), deleted: DeletedResult }),
  annotations: DELETE,
  async send({ kind, id: item, property_id, loan_id }, api, w) {
    const p = writeParams(w);
    const missing = (what: string) => ({ ok: false as const, result: failure(`Deleting a ${kind} needs its ${what}. Nothing was deleted.`) });
    const done = (r: Outcome<DeletedWire>) => map(r, (d) => ({ kind, deleted: deletedResult(d) }));
    switch (kind) {
      case "COST":
        if (property_id === undefined) return missing("property_id");
        return done(await api.request((c) => c.DELETE("/properties/{id}/costs/{cost_id}", { params: { path: { id: property_id, cost_id: item }, ...p } })));
      case "VALUATION":
        if (property_id === undefined) return missing("property_id");
        return done(await api.request((c) => c.DELETE("/properties/{id}/valuations/{valuation_id}", { params: { path: { id: property_id, valuation_id: item }, ...p } })));
      case "INSTALMENT":
        return done(await api.request((c) => c.DELETE("/instalments/{id}", { params: { path: { id: item }, ...p } })));
      case "LOAN":
        return done(await api.request((c) => c.DELETE("/loans/{id}", { params: { path: { id: item }, ...p } })));
      case "LOAN_EVENT":
        if (loan_id === undefined) return missing("loan_id");
        return done(await api.request((c) => c.DELETE("/loans/{id}/events/{event_id}", { params: { path: { id: loan_id, event_id: item }, ...p } })));
    }
  },
  summarise: (r) => `${r.kind.toLowerCase().replace("_", " ")} ${r.deleted.id} is deleted.${describeEffects(r.deleted)}`,
});
