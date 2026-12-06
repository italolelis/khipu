import { looksMultipliedOut, valuationFromRate } from "@/lib/ai/valuation-rate";
import { chatJson, DEFAULT_MODELS } from "./client";
import { BUCKET_ENUM } from "@/lib/buckets";
import type { Bucket } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   AI tasks.

   THE CONSTRAINT THAT MATTERS: the model PROPOSES; it never assigns.

   If an LLM classified each transaction directly, the aggregates would stop
   being reproducible — the same import could yield different numbers on
   different days, and you could never audit why a month moved. Instead it
   proposes deterministic patterns which a human approves once; from then on a
   plain string match does the work, identically, forever. Same intelligence,
   auditable result, and the marginal cost falls to zero as the ruleset matures.

   STRUCTURE IS PROPOSABLE FOR THE SAME REASON. `proposeStructure` suggests a
   Subcategory under an existing Parent category, or a new Parent category over
   Categories that already exist. No Transaction changes Category, so nothing
   about reproducibility moves. The one thing a grouping CAN change is a Bucket,
   because a Subcategory inherits its parent's — and that would restate the
   savings rate and the emergency runway backwards through every month. So the
   model is not asked for a Bucket at all, and a grouping whose named children
   do not already share one is dropped before the reader sees it. A proposal
   that cannot change a Bucket cannot restate a month. AGENTS.md §
   Non-negotiables states both halves; `validate.ts` § "Structure the model
   proposed" has the whole argument.

   PRIVACY, task by task — the guarantee is NOT uniform, so it is stated per task
   rather than as one blanket claim:
     proposeRules     merchant strings only. No amounts, balances, IBANs,
                      account names or dates.
     proposeStructure category names, plus the same merchant strings. Still no
                      amounts, balances, IBANs, account names or dates.
   THE TWO ANALYSIS PROMPTS ARE NOT BUILT HERE ANY MORE. Advice and the holdings
   review are one call in `lib/ai/advice.ts`, and the allocation table it sends
   is `lib/ai/portfolio-brief.ts` — which Settings previews verbatim. What is
   left in this file writes to the reader's data rather than narrating it.
--------------------------------------------------------------------------- */

export type RuleProposal = {
  pattern: string;
  category: string;
  bucket: Bucket;
  confidence: "high" | "medium" | "low";
  reasoning: string;
  matches: string[];
};

/* ---------------------------------------------------------------------------
   THE PATTERN IS TWO FIELDS ON THE WIRE, AND KHIPU WRITES THE STRING.

   It was one free-text field, described as "a /regex/i or plain substring", and
   the JSON was always valid while the CONTENT varied by model. Measured on real
   merchants: Gemini wrote `/REWE/i`; OpenAI and DeepSeek wrote `(?i)REWE` or a
   bare `APOTHEKE|Apotheke`. `(?i)` is not JavaScript and fails to compile; a
   bare alternation has no slashes, so `rules.ts` reads it as a literal
   SUBSTRING — the text "APOTHEKE|Apotheke" — and it matches nothing. Every one
   was blocked by the validator, so whole model families scored zero usable
   rules for a reason that had nothing to do with recognising a merchant.

   So the model says WHICH KIND of pattern and gives the body, and
   `patternFrom` produces the one syntax `rules.ts` reads. The schema cannot
   check regex syntax, so the validator stays the last word on whether it
   compiles and what it matches.
--------------------------------------------------------------------------- */
type WireRuleProposal = Omit<RuleProposal, "pattern"> & {
  kind: "contains" | "regex";
  value: string;
};

function ruleSchema(labels: string[]) {
  return {
    name: "rule_proposals",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["proposals"],
      properties: {
        proposals: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["kind", "value", "category", "bucket", "confidence", "reasoning", "matches"],
            properties: {
              kind: {
                type: "string", enum: ["contains", "regex"],
                description: "contains: a literal substring. regex: a regular expression. Both always match case-insensitively",
              },
              value: {
                type: "string",
                description: "The substring, or the regex BODY in JavaScript syntax: no surrounding slashes, no flags, no (?i)",
              },
              category: { type: "string" },
              bucket: { type: "string", enum: BUCKET_ENUM },
              confidence: { type: "string", enum: ["high", "medium", "low"] },
              reasoning: { type: "string", description: "One short sentence" },
              matches: {
                type: "array",
                // An enum, so a covered merchant is one that was asked about.
                items: { type: "string", enum: labels },
                description: "Which input merchants this covers",
              },
            },
          },
        },
      },
    },
  };
}

