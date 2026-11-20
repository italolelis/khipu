import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, globSync } from "node:fs";
import ts from "typescript";

/* ---------------------------------------------------------------------------
   THE DOMAIN LAYER KNOWS NOTHING ABOUT STORAGE, AND THAT IS THE WHOLE POINT
   OF IT BEING A LAYER.

   ADR-0004 has one reason for ports existing here at all: "raw SQL pastes
   straight into `sqlc` when the backend moves to Go", and the interfaces are
   the other half of that — a Go rewrite reads `src/domain/` as a specification
   and reimplements `src/storage/` underneath it. The single thing that would
   make that impossible is a storage type in a signature. One
   `SQLiteSelectBase`, one `PgTransaction`, one `InferSelectModel<typeof
   accounts>`, and the interface stops being a description of the domain and
   becomes a description of Drizzle — with the tell being that the file still
   compiles, the tests still pass, and nobody notices until the rewrite.

   IT IS ASSERTED ON THE SOURCE RATHER THAN ON THE TYPES, for the same reason
   `scope-audit.test.ts` is: the compiler cannot express "this module may not
   import that one". A type-level check would also be satisfied by a leaked
   type that happens to be structurally simple, which is exactly the leak worth
   catching — `InferSelectModel` resolves to a plain object type and would pass
   any structural assertion while making the domain layer depend on a schema
   file.

   AND IT FORBIDS THE WHOLE PACKAGE RATHER THAN A LIST OF NAMES. `drizzle-orm`
   exports over two hundred types across its dialect entry points; a deny-list
   of the ones seen so far is a deny-list that the next one walks past.

   `import type` IS NOT AN ESCAPE HATCH HERE, and this is the one place in the
   repo where that differs from `adapter-boundaries.test.ts`. There, a type-only
   import is erased and genuinely harmless to the module graph — a bundler never
   follows it. Here the question is not what ships but what the interface SAYS,
   and a storage type in a signature does the damage whether or not it survives
   to runtime. So both spellings are matched.

   AND A RELATIVE PATH IS NOT WITHIN THE LAYER JUST BECAUSE IT STARTS WITH A
   DOT. The second check below used to skip every specifier beginning with `.`,
   with a comment claiming they were "relative, and therefore within the layer".
   `../db/schema` is relative and is emphatically not, so

       import type { accounts } from "../db/schema";
       type Account = typeof accounts.$inferSelect;

   passed BOTH checks — the deny-list because it names `@/db` and not `../db`,
   and the imports-nothing check because it starts with a dot. That is exactly
   the leak this file exists to prevent, spelled the one way neither check
   looked at. `scope-audit.test.ts` had already met this and handles it in
   `CLIENT_PATH`; the fix here is to RESOLVE the specifier and ask where it
   lands, which cannot go stale the way a list of spellings can.

   TWO THINGS ARE STILL UNMATCHED, AND THEY ARE NARROWER. A triple-slash
   `/// <reference types="drizzle-orm" />` and a `declare global` both pull types
   in without an import statement. Neither appears anywhere in this repository,
   both are visible in a diff in a way an added import is not, and matching them
   would mean parsing directives — so they are named here rather than covered.
--------------------------------------------------------------------------- */

/**
 * Anything that is a storage detail rather than a domain one.
 *
 * `@/db` is in the list because the schema files live there: importing a table
 * object to spell a row type is the most natural way to leak a storage type and
 * the least visible, since `$inferSelect` looks like a plain object.
 */
const FORBIDDEN = [
  { what: "drizzle-orm", why: "the query builder is an implementation detail of one adapter" },
  { what: "better-sqlite3", why: "a driver, and the one khipu-private#149 removes from production" },
  { what: "pg", why: "a driver" },
  { what: "@/db", why: "the schema declarations and the client live there" },
  { what: "@/storage", why: "the domain layer is what storage implements, not the reverse" },
] as const;

