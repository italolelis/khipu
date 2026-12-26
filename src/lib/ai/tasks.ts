import { looksMultipliedOut, valuationFromRate } from "@/lib/ai/valuation-rate";
import { chatJson, DEFAULT_MODELS } from "./client";

/* ---------------------------------------------------------------------------
   AI tasks.

   THE CATEGORISATION TASKS ARE GONE (#178, ADR-0043): rule proposals, category
   assignments and structure proposals were removed with `sortUncategorised` and
   the suggestion Operations. Khipu calls no model to file a Transaction; a reader
   who wants help points their own agent at `create_rule`. What is left here is
   removed by the lanes that own each caller (#176, #179) and the client by #180.

   THE TWO ANALYSIS PROMPTS ARE NOT BUILT HERE ANY MORE. Advice and the holdings
   review are one call in `lib/ai/advice.ts`, and the allocation table it sends
   is `lib/ai/portfolio-brief.ts` — which Settings previews verbatim.
--------------------------------------------------------------------------- */

/* ------------------------------ budgets ---------------------------------- */

export type BudgetProposal = {
  categoryId: string;
  /** The monthly figure being proposed. Checked against the baseline before display. */
  monthly: number;
  /** fixed | trim | stretch — what kind of change this is. */
  intent: "hold" | "trim" | "raise";
  reasoning: string;
};

const BUDGET_SCHEMA = {
  name: "budget_plan",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["headline", "proposals"],
    properties: {
      headline: { type: "string", description: "Two sentences on the shape of the plan" },
      proposals: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["categoryId", "monthly", "intent", "reasoning"],
          properties: {
            categoryId: { type: "string" },
            monthly: { type: "number", description: "Monthly budget in the reporting currency" },
            intent: { type: "string", enum: ["hold", "trim", "raise"] },
            reasoning: { type: "string", description: "One short sentence, referring to the figures given" },
          },
        },
      },
    },
  },
};

const BUDGET_SYSTEM = `You set monthly budgets for one person's personal finances.

EVERY NUMBER YOU ARE GIVEN IS ALREADY COMPUTED. Do not recompute totals,
averages or percentages — you will get them wrong and they will not be checked
against anything the user can see. Your job is judgement about what should
change, not measurement of what happened.

For each category you are given: a typical month (a trimmed mean, so one-offs
are already excluded), the cheapest and dearest month observed, the most recent
month, how many months of history exist, and how lumpy the spending is.

How to decide:
- A contractual cost — rent, insurance, a lease, a subscription — is held at
  its typical figure. Proposing a cut the person cannot actually make is worse
  than proposing nothing.
- Discretionary spending can be trimmed, but only where the history shows the
  person has ALREADY lived on less: the cheapest observed month is evidence, an
  arbitrary 10% is not.
- Lumpy categories (high volatility, few months) get the typical figure and an
  explicit note that the budget will be wrong in any single month. Do not
  smooth a category that is genuinely spiky into a false precision.
- Round to something a person would actually say: 50, 100, 250. A budget of
  €237.41 is a measurement pretending to be a decision.
- A category marked "under X" is a SUBCATEGORY of X, and its budget is a
  sub-limit spent inside X's, not beside it. X's own typical month already
  includes everything filed under it. So a parent's budget must be at least the
  sum of the budgets you set for its subcategories, with room left over for what
  is filed directly on the parent. A plan where they exceed it cannot hold, and
  the user is shown that disagreement rather than a reconciled figure.

The savings target is the constraint. If holding every contractual cost and
trimming the discretionary ones still cannot reach it, SAY SO in the headline
rather than shaving numbers until the arithmetic works. An unreachable budget
is abandoned in week two.

Return one proposal per category you were given, and no categories you were
not.`;

