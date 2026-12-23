import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { createCategory } from "@/lib/categories";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   GET /transactions THROUGH THE REAL DISPATCHER (khipu-private#243). Every response is also
   validated against the spec by the harness. What is proved at the wire: the
   `next` links walk every row once across date ties, count and totals are the
   filtered set's, every bad filter is a 400 naming its `query.<field>`, a token
   without the Permission is refused, and another user's rows never appear.
--------------------------------------------------------------------------- */

const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` });

async function owner() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `tx-${scope.userId}@example.invalid` });
  const account = (await scope.store.accounts.create({
    sourceKey: `manual-tx-${scope.userId}`, name: "Main", institution: null, kind: "checking", currency: "EUR",
  })).id;
  const rent = await createCategory(scope, `Rent ${scope.userId}`, "fixed");
  const ids: number[] = [];
  for (let i = 0; i < 23; i++) {
    const row = await scope.store.transactions.create({
      accountId: account, date: `2024-05-0${1 + (i % 3)}`, amount: -(i + 1), currency: "EUR",
      description: `Row ${i}`, externalId: `e-${i}`, categoryId: i % 2 ? rent.id : null,
    });
    ids.push(row.id);
  }
  const token = async (permissions: Permission[]) =>
    (await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "t", permissions })).secret;
  return { scope, account, ids, token, rent };
}

type Page = { items: Array<{ id: number }>; next?: string; count: number; totals: Array<{ currency: string; amount: number }> };

async function walk(path: string, secret: string) {
  const seen: number[] = [];
  let url: string | undefined = path;
  const pages: Page[] = [];
  while (url) {
    const r = await callApi("GET", url, { headers: bearer(secret) });
    assert.equal(r.status, 200);
    const page = r.body as Page;
    pages.push(page);
    seen.push(...page.items.map((i) => i.id));
    url = page.next;
    assert.ok(pages.length < 50);
  }
  return { seen, pages };
}

test("FOLLOWING `next` RETURNS EVERY ROW ONCE, NEWEST FIRST, WITH THE SET'S COUNT AND TOTALS", async () => {
  const o = await owner();
  const secret = await o.token(["khipu.transactions.read"]);
  const { seen, pages } = await walk("/api/transactions?limit=5", secret);
  assert.equal(seen.length, 23);
  assert.equal(new Set(seen).size, 23);
  /* date desc, id desc */
  const byDateThenId = [...o.ids].sort((a, b) => {
    const da = 1 + ((o.ids.indexOf(a)) % 3), db = 1 + ((o.ids.indexOf(b)) % 3);
    return db - da || b - a;
  });
  assert.deepEqual(seen, byDateThenId);
  assert.equal(pages.length, 5);
  for (const p of pages) {
    assert.equal(p.count, 23);
    assert.deepEqual(p.totals, [{ currency: "EUR", amount: -(23 * 24) / 2 }]);
  }
  assert.equal(pages.at(-1)!.next, undefined);
});

test("FILTERS COMBINE, AND COUNT FOLLOWS THEM", async () => {
  const o = await owner();
  const secret = await o.token(["khipu.read"]);
  const q = `account_id=${o.account}&bucket=FIXED&from=2024-05-02&to=2024-05-03&limit=2`;
  const { seen, pages } = await walk(`/api/transactions?${q}`, secret);
  const want = o.ids.filter((_, i) => i % 2 === 1 && i % 3 !== 0);
  assert.deepEqual([...seen].sort(), [...want].sort());
  assert.equal(pages[0]!.count, want.length);
  assert.ok(pages.every((p) => p.next === undefined || p.next.includes("bucket=FIXED")));
});

test("A BAD FILTER IS A 400 NAMING THE FIELD", async () => {
  const o = await owner();
  const h = { headers: bearer(await o.token(["khipu.transactions.read"])) };
  const cases: Array<[string, string]> = [
    ["bucket=WEIRD", "query.bucket"],
    ["from=yesterday", "query.from"],
    ["to=2024-13-45", "query.to"],
    ["from=2024-06-01&to=2024-05-01", "query.from"],
    ["limit=0", "query.limit"],
    ["limit=1000", "query.limit"],
    ["limit=abc", "query.limit"],
    ["cursor=garbage", "query.cursor"],
    ["limt=5", "query"],
  ];
  for (const [qs, field] of cases) {
    const r = await callApi("GET", `/api/transactions?${qs}`, h);
    assert.equal(r.status, 400, qs);
    const body = r.body as { type: string; errors?: Array<{ location: string }> };
    assert.match(body.type, /invalid-request$/);
    assert.ok(body.errors?.some((e) => e.location === field || e.location.startsWith(field)), `${qs} -> ${JSON.stringify(body.errors)}`);
  }
});

test("A CURSOR IS REFUSED UNDER A DIFFERENT FILTER", async () => {
  const o = await owner();
  const h = { headers: bearer(await o.token(["khipu.transactions.read"])) };
  const first = (await callApi("GET", "/api/transactions?limit=2", h)).body as Page;
  const cursor = new URL(first.next!, "http://x").searchParams.get("cursor")!;
  const r = await callApi("GET", `/api/transactions?limit=2&bucket=FIXED&cursor=${cursor}`, h);
  assert.equal(r.status, 400);
  assert.equal((r.body as { errors: Array<{ location: string }> }).errors[0]!.location, "query.cursor");
});

test("A TOKEN WITHOUT THE PERMISSION IS REFUSED, AND NOBODY SEES ANOTHER USER'S ROWS", async () => {
  const a = await owner();
  const b = await owner();
  const narrow = await a.token(["khipu.accounts.read"]);
  assert.equal((await callApi("GET", "/api/transactions", { headers: bearer(narrow) })).status, 403);

  const secret = await b.token(["khipu.transactions.read"]);
  const { seen } = await walk("/api/transactions?limit=100", secret);
  assert.equal(seen.length, 23);
  assert.ok(seen.every((id) => b.ids.includes(id)));
  assert.ok(!seen.some((id) => a.ids.includes(id)));
});

test("A TRANSACTION CARRIES THE COUNTRY ITS SOURCE STATED, AND NULL WHERE IT STATED NONE (#150)", async () => {
  const o = await owner();
  const abroad = await o.scope.store.transactions.create({
    accountId: o.account, date: "2024-06-10", amount: -4.5, currency: "EUR",
    description: "Coffee bar", externalId: "abroad", country: "NL",
  });
  const h = { headers: bearer(await o.token(["khipu.transactions.read"])) };
  const page = (await callApi("GET", "/api/transactions?from=2024-06-01", h)).body as {
    items: Array<{ id: number; country: string | null }>;
  };
  assert.deepEqual(page.items.map((i) => [i.id, i.country]), [[abroad.id, "NL"]]);

  const unstated = (await callApi("GET", "/api/transactions?limit=1&to=2024-05-31", h)).body as {
    items: Array<{ country: string | null }>;
  };
  assert.equal(unstated.items[0]!.country, null, "a row with no stated country says null, not a home country");
});

test("A TRANSACTION CARRIES WHAT A FOREIGN PAYMENT CHARGED, AND NULLS WHERE NOTHING WAS STATED (#151)", async () => {
  const o = await owner();
  const abroad = await o.scope.store.transactions.create({
    accountId: o.account, date: "2024-07-10", amount: -21.37, currency: "EUR",
    description: "Bookshop New York", externalId: "charged-abroad",
    originalAmount: -23, originalCurrency: "USD",
  });
  const h = { headers: bearer(await o.token(["khipu.transactions.read"])) };
  type Item = { id: number; amount: number; original_amount: number | null; original_currency: string | null };
  const page = (await callApi("GET", "/api/transactions?from=2024-07-01", h)).body as { items: Item[] };
  assert.deepEqual(
    page.items.map((i) => [i.id, i.amount, i.original_amount, i.original_currency]),
    [[abroad.id, -21.37, -23, "USD"]],
  );

  const domestic = (await callApi("GET", "/api/transactions?limit=1&to=2024-05-31", h)).body as { items: Item[] };
  assert.equal(domestic.items[0]!.original_amount, null, "a domestic row is not a copy of its own amount");
  assert.equal(domestic.items[0]!.original_currency, null);
});
