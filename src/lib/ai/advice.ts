import { createHash } from "node:crypto";
import { chatJson, DEFAULT_MODELS } from "./client";
import { getAiConfig, recordCall } from "./config";
import { recordHealthScore } from "@/lib/health-score-read";
import { computeOverview, type SignalReport } from "@/lib/signals";
import { portfolioShape, portfolioSnapshot } from "./portfolio-brief";
import { analysePortfolio } from "@/lib/portfolio";
import { getFinanceData } from "@/db/queries";
import { getProfile, profileBrief } from "@/lib/profile";
import { getCredentials, hasCredentials } from "@/lib/sources/credentials";
import { validateFinding, type Verdict } from "./validate";
import type { Scope } from "@/lib/scope";
import { portfolioHoldings } from "@/lib/selectors";
import { money } from "@/lib/format";
import { ownTransfersNote } from "@/lib/own-transfers";

/* ---------------------------------------------------------------------------
   Advice: the model's layer on top of the deterministic signals.

   THE DIVISION OF LABOUR, because getting it wrong is how these features go
   bad:

     THE CODE decides what is true and what it is worth. Every figure — idle
     cash, forgone yield, concentration, the tax allowance gap — is computed
     and carries its own provenance.

     THE MODEL decides what matters, in what order, and how to say it. That is
     genuinely hard and genuinely not arithmetic: it needs to know that an
     emergency fund comes before an allowance optimisation, that two findings
     are really one problem, and that "rebalance" and "stop buying more of it"
     are the same instruction with very different friction.

   The model may not invent a figure and may not do sums. It is handed finished
   numbers and asked to reason about them.

   WHY THIS IS CACHED. Generating on page load would be slow and would bill the
   user for every glance. Generating on a timer would reproduce identical advice
   from unchanged data. So it is keyed to a hash of the signals: regenerated
   when a sync actually changes something, served instantly otherwise, and
   always stamped with when it was produced.
--------------------------------------------------------------------------- */

export type AdviceAction = {
  title: string;
  /** Why this, and why now rather than later. */
  why: string;
  /** What to actually do. Concrete enough to follow without further research. */
  how: string;
  /** Quantified where the signals allow it, e.g. "about EUR 2,460 a year". */
  impact: string;
  effort: "minutes" | "an hour" | "a project";
  horizon: "now" | "this month" | "this quarter" | "this year";
  /** Ids of the deterministic signals this rests on. */
  signals: string[];
};

/**
 * One portfolio observation.
 *
 * NOTE WHAT THIS DOES NOT CONTAIN: an allocation, a weight, a gain, a yield.
 * Every number in the review comes from `analysePortfolio` and
 * `analyseDividends`, computed in TypeScript and handed over as a finished
 * table. The model reads the table; it never produces it. A hallucinated 4%
 * is indistinguishable from a real one on screen.
 */
export type Finding = {
  title: string;
  severity: "critical" | "notable" | "minor" | "healthy";
  /** What is true, stated flatly. */
  observation: string;
  /** Why it matters for this portfolio specifically. */
  implication: string;
  /** What could be done — structural, never a security to buy. */
  suggestion: string;
  basedOn: string[];
};

export type PortfolioReview = {
  /** Empty when no holdings were sent. The view reads that as "no section". */
  assessment: string;
  findings: Finding[];
  /** Gaps in the DATA rather than in the portfolio. */
  dataGaps: string[];
};

export type Advice = {
  /** One sentence on the state of things. Read first, so it must earn the line. */
  headline: string;
  actions: AdviceAction[];
  /** Things the deterministic signals cannot see. Often the most valuable part. */
  watchOut: string[];
  /**
   * The holdings review, folded into this call rather than billed as a second.
   *
   * IT WAS ITS OWN `Assist` ON `/portfolio` AND ITS OWN MODEL LANE. Two
   * surfaces, two prompts, two bills, and the second had no cache at all — every
   * press of "Review" paid again for an unchanged portfolio. Folding it here
   * buys the inputs-hash cache for free and puts one ranked answer in one place.
   *
   * OPTIONAL ON THE TYPE, REQUIRED IN THE SCHEMA. New calls always carry it;
   * rows already in the `advice` table were written before it existed, and they
   * are parsed with this same type until the next sync regenerates them.
   */
  portfolio?: PortfolioReview;
};