export async function proposeBudgetPlan(opts: {
  apiKey: string;
  models?: string[];
  stats: Array<{
    categoryId: string; name: string; bucket: string; months: number;
    typical: number; low: number; high: number; latest: number; volatility: number;
    budget: number | null;
    /** The Parent category, when there is one. Its budget contains this one. */
    parentId?: string | null;
  }>;
  income: number;
  currency: string;
  targetSavingsRate: number;
  profileBrief: string;
}) {
  const models = opts.models?.length ? opts.models : DEFAULT_MODELS.advise;

  /* THE PARENT IS NAMED IN THE ROW, not left to be inferred from the ids. A
     model given a flat list has no way to know that `Coffee`'s spending is
     already inside `Food & drinks`' typical month, and will happily propose
     limits for both that cannot both hold. */
  const nameOf = new Map(opts.stats.map((c) => [c.categoryId, c.name]));
  const table = opts.stats.map((c) =>
    `- id=${c.categoryId} | ${c.name} [${c.bucket}]` +
    `${c.parentId && nameOf.has(c.parentId) ? ` under ${nameOf.get(c.parentId)}` : ""} | ` +
    `typical ${c.typical} | ` +
    `range ${c.low}–${c.high} | latest ${c.latest} | ${c.months} months | ` +
    `lumpiness ${c.volatility} | current budget ${c.budget ?? "none"}`,
  ).join("\n");

  const user = [
    `Reporting currency: ${opts.currency}.`,
    `Expected monthly income (trimmed mean, one-offs already excluded): ${opts.income}.`,
    `Target savings rate: ${opts.targetSavingsRate}% of income.`,
    "",
    opts.profileBrief,
    "",
    "Categories, with finished arithmetic:",
    table,
  ].join("\n");

  const r = await chatJson<{ headline: string; proposals: BudgetProposal[] }>({
    apiKey: opts.apiKey, models, system: BUDGET_SYSTEM, user,
    schema: BUDGET_SCHEMA, temperature: 0.2, maxTokens: 6000,
  });

  return {
    headline: r.data.headline,
    proposals: r.data.proposals,
    model: r.model,
    promptTokens: r.promptTokens,
    completionTokens: r.completionTokens,
    costUsd: r.costUsd,
  };
}

/* ---------------------------------------------------------------------------
   Look up a contract's cancellation terms.

   WHY THIS IS A MODEL'S JOB AND CATEGORIES ARE NOT. The house rule is that the
   model proposes RULES and never writes a figure, because a category it assigns
   lands in an aggregate that then cannot be reproduced. A notice period is a
   different kind of thing: it is a PUBLISHED FACT about a company's terms, it
   lives on a web page, and it is not derived from the reader's data at all. The
   alternative was a form asking eight questions per subscription, which is a
   form nobody fills in — so the deadline feature would have existed and stayed
   empty.

   IT PROPOSES, AND THE PROPOSAL IS LABELLED. Nothing here is applied
   automatically. What it returns is stored with `termsSource = "assistant"` and
   the deadline computed from it says so, everywhere it appears, until a human
   confirms. That is the honest form of "a number you cannot defend": show it,
   and show where it came from.

   IT NEEDS THE WEB, so the model id carries OpenRouter's `:online` suffix.
   Without it this is pure recall, which is fine for a famous streaming service
   and confabulates confidently for a regional insurer or a local gym — and a
   wrong notice period produces a wrong date that somebody plans around. The
   model is told to return nothing rather than guess, and `confidence` plus a
   cited source are required so a thin answer is visible as one.
--------------------------------------------------------------------------- */

export type TermsProposal = {
  provider: string;
  noticeDays: number | null;
  minTermMonths: number | null;
  cancelAtTermOnly: boolean | null;
  cancelUrl: string | null;
  confidence: "high" | "medium" | "low";
  /** What it read, ideally with the page it read it on. */
  basis: string;
};

const TERMS_SYSTEM = `You find the CANCELLATION TERMS a company publishes for a consumer contract.

For each provider named, search for its terms and report:
- noticeDays: the notice period required to cancel, IN DAYS. "one month" is 30,
  "three months" is 90, "any time" is 0.
- minTermMonths: the minimum contract term in months, or null if there is none.
- cancelAtTermOnly: true when cancellation only takes effect at the end of a term
  (a fixed-term contract), false when it can be cancelled from the next billing date.
- cancelUrl: the page on THE PROVIDER'S OWN DOMAIN where a customer cancels. Never a
  third-party site, a help forum, a news article or a comparison site.

Rules that matter more than completeness:
- RETURN null FOR ANYTHING YOU DID NOT FIND. A wrong notice period becomes a date
  the reader plans around, and being a month out costs them a full further term.
  Omitting a provider entirely is a good outcome.
- Terms differ by country and by tariff. If you cannot tell which applies, say so in
  basis and set confidence "low" rather than picking one.
- confidence "high" ONLY when you found the provider's own published terms for a
  consumer contract of this kind. Recall alone is never "high".
- basis: one short sentence, naming what you actually read. Include the URL.
- A provider that is a person's name, a bare reference or a marketplace has no
  cancellation terms. Omit it.`;

