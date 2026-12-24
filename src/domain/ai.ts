/**
 * The AI infrastructure tables: every model call, and the cached advice.
 *
 * TWO AGGREGATES IN ONE FILE, NOT ONE, because `ai_calls` and `advice` answer
 * different questions and share nothing but being read and written by
 * `src/lib/ai/`. `ai_calls` is append-only spend metering — `record` and
 * nothing else, the same shape `./imports.ts` gives its audit trail, because a
 * call that happened cannot un-happen. `advice` is a cache keyed on one row per
 * `(user, scope)`, read back and REPLACED whole — the same shape `./meta.ts`
 * gives a settings row. Neither is the other's business, so each gets its own
 * interface even though both live here.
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
 *
 * `AdviceStore.find` RETURNS THE ROW UNPARSED, exactly as `./meta.ts` returns
 * `taxInputs` and `preferences` as strings: `payload` is JSON whose shape lives
 * in `src/lib/ai/advice.ts`, and parsing it behind the port would mean a
 * corrupted blob fails inside storage, where the only available answer is to
 * throw, rather than in the module that can treat a cache miss as "nothing
 * cached yet".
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

/** Cached advice, as stored. `payload` is JSON; see `src/lib/ai/advice.ts`. */
export type StoredAdvice = {
  scope: string;
  payload: string;
  inputsHash: string;
  model: string | null;
  costUsd: number | null;
  /** Seconds since the epoch, as an integer. Not milliseconds. */
  generatedAt: number;
};

/** What a caller supplies to cache a fresh generation. */
export type NewAdvice = {
  scope: string;
  payload: string;
  inputsHash: string;
  model: string | null;
  costUsd: number | null;
  generatedAt: number;
};

/** The advice cache: one row per `(user, scope)`, read and replaced whole. */
export interface AdviceStore {
  /** This scope's cached row for `scope`, or `undefined` when none exists. */
  find(scope: string): Promise<StoredAdvice | undefined>;

  /**
   * Replace the cached row for `row.scope` wholesale.
   *
   * AN UPSERT, ON THE SAME GROUNDS `./meta.ts` § save GIVES: there is no point
   * at which a first row is created for a reader who has never generated
   * advice, so the first generation has to work without a separate create step.
   */
  upsert(row: NewAdvice): Promise<StoredAdvice>;
}