export type CachedAdvice = {
  /**
   * One per portfolio finding, in order. Stored with the payload rather than
   * recomputed on read: the check is against the prompt that was SENT, and that
   * text is gone by the time anybody reads the row back.
   */
  verdicts?: Verdict[];
  advice: Advice;
  generatedAt: number;
  model: string | null;
  costUsd: number | null;
  /** True when the underlying figures have moved since this was written. */
  stale: boolean;
};

const SCOPE = "overview";

const ADVICE_SCHEMA = {
  name: "advice",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["headline", "actions", "watchOut", "portfolio"],
    properties: {
      headline: {
        type: "string",
        description: "One sentence on where this person stands. No greeting, no filler.",
      },
      actions: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["title", "why", "how", "impact", "effort", "horizon", "signals"],
          properties: {
            title: { type: "string", description: "Imperative and specific. Under ten words." },
            why: { type: "string", description: "Why this matters and why now. Two sentences at most." },
            how: { type: "string", description: "What to actually do, concretely." },
            impact: { type: "string", description: "Quote the figure supplied. Never compute a new one." },
            effort: { type: "string", enum: ["minutes", "an hour", "a project"] },
            horizon: { type: "string", enum: ["now", "this month", "this quarter", "this year"] },
            signals: { type: "array", items: { type: "string" } },
          },
        },
      },
      watchOut: {
        type: "array", items: { type: "string" },
        description: "Risks or connections the computed signals cannot see. Empty if none.",
      },
      /* REQUIRED, NOT OPTIONAL, AND THAT IS THE SCHEMA'S RULE RATHER THAN A
         CHOICE: `strict: true` refuses a property that is not in `required`, so
         "absent when there are no holdings" is not expressible. The empty case
         is therefore an empty assessment and empty arrays, said in the system
         prompt, and the view treats an empty assessment as no section. */
      portfolio: {
        type: "object",
        additionalProperties: false,
        required: ["assessment", "findings", "dataGaps"],
        properties: {
          assessment: {
            type: "string",
            description: "Two or three sentences on what this portfolio is. Empty string if no holdings were supplied.",
          },
          findings: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["title", "severity", "observation", "implication", "suggestion", "basedOn"],
              properties: {
                title: { type: "string" },
                severity: { type: "string", enum: ["critical", "notable", "minor", "healthy"] },
                observation: { type: "string", description: "What is true, stated flatly." },
                implication: { type: "string", description: "Why it matters for THIS portfolio." },
                suggestion: { type: "string", description: "Structural. Never a security to buy." },
                basedOn: {
                  type: "array", items: { type: "string" },
                  description: "The figures from the table this rests on.",
                },
              },
            },
          },
          dataGaps: {
            type: "array", items: { type: "string" },
            description: "Gaps in the DATA rather than in the portfolio. Empty if none.",
          },
        },
      },
    },
  },
};

