import ts from "typescript";

/* ---------------------------------------------------------------------------
   THE MACHINERY BEHIND `import-graph.test.ts`, kept apart so the test can run
   it against a pretend repository and watch it fail. A guard whose failure has
   never been seen is a guard that might not be able to.

   WHAT IS CHECKED, AND ON WHICH FILES. ADR-0009: a driving adapter — a server
   action, a page, a route handler, an API handler, a script — calls a Service and
   nothing else that matters. EVERY adapter is checked (khipu-private#258: the list of "moved
   features" is gone; the guard is total). Every file of one may import:

     - `@/services/*`, which is the point;
     - the session (`@/lib/auth/*`), because an adapter must say who is asking;
     - pure helpers (`@/lib/format`, `@/lib/utils`), the views and components
       it renders, and packages that are not storage;
     - TYPES from `@/lib` and `@/domain`, since a row type is a description and
       not a dependency. A type from `@/db` or `@/storage` is still refused.

   Anything else — `@/lib/accounts`, `@/lib/scope`, `@/db`, `@/storage`, a
   storage package — is domain logic or the store reached around the Service.

   IT READS THE SYNTAX TREE. `AGENTS.md` and three earlier checks in this repo
   say why: a scanner that matches `import` with a regex loses its place at a
   regex literal or a comment inside a statement and reports the file clean,
   which is the direction that reads as success. A construct that cannot be
   resolved to a string — `import(x)`, `require(y)` — is REFUSED, not skipped.

   NOTHING IS EXEMPT BY BEING INCONVENIENT. A file leaves the guard only by being
   NAMED, with its reason, in `scripts/storage-tools.ts` (storage tools and
   diagnostics) or in `ADAPTER_EXEMPT` in the test. `checkAdapters` refuses an
   exemption whose file no longer exists, so a reason cannot outlive what it
   explains, and refuses an exempt file that is not an adapter, so the list
   cannot be used to hide a file the guard never looked at.
--------------------------------------------------------------------------- */

/** A repository, as far as the check needs one — real or pretend. */
export type Repo = {
  /** Every file under `dir`, recursively, repo-relative; [] when the directory is absent. */
  files(dir: string): string[];
  read(path: string): string | undefined;
};

export type FoundImport = { specifier: string | null; typeOnly: boolean };

export function importsOf(src: string, fileName = "audited.ts"): FoundImport[] {
  const file = ts.createSourceFile(fileName, src, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TSX);
  const found: FoundImport[] = [];
  const record = (node: ts.Node | undefined, typeOnly: boolean) => {
    found.push({ specifier: node && ts.isStringLiteralLike(node) ? node.text : null, typeOnly });
  };

  const walk = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const c = node.importClause;
      /* `import { type A, type B } from` is erased like `import type`, but only
         when EVERY specifier is type-only; one value member makes the module a
         runtime dependency. */
      const allNamedTypeOnly = !!c?.namedBindings && ts.isNamedImports(c.namedBindings)
        && !c.name && c.namedBindings.elements.length > 0
        && c.namedBindings.elements.every((e) => e.isTypeOnly);
      record(node.moduleSpecifier, !!c?.isTypeOnly || allNamedTypeOnly);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      record(node.moduleSpecifier, node.isTypeOnly);
    } else if (
      ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)
    ) {
      record(node.moduleReference.expression, node.isTypeOnly);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const dynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const requireCall = ts.isIdentifier(callee) && callee.text === "require";
      if (dynamicImport || requireCall) record(node.arguments[0], false);
    } else if (ts.isImportTypeNode(node)) {
      /* `typeof import("x")` and `import("x").T` in a type position. */
      const arg = node.argument;
      record(ts.isLiteralTypeNode(arg) ? arg.literal : undefined, true);
    }
    node.forEachChild(walk);
  };
  file.forEachChild(walk);
  return found;
}

/** `src/app/accounts/actions.ts` + `../x` -> `src/app/x`; null if it climbs out of the repo. */
function resolveRelative(from: string, specifier: string): string | null {
  const parts = from.split("/").slice(0, -1);
  for (const seg of specifier.split("/")) {
    if (seg === "." || seg === "") continue;
    if (seg === "..") { if (!parts.length) return null; parts.pop(); } else parts.push(seg);
  }
  return parts.join("/");
}

