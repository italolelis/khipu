import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   CATEGORIES OVER HTTP (khipu-private#245), through `callApi` so every response is also
   checked against the spec: the tree read, create, PATCH (rename, re-parent,
   Bucket), reorder and `POST /category-merges`, each with its dry run, its audit
   row naming the token, and a second user who must see nothing of the first.
--------------------------------------------------------------------------- */

const MERGE = "application/merge-patch+json";
const PROBLEMS = "https://khipu.money/problems/";

async function owner(permissions: Permission[] = ["khipu.categories.write", "khipu.categories.read"]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `c-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  return { scope, headers: { authorization: `Bearer ${t.secret}` } };
}

type Cat = { id: string; name: string; bucket: string; parent_id: string | null; dry_run?: boolean;
  bucket_move?: { from: string; to: string; transaction_count: number } };

const changes = async (scope: ReturnType<typeof scopeFor>) =>
  (await scope.store.audit.list(50)).filter((r) => r.actor === "PAT");

async function add(h: Record<string, string>, name: string, bucket = "variable", parent_id: string | null = null) {
  const r = await callApi("POST", "/api/categories", { headers: h, json: { name, bucket, parent_id } });
  assert.equal(r.status, 201);
  return r.body as Cat;
}

const patch = (h: Record<string, string>, id: string, body: unknown, q = "") =>
  callApi("PATCH", `/api/categories/${id}${q}`, { headers: h, raw: { body: JSON.stringify(body), contentType: MERGE } });

test("CREATE IS 201 WITH LOCATION, THE TREE NESTS ONE LEVEL, AND THE ROW NAMES THE TOKEN", async () => {
  const { scope, headers } = await owner();
  const parent = await add(headers, "Food", "variable");
  const kid = await add(headers, "Coffee", "fixed", parent.id);
  assert.equal(kid.bucket, "variable", "a Subcategory takes its parent's Bucket");

  const r = await callApi("POST", "/api/categories", { headers, json: { name: "Rent", bucket: "fixed" } });
  assert.equal(r.headers.get("location"), `/api/categories/${(r.body as Cat).id}`);

  const tree = (await callApi("GET", "/api/categories", { headers })).body as
    { items: Array<Cat & { subcategories: Cat[] }> };
  assert.deepEqual(tree.items.map((c) => c.name), ["Food", "Rent"]);
  assert.deepEqual(tree.items[0].subcategories.map((c) => c.name), ["Coffee"]);
  const rows = await changes(scope);
  assert.equal(rows.length, 3);
  assert.ok(rows.every((x) => x.operation === "createCategory"));
});

test("DRY RUN CREATE STORES AND LOGS NOTHING; A BAD BUCKET IS 422", async () => {
  const { scope, headers } = await owner();
  const r = await callApi("POST", "/api/categories?dry_run=true", { headers, json: { name: "Fun", bucket: "variable" } });
  assert.equal(r.status, 201);
  assert.equal((r.body as Cat).dry_run, true);
  assert.equal((await scope.store.reports.categoryRows()).length, 0);
  assert.equal((await changes(scope)).length, 0);
  const bad = await callApi("POST", "/api/categories", { headers, json: { name: "Fun", bucket: "nope" } });
  assert.equal(bad.status, 422);
});

test("PATCH RENAMES, AND A BUCKET CHANGE REPORTS WHAT MOVED; DRY RUN KEEPS THE OLD STATE", async () => {
  const { scope, headers } = await owner();
  const c = await add(headers, "Gym", "variable");
  const dry = await patch(headers, c.id, { bucket: "fixed" }, "?dry_run=true");
  assert.equal(dry.status, 200);
  assert.deepEqual([(dry.body as Cat).dry_run, (dry.body as Cat).bucket_move?.to], [true, "fixed"]);
  assert.equal((await scope.store.reports.categoryRows())[0].bucket, "variable");

  const real = await patch(headers, c.id, { bucket: "fixed", name: "Fitness" });
  assert.equal(real.status, 200);
  assert.deepEqual([(real.body as Cat).name, (real.body as Cat).bucket], ["Fitness", "fixed"]);
  assert.equal((await scope.store.reports.categoryRows())[0].bucket, "fixed");
});

test("PATCH parent_id MOVES UNDER A PARENT AND null PROMOTES; A SUBCATEGORY'S BUCKET IS REFUSED", async () => {
  const { headers } = await owner();
  const p = await add(headers, "Food", "fixed");
  const k = await add(headers, "Coffee", "variable");
  const moved = await patch(headers, k.id, { parent_id: p.id });
  assert.deepEqual([(moved.body as Cat).parent_id, (moved.body as Cat).bucket], [p.id, "fixed"]);
  assert.equal((moved.body as Cat).bucket_move?.transaction_count, 0);

  assert.equal((await patch(headers, k.id, { bucket: "income" })).status, 422);
  const promoted = await patch(headers, k.id, { parent_id: null });
  assert.equal((promoted.body as Cat).parent_id, null);
  assert.equal((await patch(headers, k.id, { name: null })).status, 400);
});

test("REORDER IS 204, REFUSES AN UNKNOWN ID, AND ITS DRY RUN CHANGES NOTHING", async () => {
  const { scope, headers } = await owner();
  const a = await add(headers, "A"); const b = await add(headers, "B");
  const dry = await callApi("PUT", "/api/category-order?dry_run=true", { headers, json: { ids: [b.id, a.id] } });
  assert.equal(dry.status, 204);
  assert.equal(dry.headers.get("dry-run"), "true");
  assert.deepEqual((await scope.store.reports.categoryRows()).map((c) => c.name), ["A", "B"]);
  assert.equal((await callApi("PUT", "/api/category-order", { headers, json: { ids: [b.id, a.id] } })).status, 204);
  assert.deepEqual((await scope.store.reports.categoryRows()).map((c) => c.name), ["B", "A"]);
  assert.equal((await callApi("PUT", "/api/category-order", { headers, json: { ids: ["nope"] } })).status, 404);
});

test("A MERGE MOVES TRANSACTIONS AND PROMOTES NOTHING IT SHOULD NOT; DRY RUN IS THE SAME ANSWER", async () => {
  const { scope, headers } = await owner();
  const a = await add(headers, "Cafe"); const b = await add(headers, "Coffee");
  const acct = await scope.store.accounts.create({
    sourceKey: "m1", name: "Main", institution: null, kind: "checking", currency: "EUR",
  });
  await scope.store.transactions.create({
    accountId: acct.id, date: "2026-01-02", amount: -3, description: "latte", externalId: "t1", categoryId: a.id, manualCategory: true,
  });
  const body = { from_ids: [a.id], into_id: b.id };
  const dry = await callApi("POST", "/api/category-merges?dry_run=true", { headers, json: body });
  assert.equal(dry.status, 200);
  assert.equal((dry.body as { transaction_count: number; dry_run?: boolean }).transaction_count, 1);
  assert.equal((dry.body as { dry_run?: boolean }).dry_run, true);
  assert.equal((await scope.store.reports.categoryRows()).length, 2);

  const real = await callApi("POST", "/api/category-merges", { headers, json: body });
  assert.equal(real.status, 200);
  assert.deepEqual((await scope.store.reports.categoryRows()).map((c) => [c.name, c.transactions]), [["Coffee", 1]]);
  assert.equal((await changes(scope)).filter((r) => r.operation === "mergeCategories").length, 1);

  const self = await callApi("POST", "/api/category-merges", { headers, json: { from_ids: [b.id], into_id: b.id } });
  assert.equal(self.status, 422);
  assert.equal((self.body as { type: string }).type, `${PROBLEMS}refused`);
});

test("PERMISSIONS: READ-ONLY CANNOT WRITE; ANOTHER USER SEES AND TOUCHES NOTHING", async () => {
  const alice = await owner();
  const c = await add(alice.headers, "Private");
  const ro = await owner(["khipu.read"]);
  assert.equal((await callApi("POST", "/api/categories", { headers: ro.headers, json: { name: "x", bucket: "fixed" } })).status, 403);

  const bob = await owner();
  const tree = (await callApi("GET", "/api/categories", { headers: bob.headers })).body as { items: unknown[] };
  assert.equal(tree.items.length, 0);
  assert.equal((await patch(bob.headers, c.id, { name: "mine" })).status, 404);
  assert.equal((await callApi("POST", "/api/category-merges", { headers: bob.headers, json: { from_ids: [c.id], into_id: null } })).status, 404);
  assert.equal((await callApi("PUT", "/api/category-order", { headers: bob.headers, json: { ids: [c.id] } })).status, 404);
  assert.equal((await alice.scope.store.reports.categoryRows())[0].name, "Private");
  assert.equal((await changes(bob.scope)).length, 0);
});