const SYSTEM = `You turn a set of already-computed financial findings into a short, ordered
plan for one person.

EVERY NUMBER YOU NEED IS GIVEN TO YOU. Quote the figures supplied; never calculate a new
one, never estimate. If you want a number that is not there, say what is missing instead.

Your job is judgement, not arithmetic:

- ORDER. Sequence matters more than completeness. An emergency buffer comes before an
  allowance optimisation; a data problem that makes other figures untrustworthy comes
  before acting on those figures.
- MERGE. Two findings are often one problem. Say it once.
- OMIT. Four actions someone will actually do beats nine they will not. Leave out
  anything that is technically true and practically irrelevant at this size — but say so
  in watchOut rather than dropping it silently, with the reason it can wait.
- DO NOT RAISE WITHOUT RESOLVING. Anything you mention in the headline must appear either
  as an action or in watchOut. Naming a problem and then ignoring it is the worst outcome.
- DATA PROBLEMS COME FIRST. A finding marked high or critical severity that makes other
  figures untrustworthy is an action, not a footnote — acting on numbers you have been
  told are unreliable is worse than not acting.
- FRICTION. Prefer the version that is easier to do for the same result — directing the
  next contribution rather than selling, automating a transfer rather than resolving to
  save.
- CONNECT. The most valuable observations are the ones no single finding contains: a
  pattern across domains, a decision that unlocks two others, a thing that will matter in
  six months if untouched.

Tone: direct, specific, and addressed to a capable adult. No encouragement, no hedging
into uselessness, no "consider possibly". If something is a bad idea, say so.

This is analysis, not regulated advice. Never recommend a specific security to buy.

THE PORTFOLIO SECTION IS A SECOND, NARROWER JOB in the same answer. When a PORTFOLIO
table is supplied, also fill \`portfolio\`. Read the finished table and say what it means.
Look, roughly in order of how often it actually matters, at:
- Concentration: single positions, top-3 share, the Herfindahl index.
- Overlap: the same underlying risk bought through different wrappers, and the same ISIN
  held at two brokers. A long list of funds is not diversification.
- Currency: exposure held in currencies other than the reporting currency stated in the
  input. Unhedged foreign exposure is a real risk when spending is in the home currency.
- Home bias, or its opposite — no European or emerging exposure at all.
- Distributing versus accumulating funds, where the tax context makes that matter.
- Cash drag, and dividends left uninvested.
- Whether the dividend income is durable or came from positions since sold.

Hard rules for that section:
- Never name a security, fund or ticker to BUY. Commenting on what is already held is the
  job; recommending a purchase is not.
- Distinguish a gap in the DATA from a gap in the PORTFOLIO, explicitly. Data gaps go in
  \`portfolio.dataGaps\`, never in findings.
- Cost basis reconstructed from a partial export is not a real cost basis. If the input
  says a return figure is unreliable, do not build a finding on it.
- Fewer, better findings. Five real ones beat twelve padded.
- Use "healthy" severity for things that are genuinely fine — a review that only ever
  finds problems is not a review.
- WITH NO PORTFOLIO TABLE SUPPLIED, return an empty assessment and empty arrays. Do not
  write about a portfolio you were not shown.

DO NOT SAY THE SAME THING IN BOTH PLACES. A concentrated position is either an action or
a portfolio finding, whichever is more useful — not both. The actions are what to DO; the
portfolio section is what the holdings ARE.`;

/**
 * Stable fingerprint of the inputs, so unchanged data is never re-billed.
 *
 * THE PORTFOLIO'S SHAPE IS PART OF IT, and neither extreme works. Keyed on the
 * signals alone, a cache would serve a review of last month's allocation for as
 * long as nothing else happened. Keyed on the whole brief — the first version —
 * every price tick re-billed a full call. The shape is the middle: which
 * positions, whether priced, weight to the whole percent.
 */
function hashInputs(report: SignalReport, extra: string): string {
  const shape = JSON.stringify({
    money: report.worthMoney.map((x) => [x.id, Math.round(x.annualValue ?? 0)]),
    attn: report.worthAttention.map((x) => [x.id, x.severity]),
    extra,
  });
  return createHash("sha256").update(shape).digest("hex").slice(0, 16);
}

/**
 * The fingerprint a plan is written with AND checked against. One function.
 *
 * IT WAS TWO, AND THEY DISAGREED. When the portfolio's shape joined the key,
 * it was added where a plan is WRITTEN and not where it is READ — so with any
 * holdings at all the two could never match, and every plan read as "figures
 * have moved" on its very next load. Rethink, reload, and the plan written a
 * moment before said it described a position you no longer hold; a stale plan
 * covers no findings, so every one of them came back underneath it. Found in
 * v0.2.0. `advice-staleness.test.ts` asserts the round trip, because each half
 * was correct about itself and the defect was only that they differed.
 */
async function inputsHashFor(scope: Scope, signals: SignalReport): Promise<string> {
  const p = await getProfile(scope);
  const holdings = portfolioHoldings(await getFinanceData(scope));
  const shape = holdings.length ? portfolioShape(analysePortfolio(holdings)) : "";
  return hashInputs(signals, `${profileBrief(p)}\n${shape}`);
}

/**
 * The savings half of the prompt's surplus line. A WITHHELD RATE IS HANDED OVER AS
 * ITS REASON, never as a number: this printed "saving undefined% (undefined)"
 * whenever the surplus stood and the rate did not, and a model given that reasons
 * from a broken figure or invents one. Exported for its test.
 */
export function savingsClause(
  o: { savingsRate?: number; savingsLabel?: string; savingsWithheld?: string },
): string {
  return o.savingsRate !== undefined
    ? `saving ${o.savingsRate.toFixed(1)}% (${o.savingsLabel})`
    : `savings rate withheld: ${o.savingsWithheld ?? "no income was recorded"}`;
}

