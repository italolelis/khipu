/**
 * The AI infrastructure table: every model call, for spend metering.
 *
 * `ai_calls` is append-only — `record` and nothing else, the same shape
 * `./imports.ts` gives its audit trail, because a call that happened cannot
 * un-happen. The advice cache lived beside it until #174 removed advice.
 *
 * WHAT IS **NOT** HERE: `ai.config`, the model preferences `src/lib/ai/config.ts`
 * reads and writes. That is a JSON blob under an open key in `app_settings`,
 * which `./settings.ts` already ports — "the AI configuration … still go[es]
 * through `scope.db`; they belong to modules this batch does not own" is that
 * file's own note, and this is that batch. Adding a second, narrower key/value
 * store here for one more key would be the exact duplication `./settings.ts`
 * exists to avoid.
 *
 * `AiCallStore` HAS NO READ, ON THE SAME GROUNDS `./budgets.ts` GIVES FOR ITS
 * OWN THREE WRITES: the only reader is `aiSpend`, and it is a `COUNT` and a
 * `SUM` over the WHOLE table for this scope — an aggregate, not a row, and
 * therefore `Reporting`'s business rather than this aggregate's. `./reporting.ts`
 * § aiSpend carries the `count(*)`/`sum` bigint argument.
 */

/** One LLM call, for the spend meter. Append-only. */
export type NewAiCall = {
  /** What kind of call — "advice", "categorise", "portfolio", … . Free text. */
  task: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  /** Prompt tokens the provider served from its cache. 0 when it reported none. */
  cachedTokens: number;
  /** Prompt tokens this call wrote to the cache. 0 when it reported none. */
  cacheWriteTokens: number;
  /** How many things this call decided — merchants grouped, findings, etc. */
  itemCount: number;
};

/** Metering: every model call this scope has made. */
export interface AiCallStore {
  /** Record that a call happened. Never read back by row — see the header. */
  record(call: NewAiCall): Promise<void>;
}
