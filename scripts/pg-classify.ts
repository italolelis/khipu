/**
 * How a test file declares that it is about ONE adapter, and why.
 *
 * THIS MODULE USED TO BE A TAP CLASSIFIER AND khipu-private#149 DELETED THAT HALF. Until
 * then most files could not pass on Postgres at all: they drove `scope.db`, the
 * SQLite query builder, and no Postgres driver for Node is synchronous, so `@/db`
 * handed back a `db` that refused. `classifyTap` decided whether EVERY failure
 * in a file was that one refusal — so a command reporting fifty expected
 * failures could still exit zero and still be worth running. There is no
 * `scope.db` and no refusal now, so a failure is simply a failure, and
 * `./test-pg.ts` says so in one line where it used to need a parser.
 *
 * WHAT SURVIVES IS THE DECLARATION, which was always the other half and is the
 * part that cannot be derived from a run.
 *
 * IT IS STILL A SEPARATE MODULE SO IT CAN BE TESTED —
 * `src/storage/__tests__/pg-classify.test.ts`. A rule folded into the runner is
 * a rule only ever exercised by running the runner against a live Postgres,
 * which is the one thing CI cannot do.
 */

/* ---------------------------------------------------------------------------
   AND SOME FILES ARE ABOUT ONE ADAPTER ON PURPOSE, WHICH IS NEITHER PENDING
   NOR BROKEN.

   `src/db/__tests__/schema-version.test.ts` opens by saying so: "'The app
   reports the applied schema version it sees', on the SQLite side… The Postgres
   side of the same two entry points is in `src/db/__live__/postgres.test.ts`,
   because it needs a server." It asserts `adapter: "sqlite"` and reads
   `migrations/sqlite`, deliberately. Running it under Postgres and reporting the
   mismatch as a cross-adapter disagreement is a false alarm, and a false alarm
   in the one command that exists to raise real ones is how the command stops
   being trusted.

   THE FILE DECLARES IT, AND THE RUNNER DOES NOT KEEP A LIST. Same mechanism and
   same argument as `scope-audit.test.ts`'s exemptions: "An argument for either
   is a legitimate answer. It has to be written at the call site, where the next
   reader is, rather than in a pull request nobody re-reads — so the marker is
   the whole exemption mechanism: one comment, carrying a reason a person
   wrote." A list inside `test-pg.ts` would be a second place to keep in step,
   and the reason would not be where the file is.

   THE MARKER HAS TO CARRY A REASON, which is why it ends in "because" and is
   this verbose. A short one gets typed reflexively; this one has to be meant,
   and it reads as a claim in the diff that introduces it. A marker with nothing
   after it is not a declaration, so `declaredSqliteOnly` refuses it.

   IT IS NOT AN ESCAPE HATCH FOR A FAILING TEST. A file that disagrees across
   the adapters is a finding; a file that is ABOUT one adapter is a different
   thing, and the difference is whether the Postgres behaviour is covered
   somewhere else. Both current users name where.
--------------------------------------------------------------------------- */

/** How a test file declares it is about SQLite specifically, with its reason. */
export const SQLITE_ONLY = "test-pg: sqlite-only because";

/**
 * Short enough for any real sentence, long enough that nothing accidental clears it.
 *
 * `/* test-pg: sqlite-only because *\/` was the first thing this let through:
 * the reason captured was `*\/`, two characters of comment syntax, and the
 * declaration stood. A length floor is crude and it is the property actually
 * wanted — "somebody wrote an argument here" — where a cleverer check would be
 * a grammar for reasons.
 */
const SHORTEST_REASON = 20;

/** The file's opening block comment, which is the only place a declaration counts. */
const HEADER = /\/\*[\s\S]*?\*\//;

/**
 * The reason a file gives for being SQLite-only, or `undefined` if it gives none.
 *
 * Returns the REASON rather than a boolean so the runner can print it: a
 * declaration nobody ever reads back is a declaration that goes stale, and
 * seeing them in the output every run is what keeps the set honest.
 *
 * IT COUNTS ONLY IN THE FILE'S OPENING BLOCK COMMENT, and both reasons for that
 * are failures this had. `pg-classify.test.ts` holds the marker in its fixtures
 * and in the prose of a test ABOUT the marker, so scanning the whole file made
 * that file declare ITSELF sqlite-only — and `npm run test:pg` duly stopped
 * running the one file that tests the harness. The unit test had excluded it by
 * path and the runner had not, which is two places to remember and the
 * dangerous one forgotten.
 *
 * It is also where the declaration belongs. AGENTS.md § Conventions asks for "a
 * block comment at the top of every non-trivial file, explaining what the file
 * is for and — more importantly — why it is shaped that way", and "this file is
 * about one adapter" is exactly that. A marker three hundred lines down is a
 * marker the next reader of the header does not see.
 *
 * THE REASON RUNS TO THE END OF ITS PARAGRAPH, NOT TO THE END OF ITS LINE. The
 * first version captured `[^\n]+` and truncated the one real declaration at
 * "...names the sqlite adapter and" — dropping exactly the half that named
 * where the Postgres coverage lives, which is the half `pg-classify.test.ts`
 * checks for. This codebase argues in prose and its prose wraps. Same lesson
 * `scope-audit.test.ts` records for its own marker: "A FIXED CHARACTER WINDOW
 * WAS THE WRONG SHAPE, and it failed in the direction that matters."
 */
export function declaredSqliteOnly(source: string): string | undefined {
  const header = HEADER.exec(source)?.[0];
  if (header === undefined) return undefined;

  const at = header.indexOf(SQLITE_ONLY);
  if (at < 0) return undefined;

  const rest = header.slice(at + SQLITE_ONLY.length);
  /* THE PARAGRAPH ENDS AT A BLANK LINE, AT THIS FILE'S DASHED RULE, OR AT THE
     COMMENT ITSELF. The rule is the one that was missing: these headers close
     with a line of dashes, so a reason captured up to `*\/` swallowed seventy
     hyphens and reported them as part of the argument. */
  const end = [rest.search(/\n\s*\n/), rest.search(/-{5,}/), rest.indexOf("*/")]
    .filter((i) => i >= 0)
    .reduce((a, b) => Math.min(a, b), rest.length);

  const reason = rest.slice(0, end)
    // Continuation lines here are indented prose, sometimes behind a `*`.
    .replace(/^[ \t]*\*?[ \t]*/gm, "")
    .replace(/\s+/g, " ")
    .trim();

  return reason.length < SHORTEST_REASON ? undefined : reason;
}
