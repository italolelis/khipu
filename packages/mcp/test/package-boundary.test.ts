import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

/* ---------------------------------------------------------------------------
   THE MCP PACKAGE IS A CLIENT OF THE PUBLIC API AND NOTHING ELSE (ADR-0012).

   `packages/mcp/src` may not import application code (`src/**`, or the `@/` alias for
   it), because the moment a tool reads the store or calls a Service it bypasses the
   API's contract, Permissions and audit, and "if MCP can do something, the API can
   too" stops being true. The scan reads the SYNTAX TREE rather than the text: a regex
   over source loses its place in a comment or a string and reports a clean file
   (AGENTS.md; five such checks did). It sees `import`, `export ... from`, dynamic
   `import()`, `require()` and `import("x").T` type references.

   What it permits: bare packages, `node:` builtins, and relative paths that stay
   inside `packages/mcp/src`. The tests (`packages/mcp/test`) are deliberately outside
   the scan: the harness imports the route and the token Operation to drive the
   package, which the package itself may never do.

   THE SECOND TEST keeps the root `npm ci` sufficient: the package's dependencies are
   also root devDependencies, and a range that drifts apart would make a standalone
   install resolve something the suite never ran against.
--------------------------------------------------------------------------- */

const ROOT = process.cwd();
const PKG = join(ROOT, "packages", "mcp");
const SRC = join(PKG, "src");

/** Every module specifier a source text refers to, however it is spelled. */
export function specifiersOf(fileName: string, text: string): string[] {
  const file = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push(node.moduleSpecifier.text);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteral(node.moduleReference.expression)) {
      found.push(node.moduleReference.expression.text);
    } else if (ts.isCallExpression(node)
      && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))
      && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
      found.push(node.arguments[0].text);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      found.push(node.argument.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** Why a specifier, written in `fromFile`, reaches outside the package, or null if it does not. */
export function violation(fromFile: string, specifier: string): string | null {
  if (specifier.startsWith("@/")) return `${specifier} is the application's alias`;
  if (specifier.startsWith(".")) {
    const target = resolve(dirname(fromFile), specifier);
    if (relative(SRC, target).startsWith("..")) return `${specifier} leaves packages/mcp/src`;
  }
  if (specifier.startsWith("/")) return `${specifier} is an absolute path`;
  return null;
}

const sourcesUnder = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? sourcesUnder(full) : /\.tsx?$/.test(name) ? [full] : [];
  });

test("THE PACKAGE'S SOURCE IMPORTS NO APPLICATION CODE", () => {
  const files = sourcesUnder(SRC);
  // Its reach first: a scan that saw no files would pass for the wrong reason.
  assert.ok(files.some((f) => f.endsWith(join("tools", "net-worth.ts"))), "the scan reaches the tools");
  assert.ok(files.length >= 8, `scanned only ${files.length} files`);

  const bad = files.flatMap((file) =>
    specifiersOf(file, readFileSync(file, "utf8")).flatMap((s) => {
      const why = violation(file, s);
      return why ? [`${relative(ROOT, file)}: ${why}`] : [];
    }));
  assert.deepEqual(bad, []);
});

test("THE SCAN CAN FAIL: every spelling of an import is seen and judged", () => {
  const from = join(SRC, "tools", "x.ts");
  const text = [
    `import a from "@/lib/scope";`,
    `import type { B } from "../../../src/db/schema";`,
    `export { c } from "../../../../src/services/tokens";`,
    `const d = await import("@/services/operation");`,
    `const e = require("../../../src/api/spec");`,
    `type F = import("@/domain/store").Store;`,
    `import ok from "openapi-fetch"; import local from "../errors.js"; import fs from "node:fs";`,
    `// import hidden from "@/in/a/comment";`,
    `const s = 'import("@/in/a/string")';`,
  ].join("\n");
  const seen = specifiersOf(from, text);
  assert.deepEqual(seen, [
    "@/lib/scope", "../../../src/db/schema", "../../../../src/services/tokens",
    "@/services/operation", "../../../src/api/spec", "@/domain/store",
    "openapi-fetch", "../errors.js", "node:fs",
  ]);
  const flagged = seen.filter((s) => violation(from, s));
  assert.deepEqual(flagged, seen.slice(0, 6));
});

test("EVERY PACKAGE DEPENDENCY IS ALSO A ROOT DEPENDENCY AT THE SAME RANGE", () => {
  const read = (p: string) => JSON.parse(readFileSync(p, "utf8")) as Record<string, Record<string, string> | undefined>;
  const pkg = read(join(PKG, "package.json"));
  const root = read(join(ROOT, "package.json"));
  const rootDeps = { ...root.dependencies, ...root.devDependencies };
  const drift = Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })
    .filter(([name, range]) => rootDeps[name] !== range)
    .map(([name, range]) => `${name}: package ${range}, root ${rootDeps[name] ?? "absent"}`);
  assert.deepEqual(drift, []);
});
