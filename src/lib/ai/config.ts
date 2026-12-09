import { DEFAULT_MODELS } from "./client";
import type { Scope } from "@/lib/scope";

export type AiConfig = {
  categoriseModels: string[];
  adviseModels: string[];
  /** Run advice as three focused lenses plus a synthesis, rather than one pass. */
  multiLensAdvice: boolean;
};

/* ---------------------------------------------------------------------------
   wip/147-ai-goals: onto the storage port.

   THE MODEL PREFERENCES SIT ON `scope.store.settings`, NOT ON A NEW
   REPOSITORY. `src/domain/settings.ts` already carries this exact key —
   "The AI configuration and the price-refresh timestamp still go through
   `scope.db`; they belong to modules this batch does not own" — and this is
   that batch. A second key/value store here for one JSON blob would be the
   duplication that file's header exists to refuse.

   `ai_calls` AND `advice` ARE DIFFERENT TABLES WITH THEIR OWN AGGREGATES,
   `store.aiCalls` and `store.advice` (`src/domain/ai.ts`), because neither is
   an open key/value pair: one is an append-only metering row and the other is
   a cache keyed on `(user, scope)`. `aiSpend` moved to `Reporting` rather than
   onto `aiCalls` because it is a `COUNT` and a `SUM` over the whole table, not
   a row — the same line `./budgets.ts` draws for its own three writes.

   EVERY FUNCTION HERE IS NOW ASYNC. `getAiConfig`, `setAiConfig`, `recordCall`
   and `aiSpend` were synchronous reads and writes over `scope.db`, and the
   caller sweep for this file spans `src/app/ai/actions.ts` (this batch),
   `src/app/categories/actions.ts` and `src/app/property/actions.ts` (this
   batch's caller sweep), and `src/lib/ai/financing-news.ts` (not owned by this
   batch, but broken by this signature change regardless — the `await` there is
   mechanical and does not touch the file's own logic).
--------------------------------------------------------------------------- */

const KEY = "ai.config";

const BASE: AiConfig = {
  categoriseModels: DEFAULT_MODELS.categorise,
  adviseModels: DEFAULT_MODELS.advise,
  multiLensAdvice: true,
};

export async function getAiConfig(scope: Scope): Promise<AiConfig> {
  const value = await scope.store.settings.get(KEY);
  if (value === undefined) return BASE;
  try {
    return { ...BASE, ...(JSON.parse(value) as Partial<AiConfig>) };
  } catch {
    // A blob corrupted by hand must not take the settings page down — the
    // same fallback `src/domain/meta.ts` argues for its own JSON columns.
    return BASE;
  }
}

export async function setAiConfig(scope: Scope, patch: Partial<AiConfig>): Promise<AiConfig> {
  const next = { ...(await getAiConfig(scope)), ...patch };
  await scope.store.settings.set(KEY, JSON.stringify(next));
  return next;
}

export async function recordCall(scope: Scope, task: string, r: {
  model: string; promptTokens: number; completionTokens: number; costUsd: number;
  /** Optional so a task that never asked for caching records zero, as before. */
  cachedTokens?: number; cacheWriteTokens?: number;
}, itemCount: number): Promise<void> {
  await scope.store.aiCalls.record({
    task, model: r.model, promptTokens: r.promptTokens,
    completionTokens: r.completionTokens, costUsd: r.costUsd,
    cachedTokens: r.cachedTokens ?? 0, cacheWriteTokens: r.cacheWriteTokens ?? 0,
    itemCount,
  });
}

export async function aiSpend(scope: Scope): Promise<{
  calls: number; totalUsd: number; cachedTokens: number; cacheWriteTokens: number;
}> {
  const { calls, totalUsd, cachedTokens, cacheWriteTokens } = await scope.store.reports.aiSpend();
  return { calls, totalUsd, cachedTokens, cacheWriteTokens };
}
