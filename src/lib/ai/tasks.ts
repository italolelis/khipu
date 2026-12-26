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