/** A leading inline flag group: `(?i)`, `(?iu)`. Matching is always
 *  case-insensitive, so it is redundant — and not JavaScript, so it is fatal. */
const INLINE_FLAGS = /^\(\?[a-z]+\)/i;

/**
 * The stored pattern for a proposal, in the syntax `rules.ts` reads: `/body/i`
 * for a regex, the bare text for a substring.
 *
 * A SUBSTRING THAT STARTS WITH A SLASH IS ESCAPED INTO A REGEX, because
 * `rules.ts` reads any leading `/` with a later `/` as a regex delimiter and the
 * literal would be compiled as one.
 */
export function patternFrom(kind: "contains" | "regex", value: string): string {
  const v = value.trim();
  if (kind === "contains") {
    if (!v.startsWith("/")) return v;
    return `/${v.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}/i`;
  }
  // Forgiven rather than refused: a model that wrapped the body anyway, or
  // added the flag it was told not to, still meant the same expression.
  let body = v;
  const wrapped = /^\/(.*)\/[a-z]*$/s.exec(body);
  if (wrapped) body = wrapped[1]!;
  body = body.replace(INLINE_FLAGS, "");
  return `/${body}/i`;
}

const CATEGORISE_SYSTEM = `You classify bank transaction merchant strings for a personal finance app.

Return PATTERNS that generalise, not one rule per string. A good pattern matches
a merchant across all its variants; a bad one matches an order id that never recurs.
Use kind "contains" when one substring covers every variant; use kind "regex" only
when it does not. Matching is always case-insensitive.

Buckets:
- fixed    contractual, cannot stop next month: rent, loans, leases, utilities, telecom,
           broadcast fee, insurance, childcare, transit season tickets, account fees
- invest   builds net worth: broker savings plans, pension contributions, child savings,
           transfers into a savings pot, PRINCIPAL payments on an asset purchase
- variable discretionary: groceries, dining, travel, shopping, subscriptions, leisure,
           health, ad-hoc transport, transfers to a partner
- income   money coming IN, never out: salary, freelance fees, dividends and interest
           paid to a bank account, rent received, refunds of tax, benefits

Rules:
- Prefer existing category names when one fits; only invent a name when nothing does.
- Groceries are "variable", not "fixed" — unavoidable in principle, elastic in practice.
- Strip order ids, long digit runs and store numbers out of patterns.
- If a merchant is ambiguous, say so with confidence "low" rather than guessing confidently.
- Do not propose a rule for a merchant you do not recognise. Omitting it is correct.
- Use "income" ONLY for money arriving. A payment TO an insurer is "fixed"; a payout
  FROM one is "income". Getting this backwards moves the amount to the wrong side of
  the cashflow entirely, so prefer "low" confidence over a guess.
- Merchant strings may be in any language. Match what is there; do not assume a country.`;

/**
 * Merchants per request.
 *
 * One proposal costs roughly 120 output tokens, so a long tail can easily blow
 * past any single response limit — and a truncated response is a total loss,
 * not a partial one. Batching bounds the output per call and means a failure
 * costs one chunk rather than the whole run.
 */
const BATCH = 35;