export async function researchTerms(opts: {
  apiKey: string;
  models?: string[];
  providers: Array<{ name: string; kind: string; domain?: string | null; country?: string | null }>;
}) {
  /* `:online` gives the model OpenRouter's web search. Appended rather than
     configured, so a reader who has picked a model still gets search — and so
     this task cannot silently degrade into recall if the setting is missing. */
  const base = opts.models?.length ? opts.models : DEFAULT_MODELS.categorise;
  const models = base.map((m) => (m.includes(":online") ? m : `${m}:online`));

  const schema = {
    name: "cancellation_terms",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["terms"],
      properties: {
        terms: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["provider", "noticeDays", "minTermMonths", "cancelAtTermOnly", "cancelUrl", "confidence", "basis"],
            properties: {
              provider: { type: "string", description: "Exactly as given in the input" },
              noticeDays: { type: ["integer", "null"] },
              minTermMonths: { type: ["integer", "null"] },
              cancelAtTermOnly: { type: ["boolean", "null"] },
              cancelUrl: { type: ["string", "null"] },
              confidence: { type: "string", enum: ["high", "medium", "low"] },
              basis: { type: "string" },
            },
          },
        },
      },
    },
  };

  const user = [
    "Providers to look up:",
    ...opts.providers.map((p) => [
      `- ${p.name} (${p.kind}`,
      p.domain ? `, ${p.domain}` : "",
      p.country ? `, customer in ${p.country}` : "",
      ")",
    ].join("")),
  ].join("\n");

  const r = await chatJson<{ terms: TermsProposal[] }>({
    apiKey: opts.apiKey, models, system: TERMS_SYSTEM, user, schema,
    temperature: 0, maxTokens: 2500,
  });

  return {
    terms: r.data.terms ?? [],
    model: r.model,
    promptTokens: r.promptTokens,
    completionTokens: r.completionTokens,
    costUsd: r.costUsd,
  };
}

/* ---------------------------------------------------------------------------
   What a specific property might be worth, researched rather than recalled.
--------------------------------------------------------------------------- */

const VALUATION_SYSTEM = `You research what ONE specific residential property is worth today.

Report:
- value: the central estimate, a positive number in the currency given.
- low / high: the ends of a plausible range, or null. If given, low <= value <= high.
- asOf: the date the estimate describes, YYYY-MM-DD. Never a future date.
- confidence: high, medium or low.
- basis: one or two sentences naming WHAT YOU ACTUALLY READ — the source, the
  comparable, the index, the date of the data. Not a description of your method.
- url: an https link to the page you read it on, or null.

Rules that matter more than completeness:
- RETURN null FOR THE WHOLE ESTIMATE IF YOU DID NOT FIND ANYTHING. A confident
  number about somebody's home is worse than no number: it goes into their idea
  of what they are worth. Finding nothing is a good outcome and you should say so.
- NEVER estimate from recall. If your search returned nothing about this location
  and this kind of property, return null. A plausible figure invented from
  general knowledge of a city is exactly the failure this task exists to avoid.
- confidence "high" ONLY when you found recent, specific evidence for this
  location and this property type — an index for this district, or comparable
  sales. Knowing the city well is never "high".
- IF WHAT YOU FOUND IS A PER-SQUARE-METRE RATE, RETURN THE RATE and leave value,
  low and high null. Put it in ratePerSqm, and the ends of the rate range in
  ratePerSqmLow and ratePerSqmHigh. THE APPLICATION MULTIPLIES BY THE FLOOR AREA
  ITSELF — it knows the area and you may not have been told it. Do not multiply
  anything out.
- Use value / low / high ONLY when the source states a total price for a
  comparable property rather than a rate.
- Every rate you report must be one you actually read. If your range and your
  central figure disagree, report what the source said and let them disagree —
  do not reconcile them by inventing a third number.
- If you are given no address, you are being asked deliberately: estimate for the
  area and property type only, and say so in basis.`;

