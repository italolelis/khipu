import assert from "node:assert/strict";
import { test } from "node:test";
import { globSync, readFileSync, statSync } from "node:fs";

/* ---------------------------------------------------------------------------
   THE BOUNDARY IS THE MODULE GRAPH, SO THE MODULE GRAPH IS WHAT IS ASSERTED.

   ADR-0004 states the mechanism outright: "`better-sqlite3` moves to
   `devDependencies`, and adapter selection is a dynamic `import()`.
   `next.config.ts` lists it in `serverExternalPackages`, so it must be
   physically present to be used at all — which means excluding it from the
   production image is sufficient to guarantee the SQLite adapter is unreachable
   there. A STATIC IMPORT OF BOTH ADAPTERS WOULD DEFEAT THIS. The boundary is
   enforced by the module graph, which is the same argument `src/db/index.ts`
   already makes for why it is not marked `server-only`."

   So there is nothing to check at runtime. A static import of `better-sqlite3`
   on the path the production image takes does not fail, does not warn, and does
   not change a single test result — it makes the image carry a native module it
   was supposed to be unable to load, and the only way to find out is to build
   the image and look. That is too slow a loop for a rule this easy to break by
   accident, which is the same argument `frame.test.ts` makes for greping
   imports rather than building to find out that `preferences.ts` pulled
   `better-sqlite3` into the browser bundle.

   WHY A WALK AND NOT A GREP OF ONE FILE. The property is transitive: a driver
   reached three modules down is reached. The first version of this test grepped
   `src/storage/index.ts` for the driver names, passed, and would have passed
   just as happily if that file had imported a helper which imported the schema
   which imported Drizzle. So it follows every static edge and reports the PATH,
   because "something under src/storage reaches better-sqlite3" is not a finding
   anybody can act on.

   `import type` IS NOT FOLLOWED, AND THAT IS CORRECT HERE — unlike in
   `src/domain/__tests__/domain-has-no-storage.test.ts`, where it is matched.
   The question there is what an interface SAYS and a type does the damage
   whether or not it survives compilation. The question here is what the image
   CARRIES, and `import type` is erased before a bundler ever sees it. The gap
   this leaves is a value import spelled as a type import, which does not
   typecheck the moment the value is used.
--------------------------------------------------------------------------- */

/** Where the adapter choice is made, and the only file above both adapters. */
const SELECTOR = "src/storage/index.ts";

const SQLITE_ADAPTER = "src/storage/sqlite/index.ts";
const POSTGRES_ADAPTER = "src/storage/postgres/index.ts";

/** The SQLite driver, which is what khipu-private#149 removes from the production install. */
const SQLITE_DRIVER = "better-sqlite3";

/**
 * The module holding the detect-stale-and-replace view machinery.
 *
 * That machinery exists because SQLite does not validate a view body at `CREATE
 * VIEW` and Postgres does, so it has no Postgres counterpart at all — ADR-0004
 * calls carrying it into a database that does not have the defect "the one thing
 * unacceptable about this file".
 *
 * THE MACHINERY HAS ONE OWNER; THE MODULE DOES NOT, and the distinction is
 * worth stating because the assertions below are about the module.
 * `syncAllocationsView` is called from exactly one place —
 * `src/storage/sqlite/client.ts` — so the workaround itself is reachable
 * only from the SQLite adapter, which is what khipu-private#142's last criterion asks for.
 * But this MODULE also exports `setSplits`, `getSplits` and `PROPERTY_CLAIM`,
 * and `src/app/transactions/actions.ts` and `src/lib/property/index.ts` import
 * those directly — so under `DATABASE_ADAPTER=postgres` the module is still in
 * the app's static graph.
 *
 * AND IT STAYS THERE, WHICH IS NOT WHAT THIS COMMENT USED TO PREDICT. It said
 * those two call sites migrated onto the port in khipu-private#143 and khipu-private#148 and the module
 * stopped being reachable from app code then. khipu-private#143 decided the opposite and
 * `setSplits` says why in capitals: the WRITE went to `store.splits.replace`
 * because one dialect transaction is a thing only an adapter can promise, and
 * the RULES stayed — a sum in cents, a direction, a count, identical on both
 * adapters, so pushing them down would write them twice and let the two
 * disagree about what a valid split is. `PROPERTY_CLAIM` is a constant. So app
 * code reaches this module BY DESIGN and the prediction was wrong, not merely
 * late.
 *
 * WHAT MAKES THAT HARMLESS IS THE `import type` ON LINE 2. The driver arrives
 * there only as a type for `syncAllocationsView`'s parameter, and a type import
 * is erased before a bundler sees it — which is exactly why the walk below
 * skips those edges. A value import spelled there would put the native module
 * back in the production image, and the refutations below are what would say so.
 *
 * SO THE ASSERTIONS HERE ARE NOT WIDENED TO "NOTHING REACHES THIS MODULE",
 * because that is not the property anybody wants — it was never a step on the
 * way to one, and a narrower claim honestly stated beats an expected failure.
 * What is asserted is the pair that matters for the adapter boundary: the
 * Postgres ADAPTER cannot reach it, and the SQLite adapter can.
 */