export async function proposeRules(opts: {
  apiKey: string;
  models?: string[];
  merchants: Array<{ label: string; count: number }>;
  existingCategories: Array<{ name: string; bucket: string }>;
}) {
  const models = opts.models?.length ? opts.models : DEFAULT_MODELS.categorise;
  const cats = opts.existingCategories.map((c) => `- ${c.name} [${c.bucket}]`).join("\n") || "(none yet)";

  const batches: Array<typeof opts.merchants> = [];
  for (let i = 0; i < opts.merchants.length; i += BATCH) {
    batches.push(opts.merchants.slice(i, i + BATCH));
  }

  const all: RuleProposal[] = [];
  const seen = new Set<string>();
  let model = models[0]!, promptTokens = 0, completionTokens = 0, costUsd = 0;
  const failures: string[] = [];

  for (const batch of batches) {
    const user = [
      "Existing categories (reuse where they fit):", cats, "",
      "Uncategorised merchant strings, with how many times each appears:",
      batch.map((m) => `- ${m.label} (${m.count}×)`).join("\n"),
    ].join("\n");

    try {
      const r = await chatJson<{ proposals: WireRuleProposal[] }>({
        apiKey: opts.apiKey, models, system: CATEGORISE_SYSTEM, user,
        schema: ruleSchema(batch.map((m) => m.label)), temperature: 0, maxTokens: 8000,
      });
      model = r.model;
      promptTokens += r.promptTokens; completionTokens += r.completionTokens; costUsd += r.costUsd;
      // De-duplicate: separate batches often converge on the same pattern.
      for (const { kind, value, ...rest } of r.data.proposals) {
        if (!value.trim()) continue;
        const p: RuleProposal = { ...rest, pattern: patternFrom(kind, value) };
        const k = p.pattern.toLowerCase();
        if (!seen.has(k)) { seen.add(k); all.push(p); }
      }
    } catch (e) {
      // One bad chunk must not lose the others.
      failures.push(e instanceof Error ? e.message : String(e));
    }
  }

  if (!all.length) {
    throw new Error(failures[0] ?? "The model returned no usable proposals.");
  }
  return {
    data: { proposals: all }, model, promptTokens, completionTokens, costUsd,
    generationId: null,
    warnings: failures.length ? [`${failures.length} of ${batches.length} batches failed: ${failures[0]}`] : [],
  };
}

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
   Suggest a category for merchants, choosing only from the ones that exist.

   THE OTHER HALF OF proposeRules. That one writes regexes and invents category
   names, which is right when you are building the ruleset and wrong when you
   just want the fifty stragglers filed. This one picks from a fixed list and
   returns nothing else: no patterns, no new categories, no buckets.

   Constraining the model to an ENUM of existing names rather than asking it
   nicely. A free-text category would be matched back by string comparison,
   and "Groceries & drugstore" would come back as "Groceries" — close enough
   to look right in the response and no match at all in the database.
--------------------------------------------------------------------------- */

export type CategoryAssignment = {
  merchant: string;
  category: string;
  confidence: "high" | "medium" | "low";
  reasoning: string;
};

const ASSIGN_SYSTEM = `You file bank transactions into categories that ALREADY EXIST.

You are given a list of category names and a list of merchant strings. For each merchant,
pick the single best-fitting category from the list.

Rules:
- Use ONLY the category names given. Never invent one, never adjust the wording.
- If nothing in the list is a reasonable fit, OMIT that merchant entirely. A wrong
  category is worse than none: it lands in someone's spending report as a fact.
- Confidence "high" only when the merchant is unambiguous on its own. A payment to a
  person, a bare reference number, or a marketplace that sells everything is "low".
- reasoning: one short clause, and say what in the merchant string decided it.`;

export async function assignCategories(opts: {
  apiKey: string;
  models?: string[];
  merchants: Array<{ label: string; count: number; sample?: string }>;
  categories: Array<{ name: string; bucket: string }>;
}) {
  const models = opts.models?.length ? opts.models : DEFAULT_MODELS.categorise;
  const names = opts.categories.map((c) => c.name);

  const schemaFor = (labels: string[]) => ({
    name: "category_assignments",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["assignments"],
      properties: {
        assignments: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["merchant", "category", "confidence", "reasoning"],
            properties: {
              /* AN ENUM OF THIS BATCH'S MERCHANTS, for the reason the category is
                 one. It was "exactly as given in the input", and a model read
                 `- bunq (332×)` and answered "bunq (332×)": valid JSON that the
                 caller's exact lookup cannot find, so every answer that model
                 gave was dropped without a word. */
              merchant: { type: "string", enum: labels },
              // The enum is the guardrail. Asking for "one of these names" in
              // prose gets near-misses that match nothing in the database.
              category: { type: "string", enum: names },
              confidence: { type: "string", enum: ["high", "medium", "low"] },
              reasoning: { type: "string" },
            },
          },
        },
      },
    },
  });

  const batches: Array<typeof opts.merchants> = [];
  for (let i = 0; i < opts.merchants.length; i += BATCH) {
    batches.push(opts.merchants.slice(i, i + BATCH));
  }

  const all: CategoryAssignment[] = [];
  const seen = new Set<string>();
  let model = models[0]!, promptTokens = 0, completionTokens = 0, costUsd = 0;
  const failures: string[] = [];

  for (const batch of batches) {
    const user = [
      "Categories to choose from:",
      opts.categories.map((c) => `- ${c.name} [${c.bucket}]`).join("\n"),
      "",
      "Merchants to file, with how often each appears:",
      batch.map((m) => `- ${m.label} (${m.count}×)${m.sample ? ` e.g. ${m.sample}` : ""}`).join("\n"),
    ].join("\n");

    try {
      const r = await chatJson<{ assignments: CategoryAssignment[] }>({
        apiKey: opts.apiKey, models, system: ASSIGN_SYSTEM, user,
        schema: schemaFor(batch.map((m) => m.label)), temperature: 0, maxTokens: 8000,
      });
      model = r.model;
      promptTokens += r.promptTokens; completionTokens += r.completionTokens; costUsd += r.costUsd;
      for (const a of r.data.assignments) {
        // Belt and braces over the enum: a model that ignores the schema must
        // not put an unknown name in front of the user as if it were real.
        if (!names.includes(a.category)) continue;
        if (!batch.some((m) => m.label === a.merchant)) continue;
        const k = a.merchant.toLowerCase();
        if (!seen.has(k)) { seen.add(k); all.push(a); }
      }
    } catch (e) {
      failures.push(e instanceof Error ? e.message : String(e));
    }
  }

  if (!all.length && failures.length) throw new Error(failures[0]);
  return {
    data: { assignments: all }, model, promptTokens, completionTokens, costUsd,
    warnings: failures.length ? [`${failures.length} batch(es) failed: ${failures[0]}`] : [],
  };
}