/**
 * Every spelling of an import, including the type-only one. See the header.
 *
 * PARSED, NOT MATCHED, AND THE REGEX IT REPLACES FAILED IN THE DIRECTION THAT
 * MATTERS. It was
 *
 *     /(?:import|export)\s+(?:type\s+)?[\s\S]*?from\s*["']([^"']+)["']|…/g
 *
 * and the `[\s\S]*?` walks through comments. A line of prose in `../meta.ts`
 * reading `indistinguishable from "saved, …"` bound to the `export` above it
 * and was reported as an imported module, which is how this was found — a
 * false positive, and the harmless half.
 *
 * THE OTHER HALF IS WHAT MAKES IT A DEFECT, AND IT IS NARROWER THAN IT LOOKS —
 * measured rather than assumed, because a comment claiming a failure mode that
 * does not exist is the thing AGENTS.md calls worse than no comment. Prose
 * merely SITTING ABOVE an import is harmless: the global scan finds the prose,
 * then finds the real specifier after it. What is lost is a comment BETWEEN the
 * `import` keyword and that statement's own `from` —
 *
 *     import type {
 *       // the row shape, taken from "the schema" originally
 *       meta,
 *     } from "@/db/schema";
 *
 * where the lazy match binds to `from "the schema"`, consumes the statement,
 * and reports `the schema`. `@/db/schema` never appears in the list this test
 * checks, so the guard passes on exactly the leak it exists to catch, silently,
 * with the file still compiling. Both spellings are asserted against the
 * replacement below — that one and `import /* … from "x" *\/ type { … }`.
 *
 * AGENTS.md states the rule this now follows: "Use the real parser —
 * `typescript` is already a dependency — or refuse the construct you cannot
 * lex." `ts.createSourceFile` has no opinion about comments because it does not
 * treat them as code.
 *
 * A triple-slash `/// <reference types="…" />` and a `declare global` are still
 * unmatched, for the reason the header gives: neither appears here, both are
 * visible in a diff, and both are directives rather than imports.
 */
function importedSpecifiers(src: string, fileName = "audited.ts"): string[] {
  const file = ts.createSourceFile(fileName, src, ts.ScriptTarget.ESNext, true);
  const found: string[] = [];

  const record = (node: ts.Node | undefined) => {
    if (node && ts.isStringLiteralLike(node)) found.push(node.text);
  };

  const walk = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      // `export { x }` with no `from` has no specifier, and no dependency.
      record(node.moduleSpecifier);
    } else if (
      ts.isImportEqualsDeclaration(node)
      && ts.isExternalModuleReference(node.moduleReference)
    ) {
      record(node.moduleReference.expression);
    } else if (
      ts.isCallExpression(node)
      && node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      /* A DYNAMIC `import()` COUNTS HERE. `src/storage/index.ts` uses one
         deliberately to keep a driver out of the production image, and that is
         the right tool one layer down — but a domain FILE reaching for a module
         at runtime is the same dependency whichever syntax asks for it. */
      record(node.arguments[0]);
    }
    node.forEachChild(walk);
  };

  file.forEachChild(walk);
  return found;
}

/** Does `specifier` reach `what` — as the package itself or a subpath of it. */
function reaches(specifier: string, what: string): boolean {
  return specifier === what || specifier.startsWith(`${what}/`);
}

/**
 * Where a relative specifier actually lands, as a repository-relative path.
 *
 * `new URL` rather than `node:path`, so that `..` is collapsed the way a module
 * resolver collapses it rather than the way a string concatenation does.
 */
function resolveRelative(from: string, specifier: string): string {
  const dir = from.slice(0, from.lastIndexOf("/"));
  return new URL(specifier, `file:///${dir}/`).pathname.slice(1);
}

/** The layer's own boundary. Everything else is outside, dot-prefixed or not. */
const LAYER = "src/domain/";

function domainFiles(): string[] {
  return globSync("src/domain/**/*.ts").filter((f) => !f.includes("__tests__"));
}

