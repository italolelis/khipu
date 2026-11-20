import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { createCategory } from "@/lib/categories";
import { createToken } from "@/services/tokens";
import { OperationRefused, sessionContext, type Permission } from "@/services/operation";
import { updateTransaction } from "@/services/transactions";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   TRANSACTION WRITES OVER HTTP (khipu-private#244), through `callApi`, so every response is
   also validated against the spec. Pinned here: a token's categorisation is
   audited with the token's id; `dry_run` leaves the store and the audit log as
   they were; a manual row can be created and deleted but an imported one is
   refused; splits must add up; a rule made from a transaction moves history;
   and another user's ids are 404 on every verb.
--------------------------------------------------------------------------- */

const MERGE = "application/merge-patch+json";
const PROBLEMS = "https://khipu.money/problems/";
const ALL: Permission[] = ["khipu.transactions.write", "khipu.transactions.read", "khipu.rules.write"];

async function owner(permissions: Permission[] = ALL) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `tw-${scope.userId}@example.invalid` });
  const account = (await scope.store.accounts.create({
    sourceKey: `manual-tw-${scope.userId}`, name: "Main", institution: null, kind: "checking", currency: "EUR",
  })).id;
  const food = await createCategory(scope, `Food ${scope.userId}`, "variable");
  const fun = await createCategory(scope, `Fun ${scope.userId}`, "variable");
  const imported = await scope.store.transactions.create({
    accountId: account, date: "2024-05-01", amount: -100, currency: "EUR",
    description: "SUPERMARKT 42", counterparty: "Supermarkt", externalId: "e-1",
  });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  const headers = { authorization: `Bearer ${t.secret}` };
  return { scope, account, food, fun, imported: imported.id, tokenId: t.id, headers };
}

const changes = async (scope: ReturnType<typeof scopeFor>) =>
  (await scope.store.audit.list(50)).filter((r) => r.actor === "PAT");

const patch = (headers: Record<string, string>, id: number, body: unknown, query = "") =>
  callApi("PATCH", `/api/transactions/${id}${query}`, { headers, raw: { body: JSON.stringify(body), contentType: MERGE } });

type Wire = { id: number; category_id: string | null; is_internal: boolean; manual_category: boolean; dry_run?: boolean };

test("A TOKEN'S CATEGORISATION IS A HAND DECISION AND THE AUDIT ROW NAMES THE TOKEN", async () => {
  const o = await owner();
  const r = await patch(o.headers, o.imported, { category_id: o.food.id });
  assert.equal(r.status, 200);
  const body = r.body as Wire;
  assert.deepEqual([body.category_id, body.manual_category], [o.food.id, true]);
  const rows = await changes(o.scope);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].actorId, rows[0].operation, rows[0].target],
    [o.tokenId, "updateTransaction", `transaction:${o.imported}`]);

  const cleared = await patch(o.headers, o.imported, { category_id: null, is_internal: true });
  assert.deepEqual([(cleared.body as Wire).category_id, (cleared.body as Wire).is_internal], [null, true]);
  assert.equal((await changes(o.scope)).length, 2);
});

test("PATCH: AN EMPTY PATCH IS NOT A WRITE, A FOREIGN CATEGORY IS REFUSED, plain JSON IS 415", async () => {
  const o = await owner();
  assert.equal((await patch(o.headers, o.imported, {})).status, 200);
  assert.equal((await changes(o.scope)).length, 0);
  const other = await owner();
  const bad = await patch(o.headers, o.imported, { category_id: other.food.id });
  assert.equal(bad.status, 422);
  assert.equal((await o.scope.store.transactions.find(o.imported))?.categoryId, null);
  const plain = await callApi("PATCH", `/api/transactions/${o.imported}`, { headers: o.headers, json: { is_internal: true } });
  assert.equal(plain.status, 415);
});

test("PATCH DRY RUN SHOWS THE NEW STATE AND STORES AND LOGS NOTHING", async () => {
  const o = await owner();
  const r = await patch(o.headers, o.imported, { category_id: o.food.id }, "?dry_run=true");
  assert.equal(r.status, 200);
  assert.deepEqual([(r.body as Wire).category_id, (r.body as Wire).dry_run], [o.food.id, true]);
  assert.equal((await o.scope.store.transactions.find(o.imported))?.categoryId, null);
  assert.equal((await changes(o.scope)).length, 0);
});