/** The brief handed to the model: findings, figures and who this is for. */
async function buildPrompt(scope: Scope): Promise<{ user: string; hash: string }> {
  const o = await computeOverview(scope);
  const p = (await getProfile(scope));
  const c = o.currency;
  const m = (n: number) => money(n, c);

  const position = [
    `POSITION`,
    `  net worth ${m(o.netWorth.net)} — liquid ${m(o.netWorth.liquid)}, ` +
    `investments ${m(o.netWorth.investmentsValue)}, property ${m(o.netWorth.property)}, ` +
    `pensions ${m(o.netWorth.pensions)}, liabilities ${m(o.netWorth.liabilities)}`,
    o.monthlySurplus !== undefined
      ? `  monthly surplus ${m(o.monthlySurplus)}, ${savingsClause(o)}`
      : `  no complete month of cashflow yet`,
    o.ownTransfers ? `  ${ownTransfersNote(o.ownTransfers)} (typical month; in neither the surplus nor the rate)` : ``,
    o.runwayMonths !== undefined
      ? `  emergency runway ${o.runwayMonths.toFixed(1)} months against a ${o.runwayTarget}-month target`
      : ``,
    `  portfolio ${m(o.portfolioValue)}` +
      (o.portfolioReturn !== undefined ? `, ${o.portfolioReturn.toFixed(1)}% ${o.portfolioReturnLabel}` : ``),
    `  dividends projected ${m(o.projectedDividends)} over the next twelve months`,
  ].filter(Boolean).join("\n");

  const fmt = (list: typeof o.signals.worthMoney) =>
    list.map((x) =>
      `  [${x.id}] ${x.title}` +
      (x.annualValue ? ` — WORTH ${m(x.annualValue)} A YEAR` : ` — severity ${x.severity}`) +
      `\n      ${x.detail}` +
      (x.action ? `\n      suggested: ${x.action}` : ``) +
      `\n      rests on: ${x.basedOn.join("; ")}`,
    ).join("\n");

  /* THE TABLE, WHEN THERE IS ONE. `portfolioSnapshot` describes an empty
     portfolio perfectly happily — "0 positions, total EUR 0" — and sending that
     invites a review of nothing. The system prompt's empty-case rule is the
     second half of this; both are needed, because a model handed a heading
     called PORTFOLIO will write about a portfolio. */
  const holdings = portfolioHoldings(await getFinanceData(scope));
  const brief = holdings.length ? await portfolioSnapshot(scope) : "";

  const user = [
    position,
    ``,
    `FINDINGS WITH A MONETARY VALUE (already computed — quote these figures):`,
    fmt(o.signals.worthMoney) || "  none",
    ``,
    `FINDINGS WITHOUT A MONETARY VALUE (risks and data problems):`,
    fmt(o.signals.worthAttention) || "  none",
    ``,
    `ABOUT THIS PERSON`,
    `  ${profileBrief(p)}`,
    ``,
    `TAX CONTEXT`,
    /* The jurisdiction packs left core (#177), the XX fallback with them; this is what
       that fallback told the model, now for every reader. */
    `Khipu holds no tax rules for this person. Say nothing about tax: no allowance, rate, `
      + `deadline or form, however confident you are about their country.`,
    ``,
    ...(brief ? [brief, ``] : [`No securities are held, so there is no portfolio to review.`, ``]),
    `Produce three to five actions. Fewer only if there genuinely is nothing else worth doing.`,
  ].join("\n");

  /* THE SHAPE IS IN THE HASH, NOT THE BRIEF. The brief is what the model reads;
     the shape is what decides whether it needs to read it again. Hashing the
     brief itself put market values in the key, and every price tick re-billed.
     See `portfolio-brief.ts` § portfolioShape, and `inputsHashFor` for why the
     key is computed in exactly one place. */
  return { user, hash: await inputsHashFor(scope, o.signals) };
}

/**
 * Exactly what would be transmitted, for the settings disclosure.
 *
 * THE DISCLOSURE WAS SHOWING A DIFFERENT STRING FROM THE ONE WE SEND, and the
 * fold is what made that undeniable rather than what caused it.
 * `app/ai/actions.ts` § snapshot built a figures brief for the next-best-action
 * surface; this module has always built its own prompt, and the surface that
 * used the other one was dead code nobody could reach. So the settings page
 * promised "exactly what gets sent" above text that was sent nowhere.
 *
 * ONE BUILDER, NOT TWO, which is the rule `/internal/ai/snapshot/route.ts` already
 * states about itself: "having two ways to build that text is exactly the
 * drift the promise above the disclosure must not acquire". It had acquired it.
 * The preview is now the real prompt, hash and all — minus the hash, which is
 * ours rather than the model's.
 */
