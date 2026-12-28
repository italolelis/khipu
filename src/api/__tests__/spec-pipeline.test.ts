import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadSpec, METHODS, specText } from "@/api/spec";

/* ---------------------------------------------------------------------------
   THE SPEC PIPELINE: LINT, TYPES, AND THAT THE SPEC SHIPS. khipu-private#239.

   `npm run api:lint` is also run by CI directly; running it here as well means
   `test:unit` fails on a Zalando violation wherever the suite runs, and — the
   part a green lint cannot show — that the lint is able to FAIL: each mutation
   below breaks one rule in a copy of the spec and asserts the linter names it.
   The same for the generated types: a spec that has moved ahead of
   `src/api/generated/openapi.ts` must fail the check.

   The mutated copies go under `.tmp/` (gitignored); the real spec is never
   edited.
--------------------------------------------------------------------------- */

const ROOT = process.cwd();
const TMP = join(ROOT, ".tmp", "api-pipeline");
mkdirSync(TMP, { recursive: true });

function run(args: string[]) {
  /* `npx` with a bare name resolves node_modules/.bin, offline: both tools are devDependencies. */
  const r = spawnSync("npx", ["--no-install", ...args], { cwd: ROOT, encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const lint = (file: string) =>
  run(["spectral", "lint", file, "--fail-severity=warn", "--ruleset", ".spectral.yaml"]);

/** The real spec with one replacement applied; fails loudly if the replacement matched nothing. */
function mutated(name: string, from: string, to: string): string {
  const text = readFileSync(join(ROOT, "api/openapi.yaml"), "utf8");
  assert.ok(text.includes(from), `the mutation target ${JSON.stringify(from)} is not in the spec any more`);
  const file = join(TMP, name);
  writeFileSync(file, text.replace(from, to));
  return file;
}

test("THE REAL SPEC PASSES THE ZALANDO LINT, warnings included", () => {
  const r = lint("api/openapi.yaml");
  assert.equal(r.code, 0, r.out);
});

for (const [name, from, to, rule] of [
  ["camel-case-property", "      required: [name, version, server_version, capabilities, links]\n      properties:\n        name:",
    "      required: [name, version, server_version, capabilities, links]\n      properties:\n        apiName:", "must-use-snake-case-for-property-names"],
  ["versioned-path", "  /:\n    get:", "  /v1/things:\n    get:", "must-not-use-uri-versioning"],
  ["underscore-path", "  /:\n    get:", "  /Bad_Path:\n    get:", "must-use-lowercase-with-hypens"],
  /* Anchored on the root operation, which no feature lane edits; it used to be the LAST
     path before `components:`, which every lane appending paths there silently moved. */
  ["no-default-response", "        default:\n          $ref: \"#/components/responses/Problem\"\n\n  /accounts:\n",
    "\n  /accounts:\n", "must-specify-default-response"],
  ["non-semver", "  version: 0.1.0", "  version: latest", "must-use-semantic-versioning"],
  ["camel-case-query", "      security: []\n", "      security: []\n      parameters:\n        - name: pageSize\n          in: query\n          schema: {type: string}\n",
    "must-use-snake-case-for-query-parameters"],
] as const) {
  test(`LINT MUTATION: ${name} is a Zalando violation and fails, naming ${rule}`, () => {
    const r = lint(mutated(`${name}.yaml`, from, to));
    assert.notEqual(r.code, 0, `the lint passed a spec that breaks ${rule}:\n${r.out}`);
    assert.match(r.out, new RegExp(rule));
  });
}

test("the root path `/` is the one deviation, and a longer trailing slash is still refused", () => {
  const r = lint(mutated("trailing-slash.yaml", "  /:\n    get:", "  /things/:\n    get:"));
  assert.notEqual(r.code, 0);
  assert.match(r.out, /must-use-normalized-paths-without-trailing-slash/);
});

test("THE GENERATED TYPES MATCH THE SPEC (drift fails `test:unit`, and so CI)", () => {
  const r = run(["tsx", "scripts/api-types.ts", "--check"]);
  assert.equal(r.code, 0, r.out);
});

test("TYPES MUTATION: a spec that moved ahead of the committed types fails the check", () => {
  const file = mutated("drifted.yaml", "          examples: [Khipu API]", "          examples: [Khipu API]\n        tagline:\n          type: string");
  const r = run(["tsx", "scripts/api-types.ts", "--check", "--spec", file]);
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /is not what/);
});

test("the spec file ships: it is in outputFileTracingIncludes, with the reference bundle", () => {
  const config = readFileSync(join(ROOT, "next.config.ts"), "utf8");
  assert.match(config, /outputFileTracingIncludes[\s\S]*"\.\/api\/openapi\.yaml"/);
  assert.match(config, /"\.\/api\/vendor\/redoc\/redoc\.standalone\.js"/);
});

test("the spec is read with the turbopackIgnore pattern, not a bare computed path", () => {
  for (const file of ["src/api/spec.ts", "src/api/docs.ts"]) {
    assert.match(readFileSync(join(ROOT, file), "utf8"), /readFileSync\(\s*\/\* turbopackIgnore: true \*\//, file);
  }
});

test("the document is OpenAPI 3.1 and names every operation", () => {
  const doc = loadSpec();
  assert.match(doc.openapi, /^3\.1\./);
  assert.equal(doc.servers?.[0]?.url, "/api");
  assert.ok(specText().startsWith("#"), "the served text is the file, comments and all");
});

/* EVERY DELETE ANSWERS 200 WITH `Deleted` (the owner's decision, Zalando 200 or 204):
   what was removed travels in the reply instead of being inferred from a bare 204. A
   new DELETE that went back to 204 fails here, and so does one that dropped the body. */
test("every DELETE answers 200 with the shared Deleted body and declares no 204", () => {
  const deletes: string[] = [];
  for (const [path, item] of Object.entries(loadSpec().paths)) {
    const op = item.delete;
    if (!op) continue;
    deletes.push(`${path} (${op.operationId})`);
    assert.equal(op.responses["204"], undefined, `${path} still answers 204`);
    const ok = op.responses["200"] as { content?: Record<string, { schema?: { $ref?: string } }> } | undefined;
    const schema = ok?.content?.["application/json"]?.schema;
    assert.equal(schema?.$ref, "#/components/schemas/Deleted", `${path} does not answer with Deleted`);
  }
  assert.ok(deletes.length >= 24, `only ${deletes.length} DELETEs found; the spec read lost its place`);
  assert.ok(METHODS.includes("delete"));
});