/* ---------------------------------------------------------------------------
   Structure: a Subcategory under an existing Parent category, or a new Parent
   category over Categories that already exist.

   THERE IS NO BUCKET FIELD IN THE SCHEMA BELOW, AND THAT IS THE DESIGN. Every
   other proposal in this file carries the model's answer for `bucket`; this one
   must not, because a Subcategory inherits its parent's Bucket and a Bucket the
   model chose would therefore change what past Transactions count as. A new
   Parent category's Bucket is DERIVED, in TypeScript, from the Categories it
   names — they have to already share one or the proposal is dropped. Same
   doctrine as the rest of the app: arithmetic and classification are not a
   model's job, judgement is.

   ONE CALL, NOT BATCHED. Rules and assignments are batched because the input is
   a long merchant tail and a truncated response loses everything; structure is
   a judgement about the WHOLE category list at once, and splitting it would ask
   the model to group things while hiding half of what it might group them with.
   The list is tens of names, not thousands.

   IT SEES THE UNCATEGORISED TAIL TOO, because half of what makes a Subcategory
   worth having is spend that has nowhere good to go. Merchant strings only —
   the same guarantee `proposeRules` makes, and for the same reason.
--------------------------------------------------------------------------- */

export type StructureProposal = {
  /** An existing Parent category by name, or a new one to create. */
  parent: string;
  /** Subcategory names: Categories that exist and would move, or new ones. */
  children: string[];
  confidence: "high" | "medium" | "low";
  reasoning: string;
};

const STRUCTURE_SCHEMA = {
  name: "structure_proposals",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["proposals"],
    properties: {
      proposals: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["parent", "children", "confidence", "reasoning"],
          properties: {
            parent: {
              type: "string",
              description: "The parent category: an existing name, or a new one to create",
            },
            children: {
              type: "array", items: { type: "string" },
              description: "Category names to file under it, existing or new",
            },
            confidence: { type: "string", enum: ["high", "medium", "low"] },
            reasoning: { type: "string", description: "One short sentence" },
          },
        },
      },
    },
  },
};

const STRUCTURE_SYSTEM = `You suggest STRUCTURE for a personal finance app's category list.

Categories nest exactly one level: a parent category, with subcategories under it.
Never deeper. You may propose:
- a new subcategory under a category that already exists, or
- a new parent category, naming the existing categories that would move under it.

Every category belongs to one bucket — fixed, invest, variable or income — and a
subcategory always takes its parent's bucket.

Rules:
- ONLY group categories that are already in the SAME bucket. A grouping that mixes
  buckets changes what past transactions count as, and it will be discarded.
- Do not name a bucket. It is not yours to choose: a new parent's bucket comes from
  the categories you put under it, so a new parent must name at least one that exists.
- Write existing category names EXACTLY as they are given. A near-miss matches nothing.
- Propose a grouping only where the reader would recognise it as one thing. Three
  categories that happen to be alphabetically adjacent are not a group.
- A short list of good groupings beats a complete rearrangement. Return an empty list
  rather than inventing structure that is not there.
- confidence "high" only when the grouping is obvious from the names alone.
- Names may be in any language. Match what is there; do not assume a country.`;

