/**
 * The profile row, as the domain sees it — and only the row.
 *
 * THE DERIVATION IS NOT HERE AND MUST NOT MOVE HERE. `src/lib/profile.ts` turns
 * this row into a `Profile`: it parses two JSON blobs over their defaults, runs
 * the jurisdiction pack's estimator, and decides whether the marginal rate in
 * use is the stored one or a freshly derived one. None of that is storage, all
 * of it is policy, and a `Profile` returned from an adapter would put a tax
 * estimator behind a dynamic `import()` — which is the one thing ADR-0004 is
 * spending this whole layer to avoid. So the port returns columns and the
 * module above it returns meaning.
 *
 * WHICH IS WHY THIS IS A REPOSITORY AND NOT A REPORT. ADR-0004 splits the two
 * on whether the answer is an aggregate's own business: "`rollup.ts` and
 * `performance.ts` are not repositories in any sense; they are reports over
 * six-table joins". One row, keyed on the scope's own user id, read and written
 * by the settings form — that is an aggregate, and `./users.ts` already sets
 * the precedent that an aggregate repository carries its own single-row read.
 *
 * IT REPLACES `Reporting.baseCurrency()`, WHICH khipu-private#143 ADDED AND THIS TICKET
 * DELETES. That method existed for one reason, stated in
 * `./reporting.ts`: the rollup needs the base currency as a bound parameter,
 * and `getProfile` was synchronous across fifty-odd call sites that "belong to
 * the batch that owns settings". This is that batch. Keeping both would leave
 * two reads of `meta.currency` with two spellings of the `EUR` default and
 * nothing holding them together — the hazard the SQL file itself warned about
 * in capitals ("THE TWO MUST KEEP AGREEING, SO THE DEFAULT IS SPELLED THE SAME
 * WAY"). One read cannot disagree with itself, so there is one read.
 */

/**
 * The `meta` row for one user, unparsed.
 *
 * `taxInputs` AND `preferences` ARE STRINGS HERE, AND DELIBERATELY. They are
 * JSON text columns on both adapters, and the port's job is to say so: parsing
 * them behind the adapter would mean a malformed blob failed inside storage,
 * where the only available answer is to throw, rather than inside
 * `src/lib/profile.ts`, which falls back to the defaults on the principle that
 * "a profile that is entirely untouched must still produce a working app". A
 * blob corrupted by hand must not take the settings page down.
 *
 * EVERY FIELD IS NULLABLE EXCEPT THE TWO THE SCHEMA DEFAULTS, which is the
 * row as stored rather than the row as wished for. `currency` and
 * `marginalRateSource` are `NOT NULL DEFAULT` in both schemas; the rest are
 * genuinely absent until somebody fills the form in.
 */
export type StoredMeta = {
  userId: string;
  /** ISO 4217. `EUR` by schema default, never null. */
  currency: string;
  /** ISO 3166-1 alpha-2, or null for "do not reason about tax". */
  residence: string | null;
  /** A percentage, not a fraction. Only ever stored when it was typed in. */
  marginalRate: number | null;
  /** `derived` or `manual`. `derived` by schema default, never null. */
  marginalRateSource: string;
  /** JSON: the jurisdiction pack's own answers. Null until one is answered. */
  taxInputs: string | null;
  /** JSON: everything under Preferences. Null until one is changed. */
  preferences: string | null;
  taxNotes: string | null;
  /** What the reader does for a living, free text; null until they say (#57, ADR-0037). */
  occupation: string | null;
  /** `YYYY-MM-DD`, as text on both adapters. See `src/db/schema.pg.ts`. */
  updatedAt: string | null;
};

/**
 * What a caller may write. Every field optional, none of them derived.
 *
 * NO `userId`: the repository was built for one, which is what makes passing
 * the wrong one unwritable — `./store.ts` argues it in full.
 *
 * THE COLUMNS ARE WHAT ARRIVE, NOT A `ProfilePatch`. `src/lib/profile.ts` has
 * its own patch type in the shape the settings form posts — nested tax answers,
 * partial preferences to be merged over what is stored. Flattening that into
 * columns is policy: it is where "a derived rate is not persisted" is decided,
 * and where a partial preferences object is merged rather than replacing the
 * blob. That decision belongs above the port, so the port takes the result of
 * it.
 */
export type MetaPatch = Partial<Omit<StoredMeta, "userId">>;

/**
 * The profile row, read and written.
 *
 * ASYNC ON BOTH ADAPTERS, for the reason `./accounts.ts` gives at length: a
 * half-async database layer means every caller has to know which half it is in,
 * and the compiler cannot tell them.
 */
export interface MetaStore {
  /**
   * This scope's row, or `undefined` when the form has never been saved.
   *
   * `undefined` RATHER THAN A DEFAULTED ROW, which is the opposite of what the
   * deleted `baseCurrency()` query did — it wrapped the column in a `coalesce`
   * so the caller could not need to know the default. That was right for a
   * method returning one scalar and is wrong for one returning eleven columns:
   * synthesising a row would make "never saved" indistinguishable from "saved,
   * with everything at its default", and the settings page renders those two
   * states differently. `src/lib/profile.ts` owns the defaults for both.
   */
  read(): Promise<StoredMeta | undefined>;

  /**
   * Write the row, creating it if this scope has never saved one.
   *
   * AN UPSERT AND NOT AN UPDATE, because there is no point at which a `meta`
   * row is created — a user who has never opened Settings has none, and the
   * first save has to work. Returns the row as stored so the caller reports
   * what landed rather than what it sent.
   */
  save(patch: MetaPatch): Promise<StoredMeta>;
}
