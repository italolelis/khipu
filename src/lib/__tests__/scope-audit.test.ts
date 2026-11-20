import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, globSync } from "node:fs";

/* ---------------------------------------------------------------------------
   THE CONNECTION COMES FROM A SCOPE, OR IT DOES NOT COME.

   `scope.ts` argues the case for the user id — an explicit parameter rather
   than an ambient context, because the failure mode of forgetting it is
   silent and the failure is "user A sees user B's bank transactions". The
   connection rides on the same object for the same reason: a query that
   cannot find a connection cannot run, so there is no way to issue one
   without having said who is asking.

   ELEVEN MODULES REACHED PAST IT, and the count is the point. Each one
   imported the client at module scope and read from it directly, which meant
   the seam the rest of the app relies on had eleven holes in it — and a reader
   auditing "every query is scoped" by reading `Scope` would have found no
   trace of them.

   This matters more than tidiness now. The connection is about to become one of
   two adapters chosen at runtime, and a module holding its own module-level
   client does not get the chosen one — it gets whichever was compiled in. That
   is a defect that cannot fail in a test suite pinned to one adapter, so it has
   to be impossible to write instead.

   SHARED MARKET DATA IS NOT AN EXCEPTION TO THIS, only to the user id.
   Prices, splits, fx rates, securities and the logo cache carry no `user_id`
   and must stay shared, or every user pays to fetch the same history. They
   take a `GlobalScope`: the connection, and deliberately no identity.

   SO `globalScope()` IS AUDITED TOO, and that is the half a first version of
   this file missed. Blocking the import while leaving the factory open is not
   a closure, it is a rename: any module could call `globalScope()`, read the
   compiled-in client, and keep the test green. A `GlobalScope` obtained rather
   than accepted is also the one way left to read a USER table with no identity
   to check it against. Both checks below, or neither is worth having.

   An argument for either is a legitimate answer. It has to be written at the
   call site, where the next reader is, rather than in a pull request nobody
   re-reads — so the marker is the whole exemption mechanism: one comment,
   carrying a reason a person wrote.
--------------------------------------------------------------------------- */

/**
 * How a call site opts out, with its argument attached.
 *
 * Deliberately verbose. A short marker gets typed reflexively; this one has to
 * be meant, and it reads as a claim in the diff that introduces it.
 */
const EXEMPT = "scope-audit: reaches the client directly because";

/**
 * Importing the client, by any spelling that resolves to it.
 *
 * THE PATH IS `src/storage/sqlite/client.ts` SINCE khipu-private#149, and `@/db` is no
 * longer one of the spellings because that module no longer exports a client —
 * it resolves the configuration and reports the schema version, and every route
 * imports it. Leaving `@/db` in this pattern would have flagged those routes;
 * taking the client out of `@/db` is what the ticket did.
 *
 * Matched against the whole file rather than line by line, because a formatter
 * is entitled to break a named import across lines and a per-line regex cannot
 * see it — which is how the first version of this test would have missed
 * exactly the imports a `prettier --write` produced. `@/db/index` is the same
 * module as `@/db`, and a namespace or dynamic import reaches the client just
 * as surely as a named one.
 */
const CLIENT_PATH = String.raw`(?:@\/storage|\.{1,2}(?:\/\.\.)*\/storage)\/sqlite\/client`;
const DIRECT_IMPORT = new RegExp(
  // import { … db … } from "…/sqlite/client"   (possibly multi-line)
  String.raw`import\s*(?:type\s+)?\{[^}]*\}\s*from\s*["']${CLIENT_PATH}["']` +
  // import * as x from "…/sqlite/client"
  String.raw`|import\s*\*\s*as\s+\w+\s*from\s*["']${CLIENT_PATH}["']` +
  // await import("…/sqlite/client")
  String.raw`|import\s*\(\s*["']${CLIENT_PATH}["']\s*\)`,
  "g",
);