/** The fingerprint a plan is written with — for the round-trip test. See `inputsHashFor`. */
export async function promptHash(scope: Scope): Promise<string> {
  return (await buildPrompt(scope)).hash;
}

export async function previewAdvicePrompt(scope: Scope): Promise<string> {
  return (await buildPrompt(scope)).user;
}

/**
 * The snapshot's own input hash, WITHOUT building its text. Goal suggestions (khipu-private#292)
 * send `previewAdvicePrompt` to a model and go stale when this moves; the check
 * runs on a page read, so it must not render a prompt to learn nothing changed.
 * It is the very key a plan is written with (`inputsHashFor`), not a second one.
 */
export async function adviceInputsHash(scope: Scope): Promise<string> {
  return inputsHashFor(scope, (await computeOverview(scope)).signals);
}

/**
 * Read cached advice, flagging it when the figures have since moved.
 *
 * BOTH READS ARE ASYNC NOW. khipu-private#143 made the staleness check async when the
 * rollup moved onto the reporting port; the `advice` row was the one read left
 * on `scope.db`, and wip/147-ai-goals is the batch that moved it, onto
 * `scope.store.advice.find` — `src/domain/ai.ts` argues why that table is its
 * own aggregate rather than a row on `settings`.
 */
export async function getCachedAdvice(scope: Scope): Promise<CachedAdvice | null> {
  const row = await scope.store.advice.find(SCOPE);
  if (!row) return null;
  try {
    const o = await computeOverview(scope);
    const current = await inputsHashFor(scope, o.signals);
    /* THE VERDICTS RIDE IN THE PAYLOAD and come back out here. Older rows were
       written before they existed and simply have none, which the optional
       field and the view's own fallback both allow for. */
    const stored = JSON.parse(row.payload) as Advice & { verdicts?: Verdict[] };
    const { verdicts, ...advice } = stored;
    return {
      advice,
      verdicts,
      generatedAt: row.generatedAt,
      model: row.model,
      costUsd: row.costUsd,
      stale: current !== row.inputsHash,
    };
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------------------
   GROUNDING: every action must rest on a finding that actually exists.

   THE NEXT-BEST-ACTION SURFACE HAD A GUARD AND THIS ONE NEVER DID. That surface
   asked the model for a `basedOn` list of figures and string-matched the digits
   against the snapshot — `validate.ts` § citationsTraceTo, still there for the
   portfolio review. It was also dead code: nothing imported its component. So
   the only LLM surface on the home page ran unchecked while the guard sat on
   one nobody could reach.

   THE CHECK IS DIFFERENT HERE BECAUSE THE SHAPE IS BETTER. An `AdviceAction`
   does not quote figures, it names `signals` — the ids of the deterministic
   findings it was built from. That is stronger than digit-matching prose: an id
   either is in the report or it is not, with no substring luck involved. So the
   question is not "did it copy the number correctly" but "is it talking about
   something this app actually found".

   AN UNKNOWN ID IS DROPPED, NOT THE ACTION. The model merging two findings into
   one instruction is the behaviour we want from it, and it sometimes lists a
   plausible id that was never in the report. Dropping the action would throw
   away good advice over a bookkeeping slip; dropping the id keeps the advice and
   stops the Overview crediting a finding that was never made. An action left
   with NO known id is the real failure — it rests on nothing in the report — and
   that one is reported so it can be seen rather than silently trusted.
--------------------------------------------------------------------------- */

export type Grounding = {
  /** Ids the model named that the report does not contain. */
  unknown: string[];
  /** Titles of actions left resting on no known finding at all. */
  ungrounded: string[];
};

export function groundAdvice(advice: Advice, report: SignalReport): {
  advice: Advice; grounding: Grounding;
} {
  const known = new Set(
    [...report.worthMoney, ...report.worthAttention].map((s) => s.id),
  );
  const unknown = new Set<string>();
  const ungrounded: string[] = [];

  const actions = advice.actions.map((a) => {
    const kept = (a.signals ?? []).filter((id) => {
      if (known.has(id)) return true;
      unknown.add(id);
      return false;
    });
    if (!kept.length) ungrounded.push(a.title);
    return { ...a, signals: kept };
  });

  return {
    advice: { ...advice, actions },
    grounding: { unknown: [...unknown], ungrounded },
  };
}

export type GenerateResult =
  | { ok: true; cached: CachedAdvice; regenerated: boolean }
  | { ok: false; message: string };

/**
 * Generate and cache.
 *
 * `force` is what the manual button passes. Without it, unchanged inputs return
 * the cached copy untouched — the common case after a sync that imported
 * nothing new, and the reason this is not billed on every page view.
 */
export async function generateAdvice(scope: Scope, force = false): Promise<GenerateResult> {
  const profile = (await getProfile(scope));
  if (!profile.preferences.aiEnabled) {
    return { ok: false, message: "AI analysis is switched off in your preferences." };
  }
  const creds = await getCredentials(scope, "openrouter");
  if (!creds?.apiKey) return { ok: false, message: "OpenRouter is not connected." };

  const { user, hash } = await buildPrompt(scope);

  const existing = await scope.store.advice.find(SCOPE);
  if (!force && existing?.inputsHash === hash) {
    const cached = await getCachedAdvice(scope);
    if (cached) return { ok: true, cached, regenerated: false };
  }

  try {
    const cfg = await getAiConfig(scope);
    const r = await chatJson<Advice>({
      apiKey: creds.apiKey,
      models: cfg.adviseModels?.length ? cfg.adviseModels : DEFAULT_MODELS.advise,
      system: SYSTEM,
      user,
      schema: ADVICE_SCHEMA,
      temperature: 0.2,
      maxTokens: 6000,
    });
    await recordCall(scope, "advice", r, r.data.actions.length);

    /* GROUNDED BEFORE IT IS STORED, so a bad id cannot outlive the call that
       produced it. The alternative — checking on read — would re-derive the
       same answer on every page load from a payload we already knew was
       wrong. */
    const { advice: grounded } = groundAdvice(r.data, (await computeOverview(scope)).signals);

    /* AND THE PORTFOLIO FINDINGS ARE CHECKED AGAINST WHAT WE SENT, which is the
       guard the standalone review already had and the reason it is kept: a
       review is nothing but numbers, and an invented allocation percentage
       reads exactly like a measured one. `user` is the whole prompt now, so a
       finding citing a figure from the signals rather than the table still
       traces — which is correct, because both were sent. */
    const verdicts = (grounded.portfolio?.findings ?? []).map((f) => validateFinding(f, user));

    const row = {
      scope: SCOPE,
      payload: JSON.stringify({ ...grounded, verdicts }),
      inputsHash: hash,
      model: r.model,
      costUsd: r.costUsd,
      generatedAt: Math.floor(Date.now() / 1000),
    };
    await scope.store.advice.upsert(row);
    // Advice is one of the events that write the score's daily snapshot (ADR-0008).
    await recordHealthScore(scope, "advice");

    return {
      ok: true, regenerated: true,
      cached: {
        advice: grounded, verdicts, generatedAt: row.generatedAt,
        model: r.model, costUsd: r.costUsd, stale: false,
      },
    };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Called after a sync or import.
 *
 * Deliberately synchronous within the sync rather than fired and forgotten: a
 * sync is already a slow, deliberate action the user is waiting on, so folding
 * ten seconds into it is honest. A background job that silently fails would
 * leave advice quietly describing last month.
 *
 * Never throws — a failed regeneration must not fail the import that triggered
 * it, since the import itself succeeded and the data is safely stored.
 */
export async function refreshAdviceAfterSync(scope: Scope): Promise<void> {
  /* THE SCORE FIRST, AND WHETHER OR NOT AI IS ON. Every import and sync lands
     here, and they are the events that change the health score's inputs, so
     this is where its snapshot is written (ADR-0008). Advice is optional; the
     score is not. */
  await recordHealthScore(scope, "sync");
  try {
    const profile = (await getProfile(scope));
    if (!profile.preferences.aiEnabled) return;
    if (!(await hasCredentials(scope, "openrouter"))) return;
    await generateAdvice(scope, false);
  } catch { /* advice is a convenience; the import is the job */ }
}