const VIEW_MACHINERY = "src/db/allocations.ts";

/**
 * The SQLite client module, which khipu-private#149 moved inside the adapter.
 *
 * IT USED TO BE `src/db/index.ts`, ABOVE BOTH ADAPTERS, and that was the defect
 * this whole file exists to catch stated as a file path: every route imports
 * `@/db` for the schema version, so a static `import Database from
 * "better-sqlite3"` there put the native module in the production image
 * whatever `DATABASE_ADAPTER` said. ADR-0004's mechanism — "excluding it from
 * the production image is sufficient to guarantee the SQLite adapter is
 * unreachable there" — was false, and every assertion below passed anyway,
 * because they all walked FROM the adapters and none of them asked what was
 * above them. The module refuses to load under Postgres now; `db-config.test.ts`
 * drives that, because it is a runtime property and this file reads the graph.
 */
const SQLITE_CLIENT = "src/storage/sqlite/client.ts";

/* ---------------------------------------------------------------------------
   Resolution, as far as it needs to go.

   A REAL RESOLVER WAS THE WRONG TOOL. `require.resolve` and the TypeScript
   compiler API both answer this correctly and both bring the problem that they
   answer for node_modules too — a walk that follows `drizzle-orm` into its own
   two hundred files takes seconds and asserts nothing, since what matters is
   whether the edge exists and not what is on the far side of it. So a bare
   specifier is a LEAF, recorded by name, and only relative and `@/` specifiers
   are followed.
--------------------------------------------------------------------------- */

const EXTENSIONS = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

/** The repo-relative file a specifier names, or `undefined` for a package. */
function resolve(from: string, specifier: string): string | undefined {
  let base: string;
  if (specifier.startsWith("@/")) base = `src/${specifier.slice(2)}`;
  else if (specifier.startsWith(".")) {
    const dir = from.slice(0, from.lastIndexOf("/"));
    base = new URL(specifier, `file:///${dir}/`).pathname.slice(1);
  } else return undefined;

  for (const extension of EXTENSIONS) {
    /* A FILE, NOT MERELY A PATH THAT EXISTS. `existsSync("src/db")` is true —
       it is a directory — so the first version of this resolved `@/db` to
       `src/db` and then had nothing to open. Every negative assertion below
       passed, including the one about reaching the SQLite client, because the
       walk had quietly stopped at a directory name. */
    try {
      if (statSync(base + extension).isFile()) return base + extension;
    } catch { /* not there under this extension; try the next */ }
  }
  // A path that resolves to nothing is a broken import, which `tsc` reports
  // better than this test could. Treated as a leaf so the walk still finishes.
  return undefined;
}

type Edge = { specifier: string; dynamic: boolean; type: boolean };

/**
 * The source with comments blanked, newlines and offsets preserved.
 *
 * `scope-audit.test.ts` blanks them for the same reason, and so does this file:
 * the codebase writes its reasons in prose and the prose NAMES the modules it
 * is arguing about. Without this, the block comment in `src/storage/index.ts`
 * explaining that ``import(`./${adapter}`)`` is the spelling that cannot work
 * is itself reported as that spelling.
 */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, (m) => " ".repeat(m.length));
}