export type ValuationProposal = {
  value: number | null;
  low: number | null;
  high: number | null;
  /**
   * The per-square-metre rate the source states, when that is what it states.
   *
   * THE MODEL REPORTS A RATE AND THIS APP MULTIPLIES. Asking it not to multiply
   * did not work — the first live call did so anyway, and derived its upper
   * bound from a rate its own basis never mentioned, so the figure could not be
   * traced to the prose meant to justify it. Reporting the rate makes every
   * number on screen arithmetic this codebase performed over a figure the model
   * was willing to name. See `valuation-rate.ts`.
   */
  ratePerSqm: number | null;
  ratePerSqmLow: number | null;
  ratePerSqmHigh: number | null;
  asOf: string | null;
  confidence: "high" | "medium" | "low";
  basis: string;
  url: string | null;
};

/**
 * Ask what a property is worth, with search on.
 *
 * SEARCH IS APPENDED, NEVER CONFIGURED — the same rule as `researchTerms`, for a
 * sharper reason. A model asked what a specific flat is worth, without search,
 * confabulates fluently: it knows what flats in Berlin cost and will produce a
 * number shaped exactly like an answer. A reader who picked their own model must
 * not be able to silently degrade this into recall.
 */
export async function researchValuation(opts: {
  apiKey: string;
  models?: string[];
  property: {
    description: string;
    /** Only when the owner ticked the box. Absent is the default. */
    address?: string | null;
    currency: string;
    /**
     * Floor area, so a per-square-metre rate can be multiplied out HERE.
     *
     * IT IS ALSO IN THE PROMPT, inside `description`, and cannot sensibly be
     * removed — "a 70 m² flat in a mid-sized German city" is how a model finds
     * a comparable at all. So the model can still multiply, and `looksMultipliedOut` detects it
     * rather than the prompt being trusted to prevent it. An earlier version of
     * this comment claimed the area was withheld; it never was.
     */
    areaSqm?: number | null;
    history: string;
    profileBrief: string;
  };
}) {
  const base = opts.models?.length ? opts.models : DEFAULT_MODELS.categorise;
  const models = base.map((m) => (m.includes(":online") ? m : `${m}:online`));

  const schema = {
    name: "property_valuation",
    schema: {
      type: "object",
      additionalProperties: false,
      required: [
        "value", "low", "high", "ratePerSqm", "ratePerSqmLow", "ratePerSqmHigh",
        "asOf", "confidence", "basis", "url",
      ],
      properties: {
        value: { type: ["number", "null"] },
        low: { type: ["number", "null"] },
        high: { type: ["number", "null"] },
        ratePerSqm: {
          type: ["number", "null"],
          description: "Per square metre, as the source states it. The app multiplies.",
        },
        ratePerSqmLow: { type: ["number", "null"] },
        ratePerSqmHigh: { type: ["number", "null"] },
        asOf: { type: ["string", "null"], description: "YYYY-MM-DD" },
        confidence: { type: "string", enum: ["high", "medium", "low"] },
        basis: { type: "string" },
        url: { type: ["string", "null"] },
      },
    },
  };

  const user = [
    `Property: ${opts.property.description}`,
    opts.property.address
      ? `Address: ${opts.property.address}`
      : "No address has been given. Estimate for the area and property type only.",
    `Report the figure in ${opts.property.currency}.`,
    "",
    opts.property.history,
    "",
    `About the owner: ${opts.property.profileBrief}`,
  ].join("\n");

  const r = await chatJson<ValuationProposal>({
    apiKey: opts.apiKey, models, system: VALUATION_SYSTEM, user, schema,
    temperature: 0, maxTokens: 1200,
  });

  /* THE MULTIPLICATION HAPPENS HERE, over the rate the model reported and the
     area the app already holds. A rate reported alongside a total is not a
     conflict to resolve — the rate wins, because it is the figure whose
     provenance the basis can carry and the total is the one the model would have
     had to compute. */
  const area = opts.property.areaSqm ?? null;
  const fromRate = valuationFromRate({
    ratePerSqm: r.data.ratePerSqm,
    ratePerSqmLow: r.data.ratePerSqmLow,
    ratePerSqmHigh: r.data.ratePerSqmHigh,
    areaSqm: area,
  });

  const rateDropped = [...(fromRate?.dropped ?? [])];

  /* A RATE WITH NOWHERE TO PUT IT IS A GAP IN THE DATA, AND IS SAID SO. Without
     a floor area recorded there is no multiplication to do, so the model's own
     `value` survives — which is the arithmetic this whole change exists to stop.
     It is kept rather than discarded, because it may be the only answer there
     is; what must not happen is it passing silently. */
  if (!fromRate && r.data.ratePerSqm !== null && area === null) {
    rateDropped.push(
      "a per-square-metre rate was reported but no floor area is recorded for this "
      + "property, so the figure below is the model's own multiplication rather than "
      + "one this app computed. Record the area and ask again.",
    );
  }

  /* AND THE PATH BACK TO THE ORIGINAL DEFECT, detected rather than forbidden.
     See `looksMultipliedOut`: the area is in the prompt and has to be, so the
     model can always multiply, and only a check can notice that it did. */
  if (!fromRate) {
    const implied = looksMultipliedOut(r.data.value, area);
    if (implied !== null) {
      rateDropped.push(
        `the figure divides by the floor area to exactly ${implied} per m², so it is the `
        + "model's own multiplication rather than a total any source published. Kept, "
        + "because it may still be right, but its provenance is arithmetic and not a quote.",
      );
    }
  }

  return {
    proposal: fromRate
      ? { ...r.data, value: fromRate.value, low: fromRate.low, high: fromRate.high }
      : r.data,
    /** What the multiplication refused or noticed, for the caller to show. */
    rateDropped,
    model: r.model,
    promptTokens: r.promptTokens,
    completionTokens: r.completionTokens,
    costUsd: r.costUsd,
  };
}

