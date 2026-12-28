import assert from "node:assert/strict";
import { before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { createCategory } from "@/lib/categories";
import { createToken } from "@/services/tokens";
import { sessionContext, systemContext, type Ctx, type Permission } from "@/services/operation";
import { getTransaction, listTransactions, replaceTransactionSplits } from "@/services/transactions";
import { loadDemo } from "../../../scripts/demo/load";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   GET /transactions/{id} THROUGH THE REAL DISPATCHER (#195). The row is the one the
   list returns, plus how it is filed. The drawer reads the same Operation, so
   what is proved here is that the wire says what that Operation said, over the
   demo household, and that each part of the filing is the stored fact.
--------------------------------------------------------------------------- */

const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` });

async function owner(permissions: Permission[] = ["khipu.transactions.read"]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `txd-${scope.userId}@example.invalid` });
  const secret = (await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "t", permissions })).secret;
  return { scope, secret };
}

async function account(o: Awaited<ReturnType<typeof owner>>, name: string) {
  return (await o.scope.store.accounts.create({
    sourceKey: `manual-${name}-${o.scope.userId}`, name, institution: null, kind: "checking", currency: "EUR",
  })).id;
}

type Wire = {
  id: number; category_id: string | null; is_internal: boolean;
  filing: {
    merchant: string; filed_by: string; merchant_matches: number; bucket: string | null;
    rule: { id: number; pattern: string; author: string; confirmed: boolean } | null;
    transfer: { reason: string | null; peer_account_id: string | null } | null;
    splits: Array<{ category_id: string | null; amount: number; note: string | null }>;
  };
};

const get = async (secret: string, id: number) =>
  callApi("GET", `/api/transactions/${id}`, { headers: bearer(secret) });

test("A ROW FILED BY A RULE NAMES THE RULE AND THE BUCKET", async () => {
  const o = await owner();
  const main = await account(o, "Main");
  const rent = await createCategory(o.scope, `Rent ${o.scope.userId}`, "fixed");
  const rule = await o.scope.store.rules.create({ pattern: "Landlord", categoryId: rent.id, matchField: "description", priority: 50 });
  const row = await o.scope.store.transactions.create({
    accountId: main, date: "2024-05-01", amount: -900, currency: "EUR", description: "May rent",
    counterparty: "Landlord", externalId: "r1", categoryId: rent.id, ruleId: rule.id,
  });

  const r = await get(o.secret, row.id);
  assert.equal(r.status, 200);
  const body = r.body as Wire;
  assert.equal(body.category_id, rent.id);
  assert.deepEqual(body.filing, {
    merchant: "Landlord", filed_by: "RULE", merchant_matches: 1, bucket: "FIXED",
    rule: { id: rule.id, pattern: "Landlord", author: "READER", confirmed: rule.confirmed },
    transfer: null, splits: [],
  });
});

test("A PAIRED TRANSFER NAMES ITS PEER ACCOUNT, AND A SPLIT ROW CARRIES ITS PARTS", async () => {
  const o = await owner();
  const main = await account(o, "Main");
  const other = await account(o, "Other");
  const food = await createCategory(o.scope, `Food ${o.scope.userId}`, "variable");
  const moved = await o.scope.store.transactions.create({
    accountId: main, date: "2024-05-02", amount: -100, currency: "EUR", description: "To savings", externalId: "t1",
    isInternal: true, internalReason: "netting", transferPeerAccountId: other,
  });
  const split = await o.scope.store.transactions.create({
    accountId: main, date: "2024-05-03", amount: -30, currency: "EUR", description: "Market", externalId: "s1",
  });
  await replaceTransactionSplits(sessionContext(o.scope), {
    id: split.id, parts: [{ categoryId: food.id, amount: -20 }, { categoryId: null, amount: -10, note: "soap" }],
  });

  const t = (await get(o.secret, moved.id)).body as Wire;
  assert.equal(t.filing.filed_by, "INTERNAL");
  assert.deepEqual(t.filing.transfer, { reason: "NETTING", peer_account_id: other });
  assert.equal(t.filing.bucket, null);

  const s = (await get(o.secret, split.id)).body as Wire;
  assert.equal(s.filing.bucket, null);
  assert.deepEqual(s.filing.splits, [
    { category_id: food.id, amount: -20, note: null },
    { category_id: null, amount: -10, note: "soap" },
  ]);
});

test("AN ID OUTSIDE THE CALLER'S SCOPE IS A 404 PROBLEM, AND THE PERMISSION IS REQUIRED", async () => {
  const mine = await owner();
  const theirs = await owner();
  const row = await theirs.scope.store.transactions.create({
    accountId: await account(theirs, "Main"), date: "2024-05-01", amount: -1, currency: "EUR",
    description: "Secret", externalId: "x1",
  });
  for (const id of [row.id, 999_999_999]) {
    const r = await get(mine.secret, id);
    assert.equal(r.status, 404);
    assert.match(r.headers.get("content-type") ?? "", /problem\+json/);
  }
  const without = await owner(["khipu.rules.read"]);
  assert.equal((await get(without.secret, row.id)).status, 403);
});

/* ------------------------------ the demo household ------------------------- */

let demo: Ctx;
let demoSecret: string;

before(async () => {
  const o = await owner();
  demo = systemContext(o.scope);
  demoSecret = o.secret;
  await loadDemo(demo, { today: new Date().toISOString().slice(0, 10) });
});

test("OVER THE DEMO HOUSEHOLD THE WIRE SAYS WHAT THE DRAWER'S OPERATION SAYS", async () => {
  const { rows } = await listTransactions(demo, { filter: {}, limit: 200 });
  const seen = new Set<string>();
  for (const listed of rows) {
    const read = await getTransaction(demo, { id: listed.id });
    if (seen.has(read.filing.filedBy)) continue;
    seen.add(read.filing.filedBy);
    const r = await get(demoSecret, listed.id);
    assert.equal(r.status, 200);
    const body = r.body as Wire;
    assert.equal(body.id, listed.id);
    assert.equal(body.category_id, listed.categoryId);
    assert.equal(body.filing.merchant, read.filing.merchant);
    assert.equal(body.filing.filed_by, read.filing.filedBy.toUpperCase());
    assert.equal(body.filing.merchant_matches, read.filing.merchantMatches);
    assert.equal(body.filing.rule?.id, read.filing.rule?.id);
  }
  assert.ok(seen.has("rule") && seen.size >= 2, `only saw ${[...seen].join(", ")}`);
});