const STORAGE_PACKAGES = ["drizzle-orm", "better-sqlite3", "pg"];
const STORAGE_PREFIXES = ["@/db", "@/storage"];
const ALLOWED_VALUE = [
  /* `@/lib/auth0` is the Auth0 SDK client, the session itself (`@/lib/auth/*` wraps it for pages); the
     proxy has to ask it for the session before any Service can. */
  "@/services/", "@/api/", "@/lib/auth/", "@/lib/auth0", "@/lib/format", "@/lib/utils", "@/views/", "@/components/",
];
const ALLOWED_TYPE = ["@/api/", "@/lib/", "@/domain/", "@/services/"];

/** `spec` is `prefix` itself or inside it; a prefix ending in `/` means inside only. */
const under = (spec: string, prefix: string) =>
  prefix.endsWith("/") ? spec.startsWith(prefix) : spec === prefix || spec.startsWith(`${prefix}/`);

/** Why each import in `src` is not allowed in a driving adapter; [] when none. */
export function violationsIn(file: string, src: string): string[] {
  const out: string[] = [];
  for (const imp of importsOf(src, file)) {
    if (imp.specifier === null) {
      out.push(`${file}: an import whose specifier is not a string literal cannot be checked, so it is refused`);
      continue;
    }
    let spec = imp.specifier;
    if (spec.startsWith(".")) {
      const resolved = resolveRelative(file, spec);
      if (resolved === null) { out.push(`${file}: "${spec}" climbs out of the repository`); continue; }
      /* A relative path is judged by where it lands, not by starting with a dot. */
      spec = resolved.startsWith("src/") ? `@/${resolved.slice(4)}` : resolved;
      if (!spec.startsWith("@/")) continue;
      const here = file.split("/").slice(0, -1).join("/");
      if (resolved.startsWith(`${here}/`)) continue; // a sibling or a child
    }
    if (STORAGE_PACKAGES.some((p) => spec === p || spec.startsWith(`${p}/`))) {
      out.push(`${file}: imports ${spec}, a storage package`);
    } else if (STORAGE_PREFIXES.some((p) => under(spec, p))) {
      out.push(`${file}: imports ${spec}${imp.typeOnly ? " (type-only)" : ""}, the store reached around the Service`);
    } else if (spec.startsWith("@/")) {
      const allowed = (imp.typeOnly ? ALLOWED_TYPE : ALLOWED_VALUE).some((p) => under(spec, p));
      if (!allowed) {
        out.push(`${file}: imports ${spec}${imp.typeOnly ? " (type-only)" : ""}; go through @/services instead`);
      }
    }
    // Anything else is a package (react, next/*) and is not storage.
  }
  return out;
}

const isSource = (f: string) => /\.tsx?$/.test(f) && !f.includes("/__tests__/");

/**
 * Every driving adapter, repo-relative, by CLASS and never by feature: server
 * actions (`actions.ts`, `*-actions.ts`), pages and layouts, every route handler
 * under `src/app`, the API's handlers, and everything under `scripts/`. A new feature's files
 * are in the set the moment they exist, which is what "total" means.
 */
export function adapterFiles(repo: Repo): string[] {
  const app = repo.files("src/app").filter(isSource);
  return [
    ...app.filter((f) => /(^|\/)(actions|[^/]+-actions)\.tsx?$/.test(f)),
    ...app.filter((f) => /\/(page|layout)\.tsx$/.test(f)),
    ...app.filter((f) => /\/route\.tsx?$/.test(f)),
    ...repo.files("src/api/handlers").filter(isSource),
    /* The proxy is the one adapter that sits outside `src/app` and the API: every request passes
       through it and it writes the passkey audit row, so it is held to the same imports. It was
       not walked, and imported the scope and built a context itself. */
    ...(repo.read("src/proxy.ts") === undefined ? [] : ["src/proxy.ts"]),
    /* Every file under `scripts/`, nested ones too: a script split into a folder of
       modules (`scripts/demo/`) is still one driving adapter, and walking only the
       top level left its modules free to import storage. */
    ...repo.files("scripts").filter(isSource),
  ].sort();
}

/** Every adapter against the rules, minus the named exemptions. [] means it holds. */
export function checkAdapters(repo: Repo, exempt: Readonly<Record<string, string>>): string[] {
  const problems: string[] = [];
  const adapters = adapterFiles(repo);
  const adapterSet = new Set(adapters);
  for (const [file, reason] of Object.entries(exempt)) {
    if (repo.read(file) === undefined) problems.push(`exemption ${file} names a file that does not exist`);
    else if (!adapterSet.has(file)) problems.push(`exemption ${file} is not an adapter, so it exempts nothing`);
    if (reason.trim().length < 20) problems.push(`exemption ${file} has no real reason`);
  }
  for (const file of adapters) {
    if (file in exempt) continue;
    problems.push(...violationsIn(file, repo.read(file) ?? ""));
  }
  return problems;
}
