/**
 * Reading a query out of a `.sql` file, which is where the read queries live.
 *
 * ADR-0004 puts them there for one reason and it is not tidiness: "raw SQL
 * pastes straight into `sqlc` when the backend moves to Go. Drizzle builder
 * code is the least portable artifact in the system and a Go rewrite discards
 * all of it." A query held in a TypeScript template literal is not a file
 * `sqlc` can be pointed at, and a query held in a `.sql` file is — so the file
 * is the artifact and this module is the cost of having it.
 *
 * THE PATH IS RELATIVE TO THE WORKING DIRECTORY, NOT TO THIS MODULE, and that
 * is a deliberate copy of `migrationsIn` in `src/db/migrate.ts`, which is
 * handed `"migrations/postgres"` by every caller. `import.meta.dirname` is the
 * obvious alternative and is the one that breaks: under a bundled server build
 * it points into `.next/server/`, where no `.sql` file has ever been written,
 * so the queries would resolve in development and vanish in the image. A
 * working directory is at least a thing an operator can see and a script can
 * assert.
 *
 * WHICH MAKES `outputFileTracingIncludes` LOAD-BEARING, and it is set in
 * `next.config.ts` naming these directories. Next's standalone output copies
 * what it can trace, and it cannot trace a `readFileSync` whose path it did not
 * compute — see the `turbopackIgnore` below. Without that config entry the
 * queries are simply absent from the image and every report fails with ENOENT
 * at the first request, which is a failure mode worth stating twice.
 *
 * EVERY FILE IS READ ONCE AND KEPT. These are a few kilobytes of text that
 * cannot change while the process runs, and the alternative — a `readFileSync`
 * per query — puts a synchronous disk read inside a request on a port whose
 * entire premise is that nothing blocks.
 *
 * IT IS EAGER PER DIRECTORY RATHER THAN LAZY PER QUERY, so that a missing or
 * misnamed file fails when the adapter loads rather than when somebody opens
 * the one page that needs it. A typo in a query name is a deploy-time error
 * this way and a Tuesday-afternoon error the other way.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Where an adapter keeps its queries, relative to the repository root. */
export type SqlDirectory = string;

/**
 * The `LIKE` pattern that matches one source's accounts. khipu-private#146.
 *
 * DEFINED ONCE, HERE, BECAUSE BOTH ADAPTERS BIND IT AND A SECOND COPY WOULD
 * DIVERGE. Four of the reads added in khipu-private#146 ask a question about a SOURCE and
 * reach its accounts through `accounts.source_key`, which the importer writes
 * as `${sourceId}-${externalId}`. The pattern is the same in both dialects —
 * what differs is only the placeholder it is bound to — so the two adapters
 * calling one function is what keeps them asking the same question. A `-%`
 * spelled `_%` in one file would match a different set of accounts and answer
 * plausibly.
 *
 * IT IS BOUND AND NOT CONCATENATED INTO THE QUERY. A source id comes from the
 * adapter registry rather than from a reader, so this is not an injection
 * today; a pattern assembled into query text is a pattern somebody eventually
 * assembles from a form, and AGENTS.md is unambiguous that the bind is the
 * rule rather than the mitigation.
 *
 * THE WILDCARD IS NOT ESCAPED, AND THAT IS A KNOWN LIMIT RATHER THAN AN
 * OVERSIGHT. A source id containing `%` or `_` would match more accounts than
 * it named. Every id in `src/lib/sources/registry.ts` is a lower-case
 * alphanumeric-and-hyphen word, and an id is a code constant rather than
 * anything a reader supplies — so the escape would be dead code whose
 * correctness nothing could exercise. If a registry entry ever carries one,
 * this is the function to change and it is the only one.
 */
export function sourcePrefix(sourceId: string): string {
  return `${sourceId}-%`;
}

/** A query by name, without its extension: `queries("account-totals")`. */
export type SqlQueries = (name: string) => string;

const SUFFIX = ".sql";

/**
 * Load every query in a directory, and answer for them by name.
 *
 * The `turbopackIgnore` is the same load-bearing comment `src/db/config.ts`
 * and `src/lib/crypto.ts` both spell out at length: Turbopack reads `fs` calls
 * statically to decide what a route needs shipped with it, cannot evaluate a
 * computed path, and responds by tracing THE WHOLE PROJECT into that route's
 * bundle — reported obliquely as "Encountered unexpected file in NFT list"
 * naming a file nothing imports. Ignoring is correct, and the include in
 * `next.config.ts` is what makes it safe.
 */
export function sqlIn(directory: SqlDirectory): SqlQueries {
  const loaded = new Map<string, string>();

  let names: string[];
  try {
    names = readdirSync(/* turbopackIgnore: true */ directory);
  } catch (err) {
    throw new Error(
      `the SQL directory ${directory} could not be read: ${(err as Error).message}. `
      + "Queries are read relative to the working directory, so this is either a run "
      + "from somewhere other than the repository root, or a production image built "
      + "without the outputFileTracingIncludes entry in next.config.ts.",
      { cause: err },
    );
  }

  for (const name of names) {
    if (!name.endsWith(SUFFIX)) continue;
    loaded.set(
      name.slice(0, -SUFFIX.length),
      readFileSync(/* turbopackIgnore: true */ join(directory, name), "utf8"),
    );
  }

  return (name) => {
    const query = loaded.get(name);
    if (query === undefined) {
      /* NAMED, AND THE ALTERNATIVES LISTED. The failure this catches is a
         query added to one dialect and not the other, which is the standing
         hazard of ADR-0004's "every dialect-sensitive query is written twice" —
         so the message has to make the missing HALF obvious rather than just
         the missing file. */
      throw new Error(
        `${directory} has no query named "${name}". It holds: `
        + `${[...loaded.keys()].sort().join(", ") || "nothing"}. `
        + "A query has to exist in both dialects' directories or in neither.",
      );
    }
    return query;
  };
}