/* --- #47 ---------------------------------------------------------------------
   WHAT A SECURITY IS FOR ONE COUNTRY'S TAX, researched rather than recalled
   (ADR-0031, ADR-0036). A classification can decide a partial exemption, so a
   wrong one moves a tax figure; the model's answer is therefore only a PROPOSAL,
   stored unconfirmed with the document it cites, and counts for nothing until the
   reader confirms it. Search is appended, never configured, as `researchTerms`
   argues: a fund type from recall is a plausible guess shaped like a fact.

   THIS TASK KNOWS NO COUNTRY. The values and what each means are the
   jurisdiction pack's (`FormsPack.classifications`, `classificationBrief`); the
   task carries only what holds for any of them: read a document, cite it, and
   leave out what was not read. It used to carry Germany's statute and its own
   copy of the values, so a value added to the pack was one no model could
   propose.
--------------------------------------------------------------------------- */

const CLASSIFICATION_SYSTEM = (brief: string) => `You classify securities for a country's tax by reading each one's own documents.

${brief}

Rules that matter more than completeness:
- citation is an https link to the page or document you read. If you read nothing about an ISIN, leave it out of the answer. Leaving one out is a good outcome; a guess is not.
- basis is one sentence naming what the document said.`;

export type ClassificationProposal = { isin: string; value: string; citation: string; basis: string };

export async function researchClassifications(opts: {
  apiKey: string;
  models?: string[];
  /** What each value means, from the jurisdiction pack. */
  brief: string;
  /** The values the pack declares; the model may answer nothing else. */
  values: string[];
  securities: Array<{ isin: string; name: string }>;
}) {
  const base = opts.models?.length ? opts.models : DEFAULT_MODELS.categorise;
  const models = base.map((m) => (m.includes(":online") ? m : `${m}:online`));
  const schema = {
    name: "classifications",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["classifications"],
      properties: {
        classifications: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["isin", "value", "citation", "basis"],
            properties: {
              isin: { type: "string", description: "Exactly as given in the input" },
              value: { type: "string", enum: opts.values },
              citation: { type: "string" },
              basis: { type: "string" },
            },
          },
        },
      },
    },
  };
  const user = ["Securities to classify:", ...opts.securities.map((s) => `- ${s.isin} (${s.name})`)].join("\n");
  /* ONE BATCH PER CALL, and the caller batches (`CLASSIFICATION_BATCH` in
     src/services/tax-classification.ts). 2,500 tokens for every security at once
     went entirely on a reasoning model's thinking and returned no answer; 8,000
     is what the other batched tasks here give a batch. */
  const r = await chatJson<{ classifications: ClassificationProposal[] }>({
    apiKey: opts.apiKey, models, system: CLASSIFICATION_SYSTEM(opts.brief), user, schema, temperature: 0, maxTokens: 8000,
  });
  return {
    classifications: r.data.classifications ?? [],
    model: r.model,
    promptTokens: r.promptTokens,
    completionTokens: r.completionTokens,
    costUsd: r.costUsd,
  };
}
/* --- end #47 --- */
