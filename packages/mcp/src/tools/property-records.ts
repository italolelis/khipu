/* ---------------------------------------------------------------------------
   `get_property`: `GET /properties/{id}/costs`, `/instalments` and `/valuations` in one
   answer. `list_properties` says what a property is worth and owes; this says which rows
   those figures are made of, WITH THE IDS the property writes take, so "the notary bill
   was 4,200, not 4,000" can be acted on. Loans and their events are in `list_properties`.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { dropNulls } from "../compact.js";
import { Money } from "../figures.js";
import { defineTool, success } from "../tool.js";
import { Valuation } from "./properties.js";

export const Cost = z.object({
  id: z.number(), kind: z.string(), label: z.string(), purpose: z.string(), amount: Money,
  due_on: z.string().optional(), paid_on: z.string().optional(), state: z.string(),
  transaction_id: z.number().optional(), split_id: z.number().optional(), note: z.string().optional(),
});

export const Instalment = z.object({
  id: z.number(), kind: z.string(), due_on: z.string(), base_amount: Money,
  index_code: z.string().optional(), indexed: z.boolean(),
  paid_on: z.string().optional(), paid_amount: Money.optional(), state: z.string(),
  transaction_id: z.number().optional(), note: z.string().optional(),
});

type List<T extends z.ZodType> = { items: Array<z.infer<T>> };

export const getProperty = defineTool({
  name: "get_property",
  title: "Read a property's costs, instalments and valuations",
  description:
    "The rows behind one property, by its `property_id` from list_properties: every cost, every instalment owed to the seller and every valuation, each with the `id` the property writes take. "
    + "An instalment's `base_amount` is the contract figure; `paid_amount` is what left the account. What the property is worth, and its loans, are in list_properties. "
    + "Needs the khipu.property.read Permission.",
  permissions: ["khipu.property.read"],
  inputSchema: z.object({ property_id: z.number().int().positive() }),
  outputSchema: z.object({
    property_id: z.number(), costs: z.array(Cost), instalments: z.array(Instalment), valuations: z.array(Valuation),
  }),
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run({ property_id }, api) {
    const params = { path: { id: property_id } };
    const costs = await api.request<List<typeof Cost>>((c) => c.GET("/properties/{id}/costs", { params }));
    if (!costs.ok) return costs.result;
    const instalments = await api.request<List<typeof Instalment>>((c) => c.GET("/properties/{id}/instalments", { params }));
    if (!instalments.ok) return instalments.result;
    const valuations = await api.request<List<typeof Valuation>>((c) => c.GET("/properties/{id}/valuations", { params }));
    if (!valuations.ok) return valuations.result;
    const out = dropNulls({
      property_id, costs: costs.data.items, instalments: instalments.data.items, valuations: valuations.data.items,
    });
    return success(out, `Property ${property_id}: ${out.costs.length} cost(s), ${out.instalments.length} instalment(s), ${out.valuations.length} valuation(s).`);
  },
});
