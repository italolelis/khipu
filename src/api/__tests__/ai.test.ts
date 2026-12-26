import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { callApi } from "./harness";
import { scopeFor } from "@/lib/scope";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import { loadSpec } from "@/api/spec";

/* ---------------------------------------------------------------------------
   KHIPU'S OWN AI IS GONE FROM THE WIRE (spec #170, ADR-0043). It went in two steps:
   #178 removed the rule, category and structure suggestions, their acceptances and
   the model's sorting; #180 removed what was left, the model list and the model
   selection, with the client and the stored key. A client still calling one gets
   the API's standard not-found problem, never a 2xx and never a 405 that implies
   the path exists.

   THE TOKEN HOLDS EVERY PERMISSION THOSE ENDPOINTS USED THAT STILL EXISTS
   (`khipu.ai.*` was retired with them), so a 404 is the route being absent, not a
   403 dressed up.
--------------------------------------------------------------------------- */

const ALL: Permission[] = [
  "khipu.jobs.read", "khipu.transactions.read", "khipu.categories.read", "khipu.rules.write",
  "khipu.categories.write", "khipu.transactions.write", "khipu.rules.read", "khipu.read",
];

async function owner() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `ai-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions: ALL });
  return { scope, headers: { authorization: `Bearer ${t.secret}` } };
}

const PROBLEMS = "https://khipu.money/problems/";

test("EVERY REMOVED AI ENDPOINT ANSWERS THE STANDARD NOT-FOUND PROBLEM, AND WRITES NOTHING", async () => {
  const { scope, headers } = await owner();
  const removed: Array<[method: string, path: string]> = [
    // #178
    ["POST", "/api/rule-suggestions"], ["POST", "/api/category-suggestions"],
    ["POST", "/api/structure-suggestions"], ["POST", "/api/rule-suggestion-acceptances"],
    ["POST", "/api/category-suggestion-acceptances"], ["POST", "/api/structure-suggestion-acceptances"],
    ["POST", "/api/uncategorised-sortings"],
    // #180
    ["GET", "/api/ai-models"], ["GET", "/api/ai-model-selection"], ["PUT", "/api/ai-model-selection"],
  ];
  for (const [method, path] of removed) {
    const r = await callApi(method, path, {
      headers, ...(method === "GET" ? {} : { json: { categorise_models: ["a/b"], advise_models: ["c/d"] } }),
    });
    assert.equal(r.status, 404, `${method} ${path} should be gone, answered ${r.status}`);
    assert.equal((r.body as { type: string }).type, `${PROBLEMS}not-found`, path);
  }
  assert.deepEqual(await scope.store.rules.list(), []);
  assert.deepEqual(await scope.store.jobs.listRecent(5), []);
  assert.equal(await scope.store.settings.get("ai.config"), undefined, "a model selection was stored");
});

test("NO AI OPERATION, TAG OR PERMISSION IS LEFT IN THE SPEC", () => {
  const spec = JSON.stringify(loadSpec());
  assert.ok(/getProfile/.test(spec), "the spec was not read");
  for (const word of [
    "requestRuleSuggestions", "requestCategorySuggestions", "requestStructureSuggestions",
    "acceptRuleProposals", "acceptCategorySuggestions", "acceptStructureProposals", "createUncategorisedSorting",
    "auto_rule_confidence",
    "availableModels", "getAiModels", "saveAiModels", "connectOpenRouter", "AiModelSelection",
    "khipu.ai.", "OpenRouter", "ai_enabled",
  ]) assert.ok(!spec.includes(word), `${word} is still in the spec`);
});