/** Every import in a file, each tagged with how it got there. */
function importsIn(file: string): Edge[] {
  const source = withoutComments(readFileSync(file, "utf8"));
  const edges: Edge[] = [];

  // `import … from "x"` and `export … from "x"`, including the type-only forms.
  for (const match of source.matchAll(
    /(?:^|[;}\n])\s*(?:import|export)(\s+type\s|\s+|\s*(?=[{*]))[^;]*?\bfrom\s*["']([^"']+)["']/g,
  )) {
    edges.push({ specifier: match[2]!, dynamic: false, type: /\s+type\s/.test(match[1]!) });
  }
  // A side-effect import: `import "x"`.
  for (const match of source.matchAll(/(?:^|[;}\n])\s*import\s*["']([^"']+)["']/g)) {
    edges.push({ specifier: match[1]!, dynamic: false, type: false });
  }
  // `import("x")`, which is the edge this whole file is about.
  for (const match of source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) {
    edges.push({ specifier: match[1]!, dynamic: true, type: false });
  }
  return edges;
}

/**
 * Everything reachable from `entry` by static imports, with the path that got
 * there.
 *
 * Dynamic edges are NOT followed, which is the entire point: a dynamic import
 * is a boundary a bundler does not cross eagerly, so what is behind one is not
 * carried by whoever is in front of it.
 */
function staticGraph(entry: string): Map<string, string[]> {
  const reached = new Map<string, string[]>([[entry, [entry]]]);
  const queue = [entry];

  while (queue.length > 0) {
    const file = queue.shift()!;
    const path = reached.get(file)!;

    for (const edge of importsIn(file)) {
      if (edge.dynamic || edge.type) continue;
      const target = resolve(file, edge.specifier) ?? edge.specifier;
      if (reached.has(target)) continue;
      reached.set(target, [...path, target]);
      // A bare package name is a leaf: recorded, never opened. See the header.
      if (target.startsWith("src/")) queue.push(target);
    }
  }
  return reached;
}

/** `a → b → c`, so a finding says which import to go and delete. */
function trail(graph: Map<string, string[]>, target: string): string {
  return (graph.get(target) ?? []).join("\n    → ");
}

function refute(graph: Map<string, string[]>, entry: string, target: string, why: string) {
  assert.ok(
    !graph.has(target),
    `${entry} statically reaches ${target}, and ${why}:\n    ${trail(graph, target)}`,
  );
}

test("THE RESOLVER RESOLVES, which is what every refutation below rests on", () => {
  /* EVERY ASSERTION IN THIS FILE IS A NEGATIVE ONE, and a negative assertion
     over an empty set is free. A resolver that silently returned `undefined`
     for `@/` — which is what a missing `paths` entry or a run from the wrong
     directory produces — would make every check below pass while reading
     nothing at all.

     AND THE FIRST VERSION OF THIS GUARD WAS ITSELF VACUOUS, which review
     found. It asserted `graph.size > 3` and "some node starts with src/", and
     both hold on a completely broken walk: an unresolved specifier is still
     recorded as a KEY under its own name, and `./reporting` alone satisfies the
     second. So every `@/`-keyed refutation would have passed on a walk that
     resolved nothing. That is the fifth vacuous guard this batch has turned up,
     and the shape is always the same — the guard tested a proxy for the
     property instead of the property.

     SO IT ASSERTS THE RESOLVER DIRECTLY, on both spellings, and then asserts
     that the walk actually landed on a `@/`-reached FILE rather than on a
     string it failed to resolve. */
  assert.equal(
    resolve(SQLITE_ADAPTER, "@/db/schema"),
    "src/db/schema.ts",
    "`@/` no longer resolves to src/ — run this from the repository root",
  );
  assert.equal(
    resolve(SQLITE_ADAPTER, "./reporting"),
    "src/storage/sqlite/reporting.ts",
    "a relative specifier no longer resolves",
  );
  assert.equal(
    resolve(SQLITE_ADAPTER, "drizzle-orm"),
    undefined,
    "a bare package should be a leaf, not a path",
  );

  const graph = staticGraph(SQLITE_ADAPTER);
  assert.ok(
    graph.has(SQLITE_CLIENT),
    `the walk did not reach ${SQLITE_CLIENT}, so the refutations below are `
    + "about a graph that was never built",
  );
  assert.ok(
    graph.has("src/db/schema.ts"),
    "the walk resolved no `@/` specifier, so every `@/`-keyed refutation below "
    + "would pass over a string it failed to resolve",
  );
});

/* -- Adapter selection ----------------------------------------------------- */

