/**
 * The logo cache, which `./global.ts` promised to whichever batch migrated it.
 *
 * "THE LOGO CACHE IS STILL ABSENT AND THAT IS THE RULE BEING FOLLOWED RATHER
 * THAN A GAP. Nothing in `src/lib/sources/` or `src/lib/prices/` reads it, so
 * declaring it would be exactly the 'declarations nothing verifies' this file
 * records regretting. It joins with `src/lib/logos.ts`." This is that batch:
 * khipu-private#149 deletes the query builder off `Scope`, and `src/lib/subscriptions/
 * logo.ts` was reaching it.
 *
 * IT IS SHARED, LIKE EVERY OTHER TABLE HERE, AND THAT IS ALSO THE PRIVACY
 * ARGUMENT. `logos` is keyed on a domain and carries no `user_id`: two readers
 * who both pay the same streaming service fetch its icon once between them.
 * Scoping the table would mean one outbound request per reader per merchant,
 * which is more of exactly the thing that module exists to minimise — it asks
 * example.com for example.com's icon precisely so that nobody else learns what
 * anybody subscribes to.
 *
 * A NEGATIVE RESULT IS A ROW. `failedAt` and `failure` are stored so a host with
 * no icon is not re-fetched on every render — without them, twenty merchants
 * without favicons is twenty outbound requests per page view, for ever. So the
 * port cannot be "the bytes or nothing": the caller has to be able to tell "we
 * have never asked" from "we asked and there was nothing there", and only the
 * row says which.
 */

/** One cached answer about one domain — the bytes, or the fact that there are none. */
export type StoredLogo = {
  /** Lowercased host. No scheme, no path. */
  domain: string;
  /** Base64, so the row survives a JSON export of the database. */
  data: string | null;
  contentType: string | null;
  /** Unix seconds, or null on a miss. */
  fetchedAt: number | null;
  /** Unix seconds. Set when the site had no usable icon, so we stop asking. */
  failedAt: number | null;
  failure: string | null;
};

export interface Logos {
  /** What is stored for a domain, or `undefined` if it has never been asked. */
  find(domain: string): Promise<StoredLogo | undefined>;

  /**
   * Store an answer, replacing whatever was there.
   *
   * REPLACING, NOT IGNORING, and both directions matter. A host that had no icon
   * and now has one must stop being a miss, or the retry that found it is thrown
   * away and the next render asks again. A host whose icon has gone must stop
   * being a hit, or a broken image is served for ever. `DO NOTHING` freezes the
   * first answer, which is the same trap AGENTS.md records for the importer.
   */
  record(logo: StoredLogo): Promise<void>;
}