test("THE READER ITSELF IS NOT FOOLED BY PROSE, in either direction", () => {
  /* A TEST FOR THE TEST, and it exists because the regex this replaced was
     wrong in both directions and only one of them was visible. The header
     records the measurement; these are the two spellings it names, so the claim
     up there stays checked rather than remembered.

     THE FALSE POSITIVE came first and is how the defect was found: a line of
     prose in `../meta.ts` reading `indistinguishable from "saved, …"` was
     reported as an imported module and failed this file on a comment.

     THE FALSE NEGATIVE is the one that mattered. A comment between the `import`
     keyword and its own `from` captured the comment's quoted text and swallowed
     the statement, so the real specifier was never in the list — the guard
     passing on precisely the leak it exists to catch. */
  const prose = `
    /**
     * A row is indistinguishable from "saved, with everything at its default".
     */
    export type Thing = { a: number };
  `;
  assert.deepEqual(importedSpecifiers(prose), [],
    "a comment containing `from \"…\"` was read as an import");

  const commentInsideTheClause = `
    import type {
      // the row shape, taken from "the schema" originally
      meta,
    } from "@/db/schema";
  `;
  assert.deepEqual(importedSpecifiers(commentInsideTheClause), ["@/db/schema"],
    "a comment inside the import clause hid the specifier — the regex reported "
    + "\"the schema\" here and the real module went unchecked");

  const commentBeforeTheClause = `
    import /* copied from "elsewhere" */ type { meta } from "@/db/schema";
  `;
  assert.deepEqual(importedSpecifiers(commentBeforeTheClause), ["@/db/schema"],
    "a block comment between `import` and `from` hid the specifier");

  /* AND THE THREE SPELLINGS THAT MUST ALL STILL BE SEEN. `import type` is not an
     escape hatch here — the header argues why at length — and a dynamic
     `import()` is the same dependency whichever syntax asks for it. */
  assert.deepEqual(
    importedSpecifiers(`
      import type { A } from "drizzle-orm";
      export type { B } from "../db/schema";
      export const late = () => import("@/db");
      import "./side-effect";
    `),
    ["drizzle-orm", "../db/schema", "@/db", "./side-effect"],
    "one of the four import spellings is invisible to the reader",
  );

  // `export { x }` with no `from` is not a dependency and must not read as one.
  assert.deepEqual(importedSpecifiers("const x = 1;\nexport { x };"), [],
    "a re-export with no module specifier was reported as an import");
});

test("the audit reads the layer it claims to audit", () => {
  /* A GUARD THAT EXAMINED NOTHING REPORTS GREEN. `globSync` resolves against
     the working directory, so run from anywhere but the repo root this file
     finds no domain layer and every assertion below passes vacuously —
     `scope-audit.test.ts` opens with the same check for the same reason. */
  const files = domainFiles();
  assert.ok(files.length > 0, "no files under src/domain/ — run this from the repo root");
  assert.ok(
    files.some((f) => f.endsWith("store.ts")),
    "src/domain/store.ts is the repository set itself; if it is gone, so is the port",
  );
});

test("NO PORT INTERFACE CAN NAME A STORAGE TYPE, because it has nothing to name it with", () => {
  const offenders: string[] = [];

  for (const file of domainFiles()) {
    for (const specifier of importedSpecifiers(readFileSync(file, "utf8"))) {
      /* A RELATIVE SPECIFIER IS CHECKED AGAINST WHERE IT LANDS, not against how
         it is written. `../db/schema` names the same module `@/db/schema` does
         and would otherwise match nothing in the list below. */
      const landed = specifier.startsWith(".")
        ? `@/${resolveRelative(file, specifier).replace(/^src\//, "")}`
        : specifier;
      const hit = FORBIDDEN.find((f) => reaches(landed, f.what));
      if (hit) {
        offenders.push(
          `  ${file} imports ${specifier}`
          + `${landed === specifier ? "" : ` (which is ${landed})`} — ${hit.why}`,
        );
      }
    }
  }

  assert.deepEqual(
    offenders,
    [],
    "The domain layer reached into storage:\n" + offenders.join("\n")
      + "\n\nA port interface is a specification a Go rewrite reads and reimplements."
      + "\nDeclare the row shape by hand here and assert in src/storage/ that both"
      + "\nadapters' rows satisfy it — row-shapes.test.ts is where that is done.",
  );
});

test("and it imports nothing at all outside itself, which is the strongest form of that", () => {
  /* The check above is a deny-list and deny-lists age. This one is the
     property actually wanted: a layer with no dependencies cannot acquire one
     by a spelling nobody thought of. It is stricter than the criterion asks
     for — "no storage types in their signatures" — and it is affordable
     because these files are type declarations. The moment the domain layer
     needs a real dependency this test is the conversation about it, which is
     the right place for that conversation to happen. */
  const outside: string[] = [];

  for (const file of domainFiles()) {
    for (const specifier of importedSpecifiers(readFileSync(file, "utf8"))) {
      if (specifier.startsWith(".")) {
        /* RESOLVED, NOT ASSUMED. This branch used to `continue` on the grounds
           that a relative import is within the layer, which is false for
           `../db/schema` — see the header. */
        const landed = resolveRelative(file, specifier);
        if (landed.startsWith(LAYER)) continue;
        outside.push(`  ${file} imports ${specifier}, which is ${landed}`);
        continue;
      }
      outside.push(`  ${file} imports ${specifier}`);
    }
  }

  assert.deepEqual(
    outside,
    [],
    "The domain layer took a dependency:\n" + outside.join("\n")
      + "\n\nIf it genuinely needs one, this test is where to argue for it.",
  );
});
