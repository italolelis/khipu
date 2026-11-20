/**
 * The small key/value store for preferences that are data rather than code.
 *
 * A STRING IN AND A STRING OUT, AND NO PARSING BEHIND THE ADAPTER. Every value
 * in this table is JSON or a timestamp that the module above it knows the shape
 * of — a benchmark choice, the moment a refresh was last attempted, an AI
 * configuration. `./meta.ts` makes the same call for the same reason: parsing
 * behind the port means a malformed value fails inside storage, where the only
 * available answer is to throw, rather than in the module that can fall back to
 * a default. A benchmark preference somebody edited by hand must not take the
 * portfolio page down.
 *
 * IT IS NOT `./meta.ts`, AND THE DIVIDING LINE IS WHETHER THE APP HAS AN
 * OPINION ABOUT THE KEY. `meta` is one row of declared columns — currency,
 * residence, locale — read by the profile and rendered by a form that knows
 * every field. This is an open set written by whoever needs a scrap of state,
 * and merging them would mean a migration every time something wanted to
 * remember one string.
 *
 * ONLY THE KEYS khipu-private#146'S AND khipu-private#147'S CALLERS USE ARE REACHED THROUGH THIS TODAY.
 * The AI configuration still goes through `scope.db`; it belongs to a module
 * neither batch owns, and this port needs nothing added to serve it when it
 * moves. The price-refresh cooldown moved in khipu-private#147 (jobs lane) — it was
 * already exactly this shape, one string under one key, and needed no new
 * method.
 */

/** The key/value store for one scope. Async everywhere; see `./accounts.ts`. */
export interface SettingsStore {
  /**
   * One setting's raw value, or `undefined` when this scope has never set it.
   *
   * `undefined` RATHER THAN AN EMPTY STRING, because the two mean different
   * things to every caller: "never chosen" falls back to a default and
   * "explicitly set to nothing" does not. The column is `NOT NULL`, so an
   * empty string is only ever a value somebody wrote.
   */
  get(key: string): Promise<string | undefined>;

  /**
   * Write a setting, replacing any value this scope already had for the key.
   *
   * REPLACING AND NOT IGNORING, which for a preference is the only sane
   * semantics — a reader changing their benchmark expects the new one, and
   * `DO NOTHING` would silently keep the first choice they ever made. The
   * conflict target is `(user_id, key)`, which is the primary key in both
   * schemas: one person's benchmark is not another's, and a global unique on
   * `key` would mean the second reader to choose one overwrote the first's.
   */
  set(key: string, value: string): Promise<void>;
}
