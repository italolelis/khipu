import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   KHIPU'S AI OVER HTTP (khipu-private#250), through `callApi`, so every response is also
   checked against the spec. What is left after #178: the model settings and the
   snapshots, which #179 and #180 remove. NO REAL MODEL: the client module is replaced
   before the harness imports the route that reaches it.

   #178 REMOVED the rule, category and structure suggestions, their acceptances and
   the model's sorting (ADR-0043). A client that still calls one gets the API's
   standard not-found problem, which the first test pins.
--------------------------------------------------------------------------- */
process.env.KHIPU_KEY = "cd".repeat(32);

const real = await import("@/lib/ai/client");
mock.module("@/lib/ai/client", {
  namedExports: {
    ...real,
    listModels: async () => [{ id: "stub/a", name: "A", promptPrice: 0.5, contextLength: 8000 }],
  },
} as Parameters<typeof mock.module>[1]);

const { callApi } = await import("./harness");
const { scopeFor } = await import("@/lib/scope");
const { createToken } = await import("@/services/tokens");
const { sessionContext } = await import("@/services/operation");
const { saveCredentials } = await import("@/lib/sources/credentials");
const { loadSpec } = await import("@/api/spec");

type Permission = Parameters<typeof createToken>[1]["permissions"][number];

const ALL: Permission[] = [
  "khipu.ai.read", "khipu.ai.write", "khipu.jobs.read", "khipu.transactions.read", "khipu.categories.read",
  "khipu.rules.write", "khipu.categories.write", "khipu.transactions.write", "khipu.rules.read", "khipu.read",
];

async function owner(permissions: Permission[] = ALL, opts: { key?: boolean } = {}) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `ai-${scope.userId}@example.invalid` });
  if (opts.key !== false) await saveCredentials(scope, "openrouter", { apiKey: "sk-test" });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  return { scope, tokenId: t.id, headers: { authorization: `Bearer ${t.secret}` } };
}

const PROBLEMS = "https://khipu.money/problems/";

test("THE REMOVED CATEGORISATION ENDPOINTS ANSWER THE STANDARD NOT-FOUND PROBLEM, AND WRITE NOTHING (#178)", async () => {
  const { scope, headers } = await owner();
  for (const path of [
    "/api/rule-suggestions", "/api/category-suggestions", "/api/structure-suggestions",
    "/api/rule-suggestion-acceptances", "/api/category-suggestion-acceptances",
    "/api/structure-suggestion-acceptances", "/api/uncategorised-sortings",
  ]) {
    const r = await callApi("POST", path, { headers, json: {} });
    assert.equal(r.status, 404, path);
    assert.equal((r.body as { type: string }).type, `${PROBLEMS}not-found`, path);
  }
  assert.deepEqual(await scope.store.rules.list(), []);
  assert.deepEqual(await scope.store.jobs.listRecent(5), []);
  const spec = JSON.stringify(loadSpec());
  for (const op of [
    "requestRuleSuggestions", "requestCategorySuggestions", "requestStructureSuggestions",
    "acceptRuleProposals", "acceptCategorySuggestions", "acceptStructureProposals", "createUncategorisedSorting",
    "auto_rule_confidence",
  ]) assert.ok(!spec.includes(op), `${op} is still in the spec`);
});

test("TWO USERS: THEIR KEY AND MODELS ARE THEIR OWN", async () => {
  const alice = await owner();
  const bob = await owner(ALL, { key: false });

  assert.equal(((await callApi("GET", "/api/ai-models", { headers: alice.headers })).body as { items: unknown[] }).items.length, 1);
  assert.deepEqual((await callApi("GET", "/api/ai-models", { headers: bob.headers })).body, { items: [] });

  await callApi("PUT", "/api/ai-model-selection", {
    headers: alice.headers, json: { categorise_models: ["a/one"], advise_models: ["a/two"] },
  });
  const bobs = await callApi("GET", "/api/ai-model-selection", { headers: bob.headers });
  assert.notDeepEqual((bobs.body as { categorise_models: string[] }).categorise_models, ["a/one"]);
});

test("MODELS: PUT REPLACES BOTH LISTS, A DRY RUN STORES NOTHING, AND IT NEEDS ai.write", async () => {
  const { scope, headers } = await owner();
  const body = { categorise_models: [" x/y ", ""], advise_models: ["p/q"] };
  const dry = await callApi("PUT", "/api/ai-model-selection?dry_run=true", { headers, json: body });
  assert.deepEqual(dry.body, { categorise_models: ["x/y"], advise_models: ["p/q"], dry_run: true });
  const stored = await callApi("GET", "/api/ai-model-selection", { headers });
  assert.notDeepEqual((stored.body as { categorise_models: string[] }).categorise_models, ["x/y"]);

  const real = await callApi("PUT", "/api/ai-model-selection", { headers, json: body });
  assert.deepEqual(real.body, { categorise_models: ["x/y"], advise_models: ["p/q"] });
  assert.deepEqual((await callApi("GET", "/api/ai-model-selection", { headers })).body, real.body);
  assert.deepEqual((await scope.store.audit.list(10)).filter((r) => r.actor === "PAT").map((r) => r.operation), ["saveAiModels"]);

  const readOnly = await owner(["khipu.ai.read"]);
  assert.equal((await callApi("PUT", "/api/ai-model-selection", { headers: readOnly.headers, json: body })).status, 403);
});

test("THE SNAPSHOT NEEDS khipu.read: ai.read ALONE IS REFUSED, AND IT DESCRIBES ONLY THE CALLER", async () => {
  const narrow = await owner(["khipu.ai.read"]);
  assert.equal((await callApi("GET", "/api/ai-snapshot", { headers: narrow.headers })).status, 403);
  assert.equal((await callApi("GET", "/api/ai-portfolio-snapshot", { headers: narrow.headers })).status, 403);

  const a = await owner(["khipu.read"]);
  const r = await callApi("GET", "/api/ai-snapshot", { headers: a.headers });
  assert.equal(r.status, 200);
  assert.equal(typeof (r.body as { snapshot: string }).snapshot, "string");
  assert.equal((await callApi("GET", "/api/ai-portfolio-snapshot", { headers: a.headers })).status, 200);
});

test("SAVING THE OPENROUTER KEY IS NOT IN THE SPEC AT ALL", () => {
  const spec = JSON.stringify(loadSpec());
  assert.ok(!/connectOpenRouter/i.test(spec), "the key operation leaked into the contract");
  assert.ok(/availableModels/.test(spec), "the spec was not read");
});
