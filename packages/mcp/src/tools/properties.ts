/* ---------------------------------------------------------------------------
   `list_properties` (khipu-private#272): `GET /properties` with `GET /loans` folded in, because "what
   do I own and what is owed on it" is one question. A loan goes under the property it is
   against (`property_id`); one against none goes in `unattached_loans` rather than being
   dropped, so the debt total an agent adds up is never short.

   EVERY AMOUNT IS A FIGURE. A property in a currency with no stored exchange rate has its
   `base_*` figures WITHHELD, and is also named in `unconvertible`: it is never added at
   par. Valuations that disagree are listed under `conflicts`, unresolved.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { describeFigure, Money, MoneyFigure, NumberFigure } from "../figures.js";
import { dropNulls } from "../compact.js";
import { defineTool, success } from "../tool.js";

export const Valuation = z.object({
  id: z.number(), value: Money, low: Money.optional(), high: Money.optional(), as_of: z.string(), method: z.string(),
  method_label: z.string(), admissible: z.boolean(), chosen: z.boolean(), source: z.string().optional(), url: z.string().optional(),
  confidence: z.string().optional(), basis: z.string().optional(),
});

export const Loan = z.object({
  id: z.number(),
  property_id: z.number().optional(),
  name: z.string(),
  lender: z.string().optional(),
  reference: z.string().optional(),
  status: z.string(),
  currency: z.string(),
  facility: Money,
  drawn: MoneyFigure,
  assumed_drawn_on: z.string().optional(),
  outstanding: MoneyFigure,
  annual_rate_pct: z.number(),
  method: z.string(),
  day_count: z.string().optional(),
  term_months: z.number().optional(),
  first_payment_on: z.string().optional(),
  interest_only_months: z.number(),
  fixed_until: z.string().optional(),
  balance_at_fixed_end: MoneyFigure.optional(),
  next_payment: z.object({ date: z.string(), amount: Money }).optional(),
  monthly_fees: Money.optional(),
  commitment_rate_pct: z.number().optional(),
  commitment_free_until: z.string().optional(),
  overpay_allowance_pct: z.number().optional(),
  note: z.string().optional(),
  events: z.array(z.object({
    id: z.number(), kind: z.string(), date: z.string(), amount: Money, note: z.string().optional(),
  })),
});

export const Property = z.object({
  id: z.number(),
  name: z.string(),
  address: z.string().optional(),
  country_code: z.string(),
  region: z.string().optional(),
  use: z.string(),
  status: z.string(),
  currency: z.string(),
  area_sqm: z.number().optional(),
  contract_date: z.string().optional(),
  completion_date: z.string().optional(),
  handover_date: z.string().optional(),
  sold_date: z.string().optional(),
  sold_price: Money.optional(),
  note: z.string().optional(),
  /* --- #48 --- */
  land_share_pct: z.number().optional(),
  land_share_source: z.string().optional(),
  ownership_share: z.number().optional(),
  /* --- end #48 --- */
  purchase_price: Money,
  at_cost: MoneyFigure,
  acquisition_costs: MoneyFigure,
  financing_costs: MoneyFigure,
  running_costs: MoneyFigure,
  committed_costs: MoneyFigure,
  value: MoneyFigure,
  value_basis: z.string(),
  chosen_valuation_id: z.number().optional(),
  debt: MoneyFigure,
  equity_at_cost: MoneyFigure,
  instalments_outstanding: MoneyFigure,
  base_currency: z.string(),
  base_value: MoneyFigure,
  base_at_cost: MoneyFigure,
  base_debt: MoneyFigure,
  overdue_costs: z.array(z.object({
    cost_id: z.number(), kind: z.string(), due_on: z.string(), amount: Money, days_overdue: z.number(),
  })),
  conflicts: z.array(z.object({ manual: Valuation, computed: Valuation, difference_pct: NumberFigure, message: z.string() })),
});

export const Properties = z.object({
  base_currency: z.string(),
  items: z.array(Property.extend({ loans: z.array(Loan) })),
  unattached_loans: z.array(Loan),
  unconvertible: z.array(z.object({ id: z.number(), name: z.string(), currency: z.string() })),
});

type PropertyList = { base_currency: string; items: Array<z.infer<typeof Property>>; unconvertible: z.infer<typeof Properties>["unconvertible"] };
type LoanList = { items: Array<z.infer<typeof Loan>> };

export const listProperties = defineTool({
  name: "list_properties",
  title: "List properties",
  description:
    "Every property the owner has bought or contracted to buy, each with what it cost (`at_cost`), what it is carried at (`value`, and `value_basis`: COST or VALUATION), "
    + "the debt against it and the loans behind that debt. Every amount is KNOWN or WITHHELD with a reason. A property in a currency with no stored "
    + "exchange rate has its `base_*` figures withheld and is named in `unconvertible`; it is never added at par. Valuations that disagree are listed under "
    + "`conflicts` and are not resolved. Loans against no property are in `unattached_loans`. Needs the khipu.property.read Permission.",
  permissions: ["khipu.property.read"],
  inputSchema: z.object({}),
  outputSchema: Properties,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(_args, api) {
    const p = await api.request<PropertyList>((c) => c.GET("/properties"));
    if (!p.ok) return p.result;
    const l = await api.request<LoanList>((c) => c.GET("/loans"));
    if (!l.ok) return l.result;
    const loans = dropNulls(l.data.items);
    const known = new Set(p.data.items.map((x) => x.id));
    const out = dropNulls({
      base_currency: p.data.base_currency,
      items: p.data.items.map((x) => ({ ...x, loans: loans.filter((ln) => ln.property_id === x.id) })),
      unattached_loans: loans.filter((ln) => ln.property_id === undefined || !known.has(ln.property_id)),
      unconvertible: p.data.unconvertible,
    });
    if (out.items.length === 0 && out.unattached_loans.length === 0) {
      return success(out, "No properties or loans are recorded.");
    }
    const parts = [`${out.items.length} propert${out.items.length === 1 ? "y" : "ies"}`, `${loans.length} loan${loans.length === 1 ? "" : "s"}`];
    const withheld = out.items.filter((x) => x.base_value.status === "WITHHELD");
    if (out.items.length === 1 && out.items[0]) parts.push(describeFigure(`${out.items[0].name} value`, out.items[0].value));
    if (withheld.length) parts.push(`${withheld.length} with a withheld value in ${out.base_currency}`);
    return success(out, `${parts.join("; ")}.`);
  },
});
