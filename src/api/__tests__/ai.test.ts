import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   KHIPU'S AI OVER HTTP (khipu-private#250), through `callApi`, so every response is also
   checked against the spec (including the job result against the `JobResult`
   union). NO REAL MODEL: the client module is replaced before the harness imports
   the route that reaches it, and `modelCalls` says what would have been sent.
--------------------------------------------------------------------------- */
process.env.KHIPU_KEY = "cd".repeat(32);

let modelCalls = 0;
/* While set, a model call waits on it: that is what lets a test stand INSIDE a
   running job. (Issuing the second request while the first's work is writing is
   a race on the store's one connection that is not this feature's to test.) */
let gate: Promise<void> | null = null;
const real = await import("@/lib/ai/client");
mock.module("@/lib/ai/client", {
  namedExports: {
    ...real,
    chatJson: async (o: { schema: { name: string } }) => {
      modelCalls++;
      if (gate) await gate;
      const base = { model: "stub/model", promptTokens: 1, completionTokens: 1, costUsd: 0.002, generationId: null };
      switch (o.schema.name) {
        case "rule_proposals":
          return { ...base, data: { proposals: [{
            kind: "contains", value: "COFFEE", category: "Coffee", bucket: "variable",
            confidence: "high", reasoning: "a coffee shop", matches: ["COFFEE SHOP"],
          }] } };
        case "category_assignments":
          return { ...base, data: { assignments: [{ merchant: "COFFEE SHOP", category: "Coffee", confidence: "high", reasoning: "r" }] } };
        case "structure_proposals":
          return { ...base, data: { proposals: [{ parent: "Food", children: ["Coffee", "Lunch"], confidence: "high", reasoning: "r" }] } };
        default: throw new Error(`unexpected schema ${o.schema.name}`);
      }
    },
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
  const account = await scope.store.accounts.create({
    name: "Main", sourceKey: `manual-main-${scope.userId}`, institution: null, kind: "checking", currency: "EUR",
  });
  await scope.store.transactions.create({
    accountId: account.id, date: "2026-01-02", amount: -5, description: "COFFEE SHOP", externalId: "t1",
  });
  const cats: Record<string, string> = {};
  for (const [name, slug] of [["Food", "food"], ["Coffee", "coffee"], ["Lunch", "lunch"]] as const) {
    cats[name] = (await scope.store.categories.create({ name, slug, bucket: "variable" })).id;
  }
  if (opts.key !== false) await saveCredentials(scope, "openrouter", { apiKey: "sk-test" });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  return { scope, cats, tokenId: t.id, headers: { authorization: `Bearer ${t.secret}` } };
}

type Wire = { id: string; status: string; result_href: string | null; dry_run?: boolean };

async function settled(headers: Record<string, string>, id: string): Promise<Wire> {
  for (let i = 0; i < 400; i++) {
    const r = await callApi("GET", `/api/jobs/${id}`, { headers });
    if ((r.body as Wire).status !== "running") return r.body as Wire;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error("the job never finished");
}

test("EACH SUGGESTION IS 202 WITH A LOCATION, AND THE JOB'S RESULT HOLDS THE PROPOSALS", async () => {
  const { scope, headers } = await owner();
  for (const [path, key, kind] of [
    ["/api/rule-suggestions", "rule_proposals", "ai-rules"],
    ["/api/category-suggestions", "category_proposals", "ai-categories"],
    ["/api/structure-suggestions", "structure_proposals", "ai-structure"],
  ] as const) {
    const r = await callApi("POST", path, { headers });
    assert.equal(r.status, 202, path);
    const job = r.body as Wire & { kind: string };
    assert.equal(job.kind, kind);
    assert.equal(r.headers.get("location"), `/api/jobs/${job.id}`);

    const done = await settled(headers, job.id);
    assert.equal(done.status, "done");
    const result = await callApi("GET", done.result_href!, { headers });
    assert.equal(result.status, 200);
    assert.ok(Array.isArray((result.body as Record<string, unknown>)[key]), `${key} missing from the result`);
  }
  assert.deepEqual(await scope.store.rules.list(), [], "no suggestion wrote a rule");
  assert.equal((await scope.store.reports.uncategorisedTransactions()).length, 1, "no suggestion filed anything");
});

test("A SUGGESTION THAT CANNOT RUN IS 422 WITH NO JOB, A DRY RUN CALLS NO MODEL, A SECOND IS 409", async () => {
  const noKey = await owner(ALL, { key: false });
  const before = modelCalls;
  const refused = await callApi("POST", "/api/rule-suggestions", { headers: noKey.headers });
  assert.equal(refused.status, 422);
  assert.match((refused.body as { detail: string }).detail, /not connected/);
  assert.deepEqual(await noKey.scope.store.jobs.listRecent(5), []);

  const { scope, headers } = await owner();
  const dry = await callApi("POST", "/api/rule-suggestions?dry_run=true", { headers });
  assert.equal(dry.status, 202);
  assert.equal((dry.body as Wire).dry_run, true);
  assert.deepEqual(await scope.store.jobs.listRecent(5), []);
  assert.equal(modelCalls, before, "a refused or dry request never reached the model");

  let open!: () => void;
  gate = new Promise<void>((r) => { open = r; });
  const first = await callApi("POST", "/api/rule-suggestions", { headers });
  while (modelCalls === before) await new Promise((r) => setTimeout(r, 5));
  const again = await callApi("POST", "/api/rule-suggestions", { headers });
  assert.equal(again.status, 409);
  assert.equal(modelCalls, before + 1, "the refused retry did not call the model");
  open(); gate = null;
  assert.equal((await settled(headers, (first.body as Wire).id)).status, "done");
});

test("ai.write ALONE CANNOT START A SUGGESTION OR ACCEPT ONE: THE COMPANION PERMISSIONS ARE ENFORCED", async () => {
  const { headers, cats } = await owner(["khipu.ai.write"]);
  assert.equal((await callApi("POST", "/api/rule-suggestions", { headers })).status, 403);
  const accept = await callApi("POST", "/api/rule-suggestion-acceptances", {
    headers, json: { proposals: [{ pattern: "x", category: "Coffee", bucket: "variable" }] },
  });
  assert.equal(accept.status, 403);
  const files = await callApi("POST", "/api/category-suggestion-acceptances", {
    headers, json: { picks: [{ merchant: "COFFEE SHOP", category_id: cats.Coffee }] },
  });
  assert.equal(files.status, 403);
});

test("ACCEPTING RULE PROPOSALS: 200 WITH COUNTS, DRY RUN STORES NOTHING, THE REAL ONE IS AUDITED WITH THE TOKEN", async () => {
  const { scope, headers, tokenId } = await owner();
  const body = { proposals: [{ pattern: "COFFEE", category: "Coffee", bucket: "variable", reasoning: "shop" }] };
  const dry = await callApi("POST", "/api/rule-suggestion-acceptances?dry_run=true", { headers, json: body });
  assert.equal(dry.status, 200);
  assert.deepEqual(dry.body, { rules_added: 1, categories_created: 0, recategorised: 1, dry_run: true });
  assert.deepEqual(await scope.store.rules.list(), []);
  assert.deepEqual((await scope.store.audit.list(10)).filter((r) => r.actor === "PAT"), []);

  const real = await callApi("POST", "/api/rule-suggestion-acceptances", { headers, json: body });
  assert.deepEqual(real.body, { rules_added: 1, categories_created: 0, recategorised: 1 });
  const audit = (await scope.store.audit.list(10)).filter((r) => r.actor === "PAT");
  assert.deepEqual(audit.map((r) => [r.actorId, r.operation]), [[tokenId, "acceptRuleProposals"]]);

  const bad = await callApi("POST", "/api/rule-suggestion-acceptances", {
    headers, json: { proposals: [{ pattern: " ", category: "Coffee", bucket: "variable" }] },
  });
  assert.equal(bad.status, 422);
});

test("ACCEPTING CATEGORY AND STRUCTURE PICKS, WITH DRY RUNS", async () => {
  const { scope, headers, cats } = await owner();
  const picks = { picks: [{ merchant: "COFFEE SHOP", category_id: cats.Coffee }] };
  const dry = await callApi("POST", "/api/category-suggestion-acceptances?dry_run=true", { headers, json: picks });
  assert.deepEqual(dry.body, { filed: 1, dry_run: true });
  assert.equal((await scope.store.reports.uncategorisedTransactions()).length, 1);
  assert.deepEqual((await callApi("POST", "/api/category-suggestion-acceptances", { headers, json: picks })).body, { filed: 1 });
  assert.equal((await scope.store.reports.uncategorisedTransactions()).length, 0);

  const s = { picks: [{ parent: "Food", children: ["Coffee", "Lunch"] }] };
  const sdry = await callApi("POST", "/api/structure-suggestion-acceptances?dry_run=true", { headers, json: s });
  assert.deepEqual(sdry.body, { created: 0, moved: 2, refused: [], dry_run: true });
  assert.equal((await scope.store.categories.find(cats.Coffee!))!.parentId, null);
  const sreal = await callApi("POST", "/api/structure-suggestion-acceptances", { headers, json: s });
  assert.deepEqual(sreal.body, { created: 0, moved: 2, refused: [] });
  assert.equal((await scope.store.categories.find(cats.Coffee!))!.parentId, cats.Food);
});

test("TWO USERS: ANOTHER USER'S CATEGORY IS 404, THEIR JOBS AND KEY AND MODELS ARE THEIR OWN", async () => {
  const alice = await owner();
  const bob = await owner(ALL, { key: false });

  const stolen = await callApi("POST", "/api/category-suggestion-acceptances", {
    headers: bob.headers, json: { picks: [{ merchant: "COFFEE SHOP", category_id: alice.cats.Coffee }] },
  });
  assert.equal(stolen.status, 404);
  assert.equal((await bob.scope.store.reports.uncategorisedTransactions()).length, 1);

  const job = await callApi("POST", "/api/rule-suggestions", { headers: alice.headers });
  await settled(alice.headers, (job.body as Wire).id);
  assert.equal((await callApi("GET", `/api/jobs/${(job.body as Wire).id}`, { headers: bob.headers })).status, 404);
  assert.equal((await callApi("GET", `/api/jobs/${(job.body as Wire).id}/result`, { headers: bob.headers })).status, 404);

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
  assert.ok(/requestRuleSuggestions/.test(spec), "the spec was not read");
});

test("SORTING THE UNCATEGORISED: 200 WITH WHAT IT WROTE, A DRY RUN STORES NOTHING, AUDITED WITH THE TOKEN", async () => {
  const { scope, headers, tokenId, cats } = await owner();
  const account = (await scope.store.accounts.list())[0]!;
  /* Filed filler, so the one pattern is not "too broad" for the validator. */
  for (let i = 0; i < 30; i++) {
    await scope.store.transactions.create({
      accountId: account.id, date: "2026-01-03", amount: -3, description: `SUPERMARKET ${i}`,
      externalId: `f${i}`, categoryId: cats.Food,
    });
  }
  const dry = await callApi("POST", "/api/uncategorised-sortings?dry_run=true", { headers });
  assert.equal(dry.status, 200);
  assert.deepEqual(dry.body, { rules_written: 1, filed: 1, proposals: [], dry_run: true });
  assert.deepEqual(await scope.store.rules.list(), []);

  const real = await callApi("POST", "/api/uncategorised-sortings", { headers });
  assert.deepEqual(real.body, { rules_written: 1, filed: 1, proposals: [] });
  const [rule] = await scope.store.rules.list();
  assert.equal(rule!.author, "model");
  assert.equal(rule!.confirmed, false);
  const audit = (await scope.store.audit.list(10)).filter((r) => r.actor === "PAT");
  assert.deepEqual(audit.map((r) => [r.actorId, r.operation]), [[tokenId, "sortUncategorised"]]);
});

test("SORTING NEEDS ai.write BESIDE rules.write, AND THE THRESHOLD IS A PROFILE PREFERENCE", async () => {
  const { headers } = await owner(["khipu.rules.write", "khipu.transactions.read", "khipu.categories.read"]);
  const refused = await callApi("POST", "/api/uncategorised-sortings", { headers });
  assert.equal(refused.status, 403);

  const full = await owner([...ALL, "khipu.profile.read", "khipu.profile.write"] as Permission[]);
  const got = await callApi("GET", "/api/profile", { headers: full.headers });
  assert.equal((got.body as { preferences: { auto_rule_confidence: string } }).preferences.auto_rule_confidence, "HIGH");
  const put = await callApi("PATCH", "/api/profile", { headers: full.headers, raw: { body: JSON.stringify({ preferences: { auto_rule_confidence: "MEDIUM" } }), contentType: "application/merge-patch+json" } });
  assert.equal(put.status, 200);
  assert.equal((put.body as { preferences: { auto_rule_confidence: string } }).preferences.auto_rule_confidence, "MEDIUM");
});
