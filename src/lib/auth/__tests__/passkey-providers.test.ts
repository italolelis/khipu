import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { checkProviders, passkeyProvider, type ProviderList } from "@/lib/auth/passkey-providers";
import committed from "@/lib/auth/passkey-providers.json";
import { importsOf } from "@/services/__tests__/import-graph";

/* ---------------------------------------------------------------------------
   WHICH APP HOLDS A PASSKEY, read from its AAGUID (khipu-private#328).

   The id names the authenticator's MODEL, not the device, and without
   attestation it can be forged, so it labels a row and decides nothing
   (https://web.dev/articles/webauthn-aaguid). These tests pin the lookup, the
   committed copy of the community list, and the refusals of the script that
   refreshes it.
--------------------------------------------------------------------------- */

const GOOGLE = "ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4";
const SVG = "data:image/svg+xml;base64,PHN2Zy8+";

test("a known id names its app and carries both icons", () => {
  const p = passkeyProvider(GOOGLE);
  assert.equal(p?.name, "Google Password Manager");
  assert.match(p?.icon?.light ?? "", /^data:image\/svg\+xml;base64,/);
  assert.match(p?.icon?.dark ?? "", /^data:image\/svg\+xml;base64,/);
});

test("the id is matched whatever its case, because the provider may not lowercase it", () => {
  assert.equal(passkeyProvider(GOOGLE.toUpperCase())?.name, "Google Password Manager");
});

test("no id, the all-zeros id and an unknown id name nothing, so the row falls back to the device name", () => {
  for (const id of [undefined, null, "", "00000000-0000-0000-0000-000000000000", "11111111-2222-3333-4444-555555555555"]) {
    assert.equal(passkeyProvider(id), null, String(id));
  }
  /* The real list does not carry the all-zeros id, so prove the guard on one that does. */
  const zero = "00000000-0000-0000-0000-000000000000";
  assert.equal(passkeyProvider(zero, { [zero]: { name: "Generic authenticator" } }), null);
});

test("an icon that is not an SVG data URI is dropped, and one icon serves both themes", () => {
  const list: ProviderList = {
    "aaaaaaaa-0000-4000-8000-000000000001": { name: "Only light", icon_light: SVG },
    "aaaaaaaa-0000-4000-8000-000000000002": { name: "Remote image", icon_light: "https://example.com/x.svg", icon_dark: "javascript:alert(1)" },
    "aaaaaaaa-0000-4000-8000-000000000003": { name: "No icon" },
  };
  assert.deepEqual(passkeyProvider("aaaaaaaa-0000-4000-8000-000000000001", list)?.icon, { light: SVG, dark: SVG });
  assert.equal(passkeyProvider("aaaaaaaa-0000-4000-8000-000000000002", list)?.icon, null);
  assert.deepEqual(passkeyProvider("aaaaaaaa-0000-4000-8000-000000000003", list), { name: "No icon", icon: null });
});

/* ------------------------------- the copy ---------------------------------- */

test("THE COMMITTED LIST PASSES THE SCRIPT'S OWN CHECKS, so a hand edit cannot ship a broken one", () => {
  assert.deepEqual(checkProviders(committed), []);
  assert.ok(Object.keys(committed).length >= 50, "a list that shrank sharply is worth a look before it ships");
});

test("the refresh refuses a retired list: upstream empties the file when it stops", () => {
  assert.match(checkProviders({}).join("\n"), /retired/);
});

test("the refresh refuses entries a reader could be harmed or misled by", () => {
  const problems = checkProviders({
    "NOT-A-GUID": { name: "x" },
    "aaaaaaaa-0000-4000-8000-000000000001": { name: "" },
    "aaaaaaaa-0000-4000-8000-000000000002": { name: "Remote", icon_light: "https://example.com/x.svg" },
    "aaaaaaaa-0000-4000-8000-000000000003": { name: "Fine", icon_dark: SVG },
  }).join("\n");
  assert.match(problems, /NOT-A-GUID/);
  assert.match(problems, /000000000001.*name/);
  assert.match(problems, /000000000002.*icon_light/);
  assert.doesNotMatch(problems, /000000000003/);
  assert.match(checkProviders([]).join("\n"), /object/);
});

/* ------------------------------ the boundary ------------------------------- */

/* A WALK OF THE REAL IMPORT GRAPH, not a text search. The first version grepped
   each "use client" file for the module's name, which missed a client file that
   reaches the list THROUGH another module, missed a directive below a comment, and
   never said whether it had looked at anything. This parses imports with the same
   AST reader as `import-graph.test.ts`, follows value imports transitively (a
   type-only import is erased and ships nothing), and asserts its own reach before
   it asserts anything else.

   IT STOPS AT A "use server" FILE, as the bundler does. A client component that
   imports a server action receives a network stub in its place, not the module,
   so nothing that action imports ships to the browser. The first run of this walk
   followed `app/account/actions.ts` into the Service and flagged four components
   for a list the built client chunks do not contain. */

const LIST_FILES = new Set(["src/lib/auth/passkey-providers.ts", "src/lib/auth/passkey-providers.json"]);

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) { if (name !== "__tests__") sourceFiles(path, out); }
    else if (/\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

/** True when the file's directive prologue holds `directive`, whatever comments precede it. */
function says(path: string, src: string, directive: "use client" | "use server"): boolean {
  const file = ts.createSourceFile(path, src, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TSX);
  for (const statement of file.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    if (statement.expression.text === directive) return true;
  }
  return false;
}

/** `@/x` and `./x` to a repo file, or null for a package. */
function resolve(from: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith("@/")) base = `src/${specifier.slice(2)}`;
  else if (specifier.startsWith(".")) base = join(from, "..", specifier);
  else return null;
  for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
    const candidate = base + ext;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** Every repo file `start` loads at runtime, transitively, itself included; a server action's imports are not. */
function reach(start: string): Set<string> {
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!/\.tsx?$/.test(file)) continue;
    const src = readFileSync(file, "utf8");
    if (file !== start && says(file, src, "use server")) continue;
    for (const imp of importsOf(src, file)) {
      if (imp.typeOnly || !imp.specifier) continue;
      const next = resolve(file, imp.specifier);
      if (next) stack.push(next);
    }
  }
  return seen;
}

test("NO CLIENT FILE REACHES THE LIST, DIRECTLY OR THROUGH ANOTHER MODULE: 380 KB of icons stays on the server", () => {
  const clients = sourceFiles("src").filter((f) => says(f, readFileSync(f, "utf8"), "use client"));
  /* Its own reach first: a walk that found no client files, or followed nothing,
     would pass by checking nothing. */
  assert.ok(clients.length > 30, `found only ${clients.length} client files`);
  assert.ok(clients.includes("src/components/account/SignInMethods.tsx"), "the row that draws the icons is a client file and was walked");
  assert.ok([...reach("src/components/account/SignInMethods.tsx")].length > 5, "the walk follows imports");
  /* And it can see the edge it guards: the Service does load the list, and a
     client file importing the Service directly would be caught. */
  assert.ok([...reach("src/services/sign-in-methods.ts")].some((f) => LIST_FILES.has(f)), "the walk cannot see the list at all");
  assert.ok([...reach("src/app/account/actions.ts")].some((f) => LIST_FILES.has(f)),
    "walked FROM the action file itself, its imports are followed; only a client's import of it stops");

  const offenders = clients.filter((c) => [...reach(c)].some((f) => LIST_FILES.has(f)));
  assert.deepEqual(offenders, []);
});