test("THE SELECTOR REACHES NEITHER ADAPTER STATICALLY, which is what makes the import dynamic", () => {
  const graph = staticGraph(SELECTOR);

  refute(graph, SELECTOR, SQLITE_ADAPTER,
    "a static edge to it puts the SQLite native module in the production image "
    + "whatever DATABASE_ADAPTER says");
  refute(graph, SELECTOR, POSTGRES_ADAPTER,
    "the point of choosing is that the one not chosen is not loaded");
  refute(graph, SELECTOR, SQLITE_DRIVER,
    "it is the driver khipu-private#149 removes, and a module that cannot be loaded is a "
    + "better boundary than one that merely is not selected");
  refute(graph, SELECTOR, SQLITE_CLIENT,
    "that module opens a SQLite file at module evaluation, and refuses to load "
    + "at all under DATABASE_ADAPTER=postgres");
});

test("and it selects with literal specifiers only, because a computed one is unbundleable", () => {
  /* `await import(`./${adapter}`)` is the obvious spelling and it is the one
     that cannot work. Neither Turbopack nor webpack can follow a template
     literal to a module, so it either fails to resolve at build time or —
     worse — resolves by bundling EVERY file that matches the pattern, which is
     both adapters and therefore the driver this arrangement exists to exclude.
     Literal calls in a branch is the only spelling that survives a bundler,
     and it is not obvious enough to be safe from a later tidy-up.

     THE SET, NOT THE COUNT, AND khipu-private#143 IS WHY. This asserted exactly two dynamic
     imports until `globalStore()` arrived — the shared-table port, which loads
     the same two modules a second time to pick `createGlobalStore` off them.
     That is deliberate and `src/storage/index.ts` argues it: the SPECIFIER has
     to be literal, not the number of times it is written, and a second
     `import()` of a loaded module resolves off the registry. Counting would
     make every new factory a failure here for no reason; the property that
     matters is that the set of modules reachable dynamically is exactly these
     two, which is what the deduplicated comparison below says. */
  const specifiers = [...new Set(
    importsIn(SELECTOR).filter((e) => e.dynamic).map((e) => e.specifier),
  )].sort();

  assert.deepEqual(
    specifiers,
    ["./postgres", "./sqlite"],
    "the selector should reach exactly these two modules dynamically, by string literal",
  );

  const source = withoutComments(readFileSync(SELECTOR, "utf8"));
  assert.ok(
    !/\bimport\s*\(\s*[^"')]/.test(source),
    "a dynamic import with a computed specifier — a bundler cannot follow one, "
    + "and resolving it by glob would bundle both adapters",
  );
});

test("and the variable it keys on is DATABASE_ADAPTER, not a second name for the same choice", () => {
  /* ADR-0004 rejected "provider" as a name and settled on this one, and the
     resolver in `src/db/config.ts` is the only thing entitled to read it. A
     selector reading `process.env.DATABASE_ADAPTER` directly would work and
     would skip the contradiction checks that file exists for — an operator with
     a DSN and no `DATABASE_ADAPTER` would get the SQLite adapter silently,
     which is the exact failure `config.ts` refuses. */
  const source = withoutComments(readFileSync(SELECTOR, "utf8"));
  assert.ok(
    !/process\.env\.DATABASE_ADAPTER/.test(source),
    "read the adapter through resolveDatabaseConfig, which refuses a "
    + "half-configured environment rather than guessing",
  );
  assert.ok(
    /resolveDatabaseConfig/.test(source),
    "the selector should get its answer from src/db/config.ts",
  );
});

/* -- The Postgres adapter carries nothing SQLite --------------------------- */

test("THE POSTGRES ADAPTER CANNOT REACH THE SQLITE DRIVER, THE CLIENT, OR THE SQLITE SCHEMA", () => {
  const graph = staticGraph(POSTGRES_ADAPTER);

  refute(graph, POSTGRES_ADAPTER, SQLITE_DRIVER,
    "khipu-private#135 story 12 wants the driver absent from the production image, so the "
    + "unused adapter is not merely unselected but unreachable");
  refute(graph, POSTGRES_ADAPTER, SQLITE_CLIENT,
    "that module opens a SQLite file at module evaluation, and throws outright "
    + "under DATABASE_ADAPTER=postgres — so reaching it is a crash, not a nuance");
  refute(graph, POSTGRES_ADAPTER, "src/db/schema.ts",
    "the SQLite declaration is built from `sqliteTable`, which does not "
    + "typecheck against a Postgres connection — reaching it means a query was "
    + "written against the wrong dialect");
});

test("AND IT CANNOT REACH THE VIEW MACHINERY, which is the last criterion of khipu-private#142", () => {
  /* `syncAllocationsView` is a workaround for a SQLite defect: SQLite does not
     validate a view body at `CREATE VIEW`, so the view is stamped with a marker
     comment and replaced when the marker goes stale. Postgres validates at
     creation, so there is nothing to detect and nothing to replace — the view
     is an ordinary line in `migrations/postgres` (khipu-private#139). ADR-0004: that
     machinery "must not be reachable from the Postgres adapter". */
  const graph = staticGraph(POSTGRES_ADAPTER);
  refute(graph, POSTGRES_ADAPTER, VIEW_MACHINERY,
    "it is a workaround for a defect Postgres does not have, and carrying it "
    + "into a database that validates its own view bodies is the one thing "
    + "ADR-0004 names as unacceptable");
});

test("while the SQLite adapter DOES reach it, so the machinery has exactly one owner", () => {
  /* The refutation above is only half the criterion. "Reachable only from the
     SQLite adapter" is also a claim that it IS reachable from there — a version
     of this where nothing reached the view machinery at all would satisfy every
     negative assertion in this file and mean the view had stopped being created.
     `src/storage/sqlite/client.ts` calls `syncAllocationsView` at connection
     time, which is the one owner — and since khipu-private#149 that file is INSIDE the
     adapter, so "reachable only from the SQLite adapter" is a property of the
     directory rather than of an `if` in a module above both. */
  const graph = staticGraph(SQLITE_ADAPTER);
  assert.ok(
    graph.has(VIEW_MACHINERY),
    "nothing under the SQLite adapter reaches the allocations view any more — "
    + "if that is deliberate, the view is no longer being created at all:\n    "
    + `${SQLITE_ADAPTER} should reach ${VIEW_MACHINERY}`,
  );
});

/* -- And nothing walks TO an adapter --------------------------------------- */

test("NOTHING OUTSIDE `src/storage/` STATICALLY IMPORTS AN ADAPTER", () => {
  /* THE OTHER DIRECTION, AND REVIEW FOUND IT MISSING. Every test above walks
     FROM the selector or FROM an adapter, which proves what those files carry
     and says nothing about who carries THEM. `createStore` is exported from
     both adapters and was unguarded, so

         import { createStore } from "@/storage/sqlite";

     anywhere in the app would put the SQLite native module into a static import
     graph — defeating the exclusion ADR-0004 relies on to make the unused
     adapter unreachable in the production image rather than merely unselected —
     and would build a repository set for a user id no caller agreed to.

     DIRECT EDGES ARE ENOUGH, and the induction is the reason. If no file
     outside `src/storage/` has a direct static edge into an adapter directory,
     then no file outside it can reach one transitively either: every path would
     have to enter `src/storage/` somewhere, and the only file there that is
     imported from outside is the selector, which the first test in this file
     proves reaches neither adapter statically.

     `scope-audit.test.ts` asserts the same fact as a SEAM property — nobody may
     obtain a repository set without a `Scope`. This is the module-graph
     property, which is what the production image actually depends on, and the
     two are worth having separately because they fail for different reasons. */
  const ADAPTER_DIRS = ["src/storage/sqlite/", "src/storage/postgres/"];

  const offenders: string[] = [];
  for (const file of globSync("src/**/*.{ts,tsx}").filter((f) => !f.includes("__tests__"))) {
    if (file.startsWith("src/storage/")) continue;
    for (const edge of importsIn(file)) {
      if (edge.dynamic || edge.type) continue;
      const target = resolve(file, edge.specifier);
      if (target && ADAPTER_DIRS.some((dir) => target.startsWith(dir))) {
        offenders.push(`  ${file} imports ${edge.specifier}`);
      }
    }
  }

  assert.deepEqual(
    offenders,
    [],
    "An adapter is statically imported from outside src/storage/:\n"
    + offenders.join("\n")
    + "\n\nGo through `scope.store`. A static edge to an adapter puts its driver in"
    + "\nthe production image whatever DATABASE_ADAPTER says, which is the one thing"
    + "\nthe dynamic import in src/storage/index.ts exists to prevent.",
  );
});

/* -- The domain layer is above all of it ----------------------------------- */

test("and each adapter names the port it implements, so the layering runs one way", () => {
  /* Direction, asserted from this side too. `domain-has-no-storage.test.ts`
     proves the domain layer imports nothing; this proves the adapters import
     IT — an adapter depending on the port is correct, a port depending on an
     adapter is not, and the two are one line apart in a diff.

     THE EDGE IS TYPE-ONLY AND HAS TO BE, which is why this check looks at the
     import list rather than at `staticGraph`. A port is interfaces; there is
     no value to import, so `import type` is the only spelling available and
     the walk above deliberately does not follow it. An adapter with no edge to
     `src/domain/` at all is one that has stopped being checked against the
     port. */
  for (const entry of [SQLITE_ADAPTER, POSTGRES_ADAPTER]) {
    const specifiers = importsIn(entry).map((e) => e.specifier);
    assert.ok(
      specifiers.some((s) => s.startsWith("@/domain")),
      `${entry} imports nothing from @/domain, so nothing holds it to the port. `
      + `It imports: ${specifiers.join(", ")}`,
    );
  }
});

/* -- The dependency graph, which is a different graph ---------------------- */

test("THE DRIVER IS OMITTABLE, and `--omit=dev` ALONE DOES NOT OMIT IT", () => {
  /* MOVING IT TO `devDependencies` IS NOT SUFFICIENT, and ADR-0004 said it was.
     The ADR's mechanism is "excluding it from the production image is
     sufficient to guarantee the SQLite adapter is unreachable there", and khipu-private#149
     delivered the stated half of it — `better-sqlite3` is a devDependency now.
     Then `npm ci --omit=dev` into an empty directory installed it anyway.

     WHY: `drizzle-orm` declares `better-sqlite3` as an OPTIONAL PEER dependency
     (`peerDependencies: ">=7"`, `peerDependenciesMeta.optional`), so npm marks
     it `devOptional` in the lockfile — dev by one route, optional by another —
     and a package reachable by two routes is dropped only when BOTH are
     omitted. The production install is therefore `npm ci --omit=dev
     --omit=optional`, verified by running both and diffing `node_modules`.

     THIS IS ASSERTED FROM THE LOCKFILE AND NOT BY INSTALLING. A real `npm ci`
     is a network round trip and tens of seconds, which is not something
     `test:unit` can carry hundreds of times a day — the same argument
     `frame.test.ts` makes for greping imports rather than building to find out.
     The lockfile is where npm records the answer it would act on, so it is the
     honest cheap proxy: `devOptional` is npm's own word for "omitted only if
     dev and optional both are".

     THE FAILURE THIS CATCHES IS A PROMOTION. If the driver ever appears under
     `dependencies` in package.json, or the lockfile stops marking it
     omittable, no `--omit` combination removes it and the production image
     carries a native SQLite module that `serverExternalPackages` will happily
     load. Nothing else in the suite would notice: every module-graph assertion
     above still passes, because the graph is not the thing that changed. */
  const lock = JSON.parse(
    readFileSync("package-lock.json", "utf8"),
  ) as { packages: Record<string, { dev?: boolean; optional?: boolean; devOptional?: boolean }> };

  const entry = lock.packages[`node_modules/${SQLITE_DRIVER}`];
  assert.ok(
    entry,
    `${SQLITE_DRIVER} is not in package-lock.json at all, so this guard is `
    + "asserting nothing — run `npm install` and commit the lockfile",
  );

  assert.ok(
    entry.dev === true || entry.optional === true || entry.devOptional === true,
    `${SQLITE_DRIVER} is a PRODUCTION dependency in package-lock.json: no `
    + "`--omit` flag removes it, so the production image carries the native "
    + "module and ADR-0004's boundary is decoration. Move it back to "
    + "devDependencies.",
  );

  /* The exact marker, because the install command depends on WHICH it is. A
     plain `dev: true` would mean `--omit=dev` suffices and the documented
     command is carrying a flag it does not need; `devOptional` is the state
     that makes `--omit=optional` load-bearing. Either is a correct boundary,
     but they are not the same instruction to whoever builds the image. */
  assert.equal(
    entry.devOptional, true,
    `${SQLITE_DRIVER} is no longer 'devOptional' in the lockfile. If it is now `
    + "plain 'dev', drizzle-orm has stopped declaring it as an optional peer "
    + "and `npm ci --omit=dev` is enough on its own — update ADR-0004 and "
    + "AGENTS.md, which both name `--omit=dev --omit=optional` and say why.",
  );
});
