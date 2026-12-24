/* ---------------------------------------------------------------------------
   `get_wrapped` and `wrap_year` (#152, ADR-0042): `GET` and `POST /wrapped/{year}`,
   thin over the API (ADR-0012). Nothing here computes; the facts are the frozen
   snapshot's.

   A WRAPPED YEAR IS FROZEN, AND THE DESCRIPTION SAYS SO, because an assistant that
   compares it with Cashflow will find a different figure for the same months once
   anything has been imported since, and must not "correct" either one.

   THE THREE REFUSALS ARE THE API'S OWN, passed through: `wrapped-not-open` (the year
   has no Wrapped yet), `not-wrapped` (call `wrap_year`) and `already-wrapped` (read it
   instead). Each names what to do next in its detail.

   `wrap_year` STARTS A JOB, like `refresh_prices`: it returns the job at once and the
   assistant follows it with `wait_for_job`, then reads the year with `get_wrapped`.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { Money, MoneyFigure, NumberFigure, Withheld, describeFigure } from "../figures.js";
import { dropNulls } from "../compact.js";
import { defineTool, success } from "../tool.js";
import { Job } from "./job.js";

const Month = z.string();

/* --- #156 --- */
const MonthReturn = z.object({ month: Month, pct: z.number() });
const Portfolio = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("KNOWN"),
    time_weighted_return: z.number(),
    months: z.array(MonthReturn),
    // Optional rather than nullable: `dropNulls` takes a null month out before the schema sees it.
    best_month: MonthReturn.optional(), worst_month: MonthReturn.optional(),
    dividends: z.discriminatedUnion("status", [
      z.object({ status: z.literal("KNOWN"), count: z.number(), total: Money }), Withheld,
    ]),
  }),
  Withheld,
]);
/* --- end #156 --- */

export const Wrapped = z.object({
  year: z.number(),
  wrapped_at: z.string(),
  facts_version: z.number(),
  design_version: z.string(),
  currency: z.string(),
  window: z.object({ from: z.string(), through: z.string(), whole_months: z.array(Month), partial_month: Month.nullable() }),
  intro: z.object({
    transactions: z.number(), sources: z.number(), unconverted: z.number(), sync_skipped: z.boolean(),
    partial_month_left_out: z.object({ month: Month, covered_by: z.array(z.string()) }).optional(),
  }),
  money: z.object({
    money_in: Money, spent: Money, invested: Money,
    savings_rate: NumberFigure, last_year_savings_rate: NumberFigure,
    months_spent_over_income: z.array(Month),
    months_with_data: z.array(Month).optional(),
  }),
  /* --- #154 --- */
  categories: z.object({
    top: z.array(z.object({ category: z.string(), amount: Money, share: z.number() })),
    uncategorised: Money,
    biggest_change: z.discriminatedUnion("status", [
      z.object({ status: z.literal("KNOWN"), category: z.string(), rise: z.number() }),
      z.object({ status: z.literal("NONE_ROSE") }),
      z.object({ status: z.literal("WITHHELD"), reason: z.string() }),
    ]),
  }).optional(),
  months: z.object({
    spend: z.array(z.object({ month: Month, amount: Money, partial: z.boolean() })),
    ranked: z.discriminatedUnion("status", [
      z.object({ status: z.literal("KNOWN"), biggest: Month, quietest: Month }),
      z.object({ status: z.literal("WITHHELD"), reason: z.string() }),
    ]),
  }).optional(),
  /* --- end #154 --- */
  sync_failures: z.array(z.string()),
  /* --- #157 --- */
  travel: z.object({
    /* Absent (dropped null): the reader had set no country of residence, so nothing is home or abroad. */
    home: z.string().optional(),
    countries: z.object({ count: z.number(), at_least: z.boolean() }),
    currencies: z.object({ codes: z.array(z.string()), at_least: z.boolean() }),
    days: z.array(z.object({ country: z.string(), days: z.number() })),
    no_country: z.array(z.string()),
    no_original_amount: z.array(z.string()),
  }).optional(),
  /* --- end #157 --- */
  /* --- #156 --- */
  portfolio: Portfolio.optional(),
  /* --- end #156 --- */
  /* --- #158 --- */
  personality: z.object({
    savings_rate: NumberFigure, spend_change: NumberFigure, invested_share: NumberFigure,
    /* `null` (the Egg) is dropped by `dropNulls`, so absent means the Egg too. */
    animal: z.string().nullish(), traits: z.array(z.string()), missing: z.array(z.string()),
  }).optional(),
  benchmarks: z.object({
    household_saving_rate: z.object({
      country: z.string(), country_name: z.string(), value: z.number(), period: z.string(),
      source: z.string(), url: z.string(), published: z.string(), measures: z.string(),
    }).optional(),
  }).optional(),
  /* --- end #158 --- */
  /* --- #155 --- */
  merchant: z.object({
    most_visited: z.object({ name: z.string(), days: z.number() }),
    most_spent: z.discriminatedUnion("status", [
      z.object({ status: z.literal("KNOWN"), name: z.string(), amount: Money }), Withheld,
    ]),
    unconverted: z.number(),
  }).optional(),
  subscriptions: z.object({
    count: z.number(), cost_per_year: MoneyFigure, unpriced: z.number(),
    newest: z.object({ name: z.string(), since: z.string() }),
  }).optional(),
  /* --- end #155 --- */
});