test("THE SCREEN'S CALLS REACH THE SAME OPERATION: AUDITED AS THE SESSION, A REFUSAL IS THROWN", async () => {
  const o = await owner();
  const ctx = sessionContext(o.scope);
  await updateTransaction(ctx, { id: o.imported, patch: { categoryId: o.food.id } });
  await assert.rejects(updateTransaction(ctx, { id: o.imported, patch: { categoryId: "nope" } }), OperationRefused);
  const row = (await o.scope.store.audit.list(50)).find((r) => r.operation === "updateTransaction");
  assert.deepEqual([row?.actor, row?.actorId], ["SESSION", null]);
});

test("MANUAL TRANSACTIONS: CREATE 201 WITH LOCATION, DELETE 200; AN IMPORTED ROW IS REFUSED", async () => {
  const o = await owner();
  const body = { account_id: o.account, date: "2024-06-01", amount: -12.5, description: "Cash lunch" };
  const dry = await callApi("POST", "/api/transactions?dry_run=true", { headers: o.headers, json: body });
  assert.equal(dry.status, 201);
  assert.equal((await o.scope.store.transactions.list()).length, 1);

  const r = await callApi("POST", "/api/transactions", { headers: o.headers, json: body });
  assert.equal(r.status, 201);
  const made = r.body as Wire & { is_manual: boolean; currency: string };
  assert.equal(r.headers.get("location"), `/api/transactions/${made.id}`);
  assert.deepEqual([made.is_manual, made.currency], [true, "EUR"]);

  assert.equal((await callApi("DELETE", `/api/transactions/${made.id}?dry_run=true`, { headers: o.headers })).status, 200);
  assert.ok(await o.scope.store.transactions.find(made.id));
  assert.equal((await callApi("DELETE", `/api/transactions/${made.id}`, { headers: o.headers })).status, 200);
  assert.equal(await o.scope.store.transactions.find(made.id), undefined);

  const refused = await callApi("DELETE", `/api/transactions/${o.imported}`, { headers: o.headers });
  assert.equal(refused.status, 422);
  assert.equal((refused.body as { type: string }).type, `${PROBLEMS}refused`);
  assert.ok(await o.scope.store.transactions.find(o.imported));

  const zero = await callApi("POST", "/api/transactions", { headers: o.headers, json: { ...body, amount: 0 } });
  assert.equal(zero.status, 422);
});

test("SPLITS: PUT MUST ADD UP, GET READS THEM BACK, AN EMPTY LIST UNDOES", async () => {
  const o = await owner();
  const url = `/api/transactions/${o.imported}/splits`;
  assert.deepEqual((await callApi("GET", url, { headers: o.headers })).body, { items: [] });

  const off = await callApi("PUT", url, { headers: o.headers, json: { items: [
    { category_id: o.food.id, amount: -60 }, { category_id: o.fun.id, amount: -30 },
  ] } });
  assert.equal(off.status, 422);
  assert.match((off.body as { detail: string }).detail, /unallocated/);

  const items = [{ category_id: o.food.id, amount: -60 }, { category_id: o.fun.id, amount: -40, note: "cinema" }];
  const dry = await callApi("PUT", `${url}?dry_run=true`, { headers: o.headers, json: { items } });
  assert.equal((dry.body as { dry_run?: boolean }).dry_run, true);
  assert.equal((await o.scope.store.splits.list(o.imported)).length, 0);

  const ok = await callApi("PUT", url, { headers: o.headers, json: { items } });
  assert.equal(ok.status, 200);
  assert.equal(((await callApi("GET", url, { headers: o.headers })).body as { items: unknown[] }).items.length, 2);
  assert.equal((await changes(o.scope)).filter((r) => r.operation === "replaceTransactionSplits").length, 1);

  await callApi("PUT", url, { headers: o.headers, json: { items: [] } });
  assert.equal((await o.scope.store.splits.list(o.imported)).length, 0);
});

test("A RULE FROM A TRANSACTION MOVES HISTORY, DEFAULTS ITS PATTERN, AND IS AUDITED WITH THE TOKEN", async () => {
  const o = await owner();
  const sibling = await o.scope.store.transactions.create({
    accountId: o.account, date: "2024-05-09", amount: -20, currency: "EUR",
    description: "SUPERMARKT 77", counterparty: "Supermarkt", externalId: "e-2",
  });
  const url = `/api/transactions/${o.imported}/rules`;
  const dry = await callApi("POST", `${url}?dry_run=true`, { headers: o.headers, json: { category_id: o.food.id } });
  assert.equal(dry.status, 201);
  assert.equal((await o.scope.store.rules.list()).length, 0);

  const r = await callApi("POST", url, { headers: o.headers, json: { category_id: o.food.id } });
  assert.equal(r.status, 201);
  const rule = r.body as { pattern: string; recategorised: number; category_id: string };
  assert.deepEqual([rule.pattern, rule.recategorised, rule.category_id], ["Supermarkt", 2, o.food.id]);
  assert.equal((await o.scope.store.transactions.find(sibling.id))?.categoryId, o.food.id);
  const row = (await changes(o.scope)).find((x) => x.operation === "createRuleFromTransaction");
  assert.deepEqual([row?.actorId, row?.target?.startsWith("rule:")], [o.tokenId, true]);

  const bad = await callApi("POST", url, { headers: o.headers, json: { category_id: o.food.id, pattern: "/(/" } });
  assert.equal(bad.status, 422);
});