export async function proposeStructure(opts: {
  apiKey: string;
  models?: string[];
  /** Every Category, with its bucket and its parent's name where it has one. */
  categories: Array<{ name: string; bucket: string; parent: string | null }>;
  /** The uncategorised tail: merchant strings and counts, nothing else. */
  merchants: Array<{ label: string; count: number }>;
}) {
  const models = opts.models?.length ? opts.models : DEFAULT_MODELS.categorise;

  const user = [
    "The category list, as it stands:",
    opts.categories
      .map((c) => `- ${c.name} [${c.bucket}]${c.parent ? ` (under ${c.parent})` : ""}`)
      .join("\n") || "(none yet)",
    "",
    opts.merchants.length
      ? [
          "Merchant strings that are still unfiled, with how often each appears — a",
          "subcategory may be worth suggesting for a group of these:",
          opts.merchants.map((m) => `- ${m.label} (${m.count}×)`).join("\n"),
        ].join("\n")
      : "Nothing is unfiled.",
  ].join("\n");

  const r = await chatJson<{ proposals: StructureProposal[] }>({
    apiKey: opts.apiKey, models, system: STRUCTURE_SYSTEM, user,
    schema: STRUCTURE_SCHEMA, temperature: 0, maxTokens: 4000,
  });

  return {
    data: { proposals: r.data.proposals ?? [] },
    model: r.model, promptTokens: r.promptTokens,
    completionTokens: r.completionTokens, costUsd: r.costUsd,
    warnings: [] as string[],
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
   WHAT TYPE OF INVESTMENT FUND A SECURITY IS, researched rather than recalled
   (ADR-0031, ADR-0036). The type decides a German fund's partial exemption, so a
   wrong one moves a tax figure; the model's answer is therefore only a PROPOSAL,
   stored unconfirmed with the document it cites, and counts for nothing until the
   reader confirms it. Search is appended, never configured, as `researchTerms`
   argues: a fund type from recall is a plausible guess shaped like a fact.
--------------------------------------------------------------------------- */

const FUND_TYPE_SYSTEM = `You classify securities for the German Investment Tax Act (InvStG) by reading each one's own documents.

For each ISIN, return exactly one value:
- EQUITY_FUND: an investment fund whose terms commit it to hold more than 50% of its assets in equities continuously (Aktienfonds, §2 Abs. 6 InvStG).
- MIXED_FUND: an investment fund whose terms commit it to at least 25% in equities continuously (Mischfonds, §2 Abs. 7 InvStG).
- REAL_ESTATE_FUND: more than 50% in real estate under its terms, investing mainly in Germany (Immobilienfonds, §2 Abs. 9 Satz 1).
- FOREIGN_REAL_ESTATE_FUND: more than 50% in foreign real estate under its terms (Auslands-Immobilienfonds, §2 Abs. 9 Satz 2).
- OTHER_FUND: an investment fund that is none of the above, such as a bond fund.
- SHARE: a share in a company (an Aktie), including a REIT's share, that is not an investment fund.
- NOT_A_FUND: a bond, or anything else that is neither an investment fund nor a share.

Rules that matter more than completeness:
- Decide from the fund's terms, prospectus, KID or factsheet, or the issuer's tax information. An index name alone is not evidence of an equity quota.
- citation is an https link to the page or document you read. If you read nothing about an ISIN, leave it out of the answer. Leaving one out is a good outcome; a guess is not.
- basis is one sentence naming what the document said.`;

export type FundTypeProposal = { isin: string; value: string; citation: string; basis: string };

export async function researchFundTypes(opts: {
  apiKey: string;
  models?: string[];
  securities: Array<{ isin: string; name: string }>;
}) {
  const base = opts.models?.length ? opts.models : DEFAULT_MODELS.categorise;
  const models = base.map((m) => (m.includes(":online") ? m : `${m}:online`));
  const schema = {
    name: "fund_types",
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
              value: {
                type: "string",
                enum: ["EQUITY_FUND", "MIXED_FUND", "REAL_ESTATE_FUND", "FOREIGN_REAL_ESTATE_FUND", "OTHER_FUND", "SHARE", "NOT_A_FUND"],
              },
              citation: { type: "string" },
              basis: { type: "string" },
            },
          },
        },
      },
    },
  };
  const user = ["Securities to classify:", ...opts.securities.map((s) => `- ${s.isin} (${s.name})`)].join("\n");
  const r = await chatJson<{ classifications: FundTypeProposal[] }>({
    apiKey: opts.apiKey, models, system: FUND_TYPE_SYSTEM, user, schema, temperature: 0, maxTokens: 2500,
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