/** Obtaining a connection from the factory rather than being handed one. */
const GLOBAL_SCOPE_CALL = /\bglobalScope\s*\(/g;

/**
 * Reaching the port module at all, by any spelling.
 *
 * THE CALL-SITE CHECK BELOW IS NOT ENOUGH ON ITS OWN, and review found the
 * spelling that walks past it:
 *
 *     import { storeFor as build } from "@/storage";
 *     build(id)
 *
 * `/\bstoreFor\s*\(/` never sees `build(`. Nor would it see a namespace
 * import, a re-export, or a dynamic one. So the IMPORT is what is audited —
 * which is the same conclusion `DIRECT_IMPORT` above reached for the client,
 * for the same reason, and the comment there spells out why it is matched
 * against the whole file rather than line by line.
 *
 * THE ADAPTERS ARE IN IT, AND THAT WAS THE SECOND HOLE. `createStore` is
 * exported from BOTH `@/storage/sqlite` and `@/storage/postgres` and nothing
 * forbade importing either:
 *
 *     import { createStore } from "@/storage/sqlite";
 *
 * That does two wrong things at once. It builds a repository set for a user id
 * no caller of the enclosing function agreed to, which is the whole argument
 * for building the set FOR a scope. And it puts the SQLite native module into a
 * static import graph, which is the exclusion ADR-0004 relies on to make the
 * unused adapter unreachable in the production image rather than merely
 * unselected. `adapter-boundaries.test.ts` asserts the module-graph half from
 * the other direction; this is the seam half.
 */
const PORT_PATH = String.raw`(?:@\/storage|\.{1,2}(?:\/\.\.)*\/storage)(?:\/[\w./-]*)?`;
const PORT_IMPORT = new RegExp(
  // import { … } from "…/storage…"   (possibly multi-line, possibly aliased)
  String.raw`import\s*(?:type\s+)?\{[^}]*\}\s*from\s*["']${PORT_PATH}["']` +
  // import * as x from "…/storage…"
  String.raw`|import\s*\*\s*as\s+\w+\s*from\s*["']${PORT_PATH}["']` +
  // import x from "…/storage…"
  String.raw`|import\s+(?:type\s+)?\w+\s*from\s*["']${PORT_PATH}["']` +
  // await import("…/storage…")
  String.raw`|import\s*\(\s*["']${PORT_PATH}["']\s*\)`,
  "g",
);

/**
 * Building a repository set rather than being handed one.
 *
 * THE SAME HOLE IN A NEW SHAPE, and it is a wider one than the import. khipu-private#142 put
 * the repository set on `Scope`, and `storeFor(userId)` is what builds it — so a
 * module calling that directly does get the adapter the operator configured,
 * which is half the point of the seam, and supplies ITS OWN user id, which is
 * the other half and the half that matters. `Scope` exists because the failure
 * mode of an implicit user is silent: the query runs, returns another user's
 * rows, and nothing anywhere says so. A hand-built store is an explicit user id
 * that no caller of the enclosing function chose.
 *
 * It is also the one remaining way to reach the database at all once khipu-private#149
 * deletes `scope.db`, which is why it is audited now rather than then: the
 * check that arrives with the field is the check that was never absent.
 */
const STORE_FACTORY_CALL = /\b(?:storeFor|createStore)\s*\(/g;

/**
 * The modules that ARE the connection, and may know how it is built.
 *
 * Matched on path rather than exempted by comment: a marker on every one of
 * these would say nothing a reader could act on. `scope.ts` is here because it
 * defines the factory the second check polices.
 */
const SEAM = [
  /^src\/db\//,
  /^src\/lib\/scope\.ts$/,
  /* THE WHOLE OF `src/storage/`, and the narrower version was wrong. This was
     `src/storage/index.ts` only, on the reasoning that the file defining
     `storeFor` cannot be forbidden from naming it while the adapters have no
     business calling it. True of `storeFor` and false of `createStore`: each
     adapter DEFINES a `createStore`, so the call-site pattern — which now
     covers both names, because an aliased import walked past the old one —
     matched the adapters' own definitions. The SQLite adapter still carries an
     ordinary marker for the client import it genuinely needs, which is what
     keeps it audited for the thing that matters. */
  /^src\/storage\//,
];

/**
 * Who may reach the port module.
 *
 * NARROWER THAN `SEAM`, and deliberately a separate list. `src/db/` is in the
 * seam because those modules ARE the connection; none of them has any business
 * importing the port, and one of them importing it would be the layering
 * inverted. `src/lib/scope.ts` is here because it is the only module that
 * builds a `Scope`, which is the only way a repository is meant to be reached.
 */
const PORT_SEAM = [/^src\/lib\/scope\.ts$/, /^src\/storage\//];

type Site = { file: string; line: number; text: string };

/**
 * Everything that runs against the database, app and CLI alike.
 *
 * SCRIPTS ARE IN, and leaving them out was the first version's other gap. The
 * CLI is where the operator's adapter choice has to be honoured — a nightly
 * sync holding the compiled-in client is the whole defect, running unattended
 * — and `scripts/_scope.ts` is the exact twin of `src/lib/auth/current.ts`.
 * One was converted and the other was not, and nothing said so.
 */
function sourceFiles(): string[] {
  return [...globSync("src/**/*.{ts,tsx}"), ...globSync("scripts/**/*.ts")]
    .filter((f) => !f.includes("__tests__"));
}

/**
 * The source with comments blanked, newlines and offsets preserved.
 *
 * THIS FILE COMMENTS IN PROSE AND THE PROSE NAMES THE THING IT POLICES. The
 * note above `fetchFx` explaining why it passes `globalScope()` rather than a
 * scope was itself reported as an unmarked call — a finding pointing at an
 * explanation, which costs more trust than a missed one. Blanking rather than
 * deleting keeps every match's offset, so reported line numbers stay true.
 */
function withoutComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, (m) => " ".repeat(m.length));
}

/**
 * The statement's own line plus the comment block immediately above it.
 *
 * A FIXED CHARACTER WINDOW WAS THE WRONG SHAPE, and it failed in the direction
 * that matters: this codebase writes its reasons in prose, so every genuine
 * marker sat further above its statement than a few hundred characters reached,
 * and the audit reported six explained call sites as unexplained. Widening the
 * window would have licensed a marker three functions up instead.
 *
 * So it walks: from the statement, back over blank and comment lines, stopping
 * at the first line of code. The reason has to be attached to the thing it
 * excuses, however long the argument runs.
 */
function reasonFor(src: string, code: string, line: number): string {
  const srcLines = src.split("\n");
  const codeLines = code.split("\n");
  const block: string[] = [srcLines[line - 1] ?? ""];

  /* "IS THIS LINE CODE" IS ANSWERED BY THE STRIPPER, not by a guess at comment
     syntax. A first version tested for `//`, `/*` and a leading `*`, which is
     not how this codebase writes a block: continuation lines are indented prose
     with no marker character. So every multi-line reason looked like code, the
     walk stopped at the second line of the comment explaining the thing, and
     the audit reported four explained sites as unexplained. */
  for (let i = line - 2; i >= 0; i--) {
    if (codeLines[i]!.trim() !== "") break;
    block.push(srcLines[i]!);
  }
  return block.join("\n");
}

/** Offending occurrences of `pattern`, with any marked ones dropped. */
function scan(pattern: RegExp, skip: RegExp[]): Site[] {
  const offenders: Site[] = [];

  for (const file of sourceFiles()) {
    if (skip.some((re) => re.test(file))) continue;
    const src = readFileSync(file, "utf8");
    // Matched against code, but the marker is looked for in the real source —
    // the reason lives in a comment, which is the thing just blanked out.
    const code = withoutComments(src);

    for (const match of code.matchAll(pattern)) {
      const line = code.slice(0, match.index).split("\n").length;
      if (reasonFor(src, code, line).includes(EXEMPT)) continue;
      offenders.push({ file, line, text: match[0].split("\n")[0]!.trim() });
    }
  }
  return offenders;
}

test("the audit reads the codebase it claims to audit", () => {
  /* A GUARD THAT EXAMINED NOTHING REPORTS GREEN, which is worse than no guard
     because it reads as a passing invariant. `globSync` resolves against the
     working directory, so running this file from anywhere but the repo root
     returned an empty list and every check below passed vacuously. */
  const files = sourceFiles();
  assert.ok(
    files.length > 200,
    `only ${files.length} source files found — run from the repo root, ` +
      `or the checks below prove nothing`,
  );
  assert.ok(
    files.some((f) => f.startsWith("scripts/")),
    "no CLI scripts were scanned, and the CLI is the half that runs unattended",
  );
});

test("no module outside the seam imports the client directly", () => {
  const offenders = scan(DIRECT_IMPORT, SEAM);

  assert.deepEqual(
    offenders.map((o) => `${o.file}:${o.line}`),
    [],
    `Reached the client directly instead of taking a Scope or GlobalScope:\n` +
      offenders.map((o) => `  ${o.file}:${o.line}  ${o.text}`).join("\n") +
      `\n\nTake a Scope (user data) or a GlobalScope (shared market data). If the` +
      `\nimport is genuinely right, say why above it with: ${EXEMPT} …`,
  );
});

test("every module that obtains its own GlobalScope says why", () => {
  const offenders = scan(GLOBAL_SCOPE_CALL, SEAM);

  assert.deepEqual(
    offenders.map((o) => `${o.file}:${o.line}`),
    [],
    `Called globalScope() without saying why:\n` +
      offenders.map((o) => `  ${o.file}:${o.line}`).join("\n") +
      `\n\nBeing HANDED a GlobalScope needs no marker — this is about reaching for` +
      `\none, which is the remaining way to read a user table with no identity to` +
      `\ncheck it against. Prefer taking it as a parameter. If obtaining it is` +
      `\nright, say why above the call with: ${EXEMPT} …`,
  );
});

test("NO MODULE OUTSIDE THE SEAM IMPORTS THE PORT, by any spelling", () => {
  const offenders = scan(PORT_IMPORT, PORT_SEAM);

  assert.deepEqual(
    offenders.map((o) => `${o.file}:${o.line}`),
    [],
    `Reached the port directly instead of taking a Scope:\n` +
      offenders.map((o) => `  ${o.file}:${o.line}  ${o.text}`).join("\n") +
      `\n\nTake a Scope — \`scope.store\` is the repository set, built for the user` +
      `\nthe scope is about. Importing the port yourself means choosing a user id no` +
      `\ncaller agreed to, and importing an ADAPTER also puts its driver into a static` +
      `\nimport graph, which is what keeps the unused one unreachable in the production` +
      `\nimage. If the import is genuinely right, say why above it with: ${EXEMPT} …`,
  );
});

test("every module that builds its own repository set says why", () => {
  const offenders = scan(STORE_FACTORY_CALL, SEAM);

  assert.deepEqual(
    offenders.map((o) => `${o.file}:${o.line}`),
    [],
    `Called storeFor() without saying why:\n` +
      offenders.map((o) => `  ${o.file}:${o.line}`).join("\n") +
      `\n\nBeing HANDED a Scope needs no marker — this is about building a` +
      `\nrepository set, which means choosing a user id no caller of the enclosing` +
      `\nfunction agreed to. Take a Scope. If building one is genuinely right, say` +
      `\nwhy above the call with: ${EXEMPT} …`,
  );
});

test("the exemption marker is load-bearing, not decoration", () => {
  /* A marker nobody uses is a mechanism nobody has tested, and both checks
     above are only as good as their exemption path. These are the two call
     sites that have to reach for a scope they were not handed — one in the app,
     one in the CLI — so they are the proof that a marked site is recognised as
     marked.

     SINCE khipu-private#149 BOTH ARE `globalScope()` CALLS AND NEITHER IMPORTS A CLIENT,
     because there is no client above the adapter to import. That is why the
     assertion below accepts either pattern rather than requiring the import:
     what is being proved is that the EXEMPTION PATH works, and a marked
     `globalScope()` proves it exactly as well. */
  // `money/currency.ts` was the app-side proof until khipu-private#153 handed `convert` its
  // rates, at which point it stopped reaching and stopped being one.
  for (const file of ["src/lib/auth/current.ts", "scripts/_scope.ts"]) {
    const src = readFileSync(file, "utf8");
    assert.ok(
      // Fresh, unflagged copies: a /g regex carries `lastIndex` between
      // `.test()` calls, so reusing the module-level ones here would pass on
      // the first file and silently fail on the second.
      new RegExp(DIRECT_IMPORT.source).test(src)
        || new RegExp(GLOBAL_SCOPE_CALL.source).test(src),
      `${file} should still reach the client — it is what the exemption is for`,
    );
    assert.ok(src.includes(EXEMPT), `${file} should carry the marker, with its reason`);
  }
});
