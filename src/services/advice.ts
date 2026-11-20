/* ---------------------------------------------------------------------------
   ADVICE, AS A SERVICE (khipu-private#257, ADR-0009). Refreshing it is a job; reading what
   was cached is a read.

   THE CACHE KEY IS THE INPUTS' HASH, AND THAT DID NOT MOVE (AGENTS.md § Models).
   `generateAdvice` in `lib/ai/advice.ts` still decides whether the figures have
   moved, stamps the row stale, grounds every action on a finding that exists and
   checks the portfolio findings against what was sent. This file wraps those and
   adds nothing to them: a second place that decided "is this still fresh" is how
   a page would show advice describing a closed position.

   A REFRESH ALWAYS FORCES. It is the button's meaning ("regenerate now"), and the
   only caller that does not force is the after-sync refresh in `lib/sources/run.ts`,
   which is not an Operation and stays where it is. Forcing bills the reader's own
   OpenRouter key, which is why the Permission is `khipu.ai.write` and why a refusal
   (AI switched off, no key) comes BEFORE the job is claimed: a request that could
   never run leaves no failed job in the feed.

   THE READ NEEDS `khipu.read`, NOT `khipu.ai.read`, and the refresh holds it too.
   Advice is prose about everything the reader owns: the headline, the actions and
   the portfolio findings quote balances, categories and holdings. `previewSnapshot`
   (src/services/ai.ts) already argues this exact point for the figures brief, and
   a narrower Permission here would let a token read through the advice what it was
   refused through the accounts. The refresh therefore requires `khipu.read` as a
   companion, because its job RESULT is that same advice and is served under
   `khipu.jobs.read`: without the companion the job would be a way round the read.

   ADVICE THAT DOES NOT EXIST IS `null`, NOT AN EMPTY ADVICE. The page says "nothing
   generated yet" and the API says 404; an invented empty body would read as advice
   that found nothing, which is a claim.
--------------------------------------------------------------------------- */
import { generateAdvice, getCachedAdvice, type CachedAdvice } from "@/lib/ai/advice";
import type { Verdict } from "@/lib/ai/validate";
import { getProfile } from "@/lib/profile";
import { computeSignals, type SignalReport } from "@/lib/signals";
import { hasCredentials } from "@/lib/sources/credentials";
import { defineOperation, OperationRefused, type Ctx } from "./operation";
import { awaitJobResult, guarded } from "./ai";
import { defineJobOperation } from "./jobs";

export { awaitJobResult };

export const ADVICE_JOB_KIND = "advice";

/** The cached advice with the optional field made present, so every consumer reads one shape. */
export type AdviceView = CachedAdvice & { verdicts: Verdict[] };

export const toAdviceView = (c: CachedAdvice): AdviceView => ({ ...c, verdicts: c.verdicts ?? [] });

/** The advice last generated, flagged stale when the figures have moved since; `null` when there is none. */
export const getAdvice = defineOperation({
  name: "getAdvice",
  permission: "khipu.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<AdviceView | null> => {
    const cached = await getCachedAdvice(ctx.scope);
    return cached ? toAdviceView(cached) : null;
  },
});

/** Regenerate the advice now, as a job. The result is the advice, as `getAdvice` would read it. */
export const requestAdviceRefresh = guarded(
  defineJobOperation<void>({
    name: "requestAdviceRefresh",
    permission: "khipu.ai.write",
    jobKind: ADVICE_JOB_KIND,
    phase: "Asking the model for advice…",
    work: async (scope) => {
      const r = await generateAdvice(scope, true);
      if (!r.ok) throw new OperationRefused(r.message);
      return { message: "Advice refreshed.", result: toAdviceView(r.cached) };
    },
  }),
  ["khipu.read"],
  async (ctx) => {
    if (!(await getProfile(ctx.scope)).preferences.aiEnabled) {
      throw new OperationRefused("AI analysis is switched off in your preferences.");
    }
    if (!(await hasCredentials(ctx.scope, "openrouter"))) {
      throw new OperationRefused("OpenRouter is not connected.");
    }
  },
);

export type InsightsData = { report: SignalReport; advice: AdviceView | null; aiConnected: boolean };

/**
 * What `/insights` draws: the ranked signals, the advice last generated, and
 * whether a model is connected to ask for more. A UI composition, `UI_ONLY`
 * and not in the spec: an agent reads `getAdvice` and the feature reads.
 *
 * AWAITED TOGETHER, AND BOTH RIDE ONE READ. `getCachedAdvice` recomputes the
 * overview to decide whether its cached figures have gone stale, and
 * `computeSignals` memoises the PROMISE, so the second caller joins the first
 * read instead of starting its own. Awaiting them one after the other would
 * serialise two round trips for one query's worth of work (the 1.9-second render
 * `lib/cache.ts` was written for).
 */
export const getInsights = defineOperation({
  name: "getInsights",
  permission: "khipu.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<InsightsData> => {
    const [report, cached, aiConnected] = await Promise.all([
      computeSignals(ctx.scope),
      getCachedAdvice(ctx.scope),
      hasCredentials(ctx.scope, "openrouter"),
    ]);
    return { report, advice: cached ? toAdviceView(cached) : null, aiConnected };
  },
});