test("PERMISSIONS: READ-ONLY CANNOT WRITE, A RULE NEEDS khipu.rules.write", async () => {
  const ro = await owner(["khipu.read"]);
  assert.equal((await patch(ro.headers, ro.imported, { is_internal: true })).status, 403);
  assert.equal((await changes(ro.scope)).length, 0);
  const noRules = await owner(["khipu.transactions.write"]);
  const r = await callApi("POST", `/api/transactions/${noRules.imported}/rules`, {
    headers: noRules.headers, json: { category_id: noRules.food.id },
  });
  assert.equal(r.status, 403);
});

test("TWO-USER ISOLATION: ANOTHER USER'S TRANSACTION IS 404 ON EVERY VERB AND UNTOUCHED", async () => {
  const alice = await owner();
  const bob = await owner();
  const id = alice.imported;
  const results = await Promise.all([
    patch(bob.headers, id, { category_id: bob.food.id }),
    callApi("DELETE", `/api/transactions/${id}`, { headers: bob.headers }),
    callApi("GET", `/api/transactions/${id}/splits`, { headers: bob.headers }),
    callApi("PUT", `/api/transactions/${id}/splits`, { headers: bob.headers, json: { items: [] } }),
    callApi("POST", `/api/transactions/${id}/rules`, { headers: bob.headers, json: { category_id: bob.food.id } }),
    callApi("POST", "/api/transactions", { headers: bob.headers, json: {
      account_id: alice.account, date: "2024-06-01", amount: -1, description: "x" } }),
  ]);
  for (const r of results) assert.equal(r.status, 404);
  assert.equal((await alice.scope.store.transactions.find(id))?.categoryId, null);
  assert.equal((await changes(bob.scope)).length, 0);
});

test("IDEMPOTENCY: A REPLAYED PATCH DOES NOT LOG TWICE", async () => {
  const o = await owner();
  const h = { ...o.headers, "idempotency-key": "t1" };
  await patch(h, o.imported, { is_internal: true });
  const again = await patch(h, o.imported, { is_internal: true });
  assert.equal(again.headers.get("idempotent-replayed"), "true");
  assert.equal((await changes(o.scope)).length, 1);
});

test("THE DRAWER'S WRITE OVER HTTP (khipu-private#419): A DRY RUN MEASURES TOTALS AND STORES NOTHING; FUTURE NEEDS khipu.rules.write", async () => {
  const o = await owner();
  const url = `/api/transactions/${o.imported}/categorisations`;
  const dry = await callApi("POST", `${url}?dry_run=true`, {
    headers: o.headers, json: { apply_to: "ONE", category_id: o.food.id },
  });
  assert.equal(dry.status, 200);
  const body = dry.body as { ids: number[]; dry_run?: boolean; totals_delta: Array<{ bucket: string; before: number; after: number }> };
  assert.deepEqual(body.ids, [o.imported]);
  assert.equal(body.dry_run, true);
  assert.deepEqual(body.totals_delta.map((d) => [d.bucket, d.before, d.after]),
    [["UNCATEGORISED", -100, 0], ["VARIABLE", 0, -100]]);
  assert.equal((await o.scope.store.transactions.find(o.imported))?.categoryId, null);

  const real = await callApi("POST", url, { headers: o.headers, json: { apply_to: "FUTURE", category_id: o.food.id } });
  assert.equal(real.status, 200);
  assert.equal((await o.scope.store.rules.list()).length, 1);
  assert.equal((await o.scope.store.transactions.find(o.imported))?.categoryId, o.food.id);

  const noRules = await owner(["khipu.transactions.write"]);
  const denied = await callApi("POST", `/api/transactions/${noRules.imported}/categorisations`, {
    headers: noRules.headers, json: { apply_to: "FUTURE", category_id: noRules.food.id },
  });
  assert.equal(denied.status, 403);
  assert.equal((await noRules.scope.store.rules.list()).length, 0);
});