type WrappedWire = z.infer<typeof Wrapped>;
type JobWire = z.infer<typeof Job>;

const Year = z.number().int().describe("The year, such as 2026.");

export const getWrapped = defineTool({
  name: "get_wrapped",
  title: "Get a wrapped year",
  description:
    "The owner's year in money as it was computed the day they wrapped it: how many transactions and Sources it rests on, "
    + "money in, spending, the savings rate (ADR-0028's, the same as Cashflow's) beside last year's when the two years are like for like, "
    + "and the months spending was larger than money in; the top five Categories with their shares and the one that rose most "
    + "against last year (like for like only); each month's spending with the biggest and quietest whole month; the most visited and "
    + "the costliest merchant; how many subscriptions ran, their cost a year and the newest; where payments were made (countries, currencies and days "
    + "per country, \"at least\" when a Source cannot record a country, absent when none was recorded); the portfolio's return and "
    + "dividends, or why they are withheld; and the money personality with the measures behind it. A wrapped year is FROZEN: later "
    + "imports do not move it, so it can differ from "
    + "Cashflow for the same months, and neither is wrong. A year before the Wrapped cutoff has no Wrapped; an open year that is not wrapped "
    + "yet can be wrapped with wrap_year. Needs the khipu.wrapped.read Permission.",
  permissions: ["khipu.wrapped.read"],
  inputSchema: z.object({ year: Year }),
  outputSchema: Wrapped,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(args, api) {
    const r = await api.request<WrappedWire>((c) => c.GET("/wrapped/{year}", { params: { path: { year: args.year } } }));
    if (!r.ok) return r.result;
    const w = dropNulls(r.data) as WrappedWire;
    const parts = [
      `${w.year}: ${w.intro.transactions} transactions from ${w.intro.sources} Sources`,
      describeFigure("savings rate", w.money.savings_rate),
      describeFigure("last year's", w.money.last_year_savings_rate),
    ];
    if (w.intro.partial_month_left_out) parts.push(`${w.intro.partial_month_left_out.month} left out`);
    if (w.intro.sync_skipped) parts.push("sources not synced before wrapping");
    if (w.intro.unconverted) parts.push(`${w.intro.unconverted} transaction${w.intro.unconverted === 1 ? "" : "s"} with no exchange rate left out`);
    /* --- #154 --- */
    const lead = w.categories?.top[0];
    if (lead) parts.push(`top Category ${lead.category} (${Math.round(lead.share)}% of spending)`);
    if (w.months?.ranked.status === "KNOWN") parts.push(`most spent in ${w.months.ranked.biggest}, least in ${w.months.ranked.quietest}`);
    /* --- end #154 --- */
    /* --- #157 --- */
    if (w.travel) {
      const c = w.travel.countries;
      parts.push(`paid in ${c.at_least ? "at least " : ""}${c.count} ${c.count === 1 ? "country" : "countries"}`);
    }
    /* --- end #157 --- */
    /* --- #156 --- */
    if (w.portfolio) {
      parts.push(w.portfolio.status === "KNOWN"
        ? `time-weighted return ${w.portfolio.time_weighted_return.toFixed(1)}%`
        : `portfolio withheld: ${w.portfolio.reason}`);
    }
    /* --- end #156 --- */
    /* --- #158 --- */
    const p = w.personality;
    if (p) {
      parts.push(p.animal
        ? `personality: ${p.animal} (${p.traits.join(", ")})`
        : `personality: the Egg, missing ${p.missing.join(", ")}`);
    }
    /* --- end #158 --- */
    /* --- #155 --- */
    if (w.merchant) parts.push(`most visited: ${w.merchant.most_visited.name} on ${w.merchant.most_visited.days} days`);
    if (w.subscriptions) parts.push(`${w.subscriptions.count} subscriptions, ${describeFigure("cost a year", w.subscriptions.cost_per_year)}`);
    /* --- end #155 --- */
    return success(w, `${parts.join("; ")}.`);
  },
});

export const wrapYear = defineTool({
  name: "wrap_year",
  title: "Wrap a year",
  description:
    "Wrap the owner's year: sync every connected Source over the recent range and refresh prices (when the token also holds "
    + "khipu.sources.write and khipu.portfolio.write), then compute its facts over 1 January to the Wrapped cutoff and freeze them for good. "
    + "A Source whose sync fails is named in sync_failures and does not stop the wrap. Returns the job at once; "
    + "follow it with wait_for_job, then read the year with get_wrapped. A year is wrapped ONCE and never again, so ask the owner before "
    + "wrapping: an already wrapped year is refused, and a year before the Wrapped cutoff has no Wrapped. Needs the khipu.wrapped.write Permission.",
  permissions: ["khipu.wrapped.write"],
  inputSchema: z.object({ year: Year }),
  outputSchema: z.object({ job: Job }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  async run(args, api) {
    const r = await api.request<JobWire>((c) => c.POST("/wrapped/{year}", { params: { path: { year: args.year } } }));
    if (!r.ok) return r.result;
    const job = dropNulls(r.data);
    return success({ job }, `Started job ${job.id} (${job.label}). Follow it with wait_for_job (id ${job.id}), then read it with get_wrapped.`);
  },
});
