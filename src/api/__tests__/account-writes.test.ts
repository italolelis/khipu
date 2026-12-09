import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   ACCOUNT WRITES OVER HTTP (khipu-private#241), through `callApi`, so every response is also
   checked against the spec. This is the file later write tickets copy from, and
   the conventions it pins are the ones they inherit:

     - `dry_run=true` answers what the real call answers, plus the marker, and
       leaves the store AND the audit log as they were;
     - an `Idempotency-Key` replays on the same request and is `422
       idempotency-key-reused` on a different one;
     - PATCH is a JSON Merge Patch, `application/merge-patch+json`;
     - 201 carries `Location`, 204 carries nothing, and an id that is not the
       token's owner's is 404 for every verb.
--------------------------------------------------------------------------- */

const PROBLEMS = "https://khipu.money/problems/";
const MERGE = "application/merge-patch+json";

async function owner(permissions: Permission[] = ["khipu.accounts.write", "khipu.accounts.read"]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `w-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  const headers = { authorization: `Bearer ${t.secret}` };
  return { scope, tokenId: t.id, headers };
}

/** What tokens did: the audit rows minus the session's own (minting the token is one). */
const changes = async (scope: ReturnType<typeof scopeFor>) =>
  (await scope.store.audit.list(50)).filter((r) => r.actor === "PAT");

const newAccount = { name: "Wallet", kind: "cash", currency: "EUR" };

type Wire = { id: string; name: string; kind: string; currency: string; dry_run?: boolean };

test("CREATE ANSWERS 201 WITH LOCATION, AND AUDITS ONE ROW NAMING THE TOKEN", async () => {
  const { scope, tokenId, headers } = await owner();
  const r = await callApi("POST", "/api/accounts", { headers, json: newAccount });
  assert.equal(r.status, 201);
  const body = r.body as Wire;
  assert.equal(r.headers.get("location"), `/api/accounts/${body.id}`);
  assert.deepEqual([body.name, body.kind, body.currency], ["Wallet", "cash", "EUR"]);
  assert.ok(!("dry_run" in body), "the marker is only on a dry run");

  assert.equal((await scope.store.accounts.list()).length, 1);
  const rows = await changes(scope);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].actor, rows[0].actorId, rows[0].operation, rows[0].target],
    ["PAT", tokenId, "createAccount", `account:${body.id}`]);

  const read = await callApi("GET", `/api/accounts/${body.id}`, { headers });
  assert.equal(read.status, 200);
  assert.equal((await changes(scope)).length, 1, "reads append nothing");
});

test("DRY RUN: THE SAME BODY AS THE REAL CALL PLUS THE MARKER, AND NOTHING STORED OR LOGGED", async () => {
  const { scope, headers } = await owner();
  const dry = await callApi("POST", "/api/accounts?dry_run=true", { headers, json: newAccount });
  assert.equal(dry.status, 201);
  const preview = dry.body as Wire;
  assert.equal(preview.dry_run, true);
  assert.equal((await scope.store.accounts.list()).length, 0);
  assert.equal((await changes(scope)).length, 0);

  const real = await callApi("POST", "/api/accounts", { headers, json: newAccount });
  const { dry_run: _marker, id: _a, ...previewRest } = preview;
  const { id: _b, ...realRest } = real.body as Wire;
  void _marker; void _a; void _b;
  assert.deepEqual(previewRest, realRest);
});

test("DRY RUN IS VALIDATED LIKE THE REAL CALL: A REFUSAL IS A REFUSAL", async () => {
  const { headers } = await owner();
  const r = await callApi("POST", "/api/accounts?dry_run=true", { headers, json: { ...newAccount, kind: "nonsense" } });
  assert.equal(r.status, 422);
  assert.equal((r.body as { type: string }).type, `${PROBLEMS}refused`);
});

test("SAME IDEMPOTENCY-KEY AND BODY REPLAYS: ONE ACCOUNT, ONE AUDIT ROW, SAME ANSWER", async () => {
  const { scope, headers } = await owner();
  const h = { ...headers, "idempotency-key": "create-wallet-1" };
  const first = await callApi("POST", "/api/accounts", { headers: h, json: newAccount });
  const second = await callApi("POST", "/api/accounts", { headers: h, json: newAccount });
  assert.equal(second.status, 201);
  assert.deepEqual(second.body, first.body);
  assert.equal(second.headers.get("location"), first.headers.get("location"));
  assert.equal(first.headers.get("idempotent-replayed"), null);
  assert.equal(second.headers.get("idempotent-replayed"), "true");
  assert.equal((await scope.store.accounts.list()).length, 1);
  assert.equal((await changes(scope)).length, 1);
});

test("SAME IDEMPOTENCY-KEY, DIFFERENT BODY IS 422 idempotency-key-reused", async () => {
  const { scope, headers } = await owner();
  const h = { ...headers, "idempotency-key": "k-reuse" };
  await callApi("POST", "/api/accounts", { headers: h, json: newAccount });
  const r = await callApi("POST", "/api/accounts", { headers: h, json: { ...newAccount, name: "Other" } });
  assert.equal(r.status, 422);
  assert.equal(r.headers.get("content-type"), "application/problem+json");
  assert.equal((r.body as { type: string }).type, `${PROBLEMS}idempotency-key-reused`);
  assert.equal((await scope.store.accounts.list()).length, 1);
});

test("AN IDEMPOTENCY-KEY IS THE OWNER'S: ANOTHER USER'S SAME KEY IS NOT A REPLAY", async () => {
  const a = await owner();
  const b = await owner();
  const key = { "idempotency-key": "shared-key" };
  await callApi("POST", "/api/accounts", { headers: { ...a.headers, ...key }, json: newAccount });
  const r = await callApi("POST", "/api/accounts", { headers: { ...b.headers, ...key }, json: newAccount });
  assert.equal(r.status, 201);
  assert.equal((await b.scope.store.accounts.list()).length, 1);
});

test("A KEY IS NOT ACCEPTED IF IT IS EMPTY OR TOO LONG", async () => {
  const { headers } = await owner();
  for (const key of ["", "x".repeat(256)]) {
    const r = await callApi("POST", "/api/accounts", { headers: { ...headers, "idempotency-key": key }, json: newAccount });
    assert.equal(r.status, 400, `key of length ${key.length}`);
  }
});

test("A WRITE NEEDS THE WRITE PERMISSION: READ-ONLY IS 403 AND LOGS NOTHING", async () => {
  const { scope, headers } = await owner(["khipu.read"]);
  const r = await callApi("POST", "/api/accounts", { headers, json: newAccount });
  assert.equal(r.status, 403);
  assert.equal((await scope.store.accounts.list()).length, 0);
  assert.equal((await changes(scope)).length, 0);
});

test("A BODY THAT BREAKS THE CONTRACT IS 400 BEFORE ANYTHING RUNS", async () => {
  const { scope, headers } = await owner();
  for (const json of [{}, { ...newAccount, currency: "euro" }, { ...newAccount, extra: 1 }, { ...newAccount, name: "" }]) {
    assert.equal((await callApi("POST", "/api/accounts", { headers, json })).status, 400);
  }
  assert.equal((await changes(scope)).length, 0);
});

/* --------------------------------- PATCH --------------------------------- */

async function withAccount() {
  const o = await owner();
  const r = await callApi("POST", "/api/accounts", { headers: o.headers, json: newAccount });
  return { ...o, id: (r.body as Wire).id };
}

const patch = (headers: Record<string, string>, id: string, body: unknown, query = "") =>
  callApi("PATCH", `/api/accounts/${id}${query}`, { headers, raw: { body: JSON.stringify(body), contentType: MERGE } });

test("PATCH IS A MERGE PATCH: A MEMBER LEFT OUT IS UNCHANGED", async () => {
  const { scope, headers, id } = await withAccount();
  const r = await patch(headers, id, { name: "Renamed" });
  assert.equal(r.status, 200);
  const body = r.body as Wire;
  assert.deepEqual([body.name, body.kind, body.currency], ["Renamed", "cash", "EUR"]);
  assert.equal((await scope.store.accounts.find(id))?.name, "Renamed");
  assert.equal((await changes(scope)).length, 2, "create and update");
});

test("OWNERSHIP SHARE IS READ BACK AS IT WAS WRITTEN, AND null IS THE DEFAULT (#47)", async () => {
  /* A field a client can write and never read is one it cannot check, so the
     read carries it: on the PATCH's answer and on a plain GET afterwards. */
  const { headers, id } = await withAccount();
  const before = await callApi("GET", `/api/accounts/${id}`, { headers });
  assert.equal((before.body as { ownership_share: number | null }).ownership_share, null);
  const r = await patch(headers, id, { ownership_share: 0.3 });
  assert.equal((r.body as { ownership_share: number | null }).ownership_share, 0.3);
  const read = await callApi("GET", `/api/accounts/${id}`, { headers });
  assert.equal((read.body as { ownership_share: number | null }).ownership_share, 0.3);
  const cleared = await patch(headers, id, { ownership_share: null });
  assert.equal((cleared.body as { ownership_share: number | null }).ownership_share, null);
});

test("PATCH: null CANNOT REMOVE A REQUIRED MEMBER, AN UNKNOWN MEMBER IS REFUSED, plain JSON IS 415", async () => {
  const { headers, id } = await withAccount();
  assert.equal((await patch(headers, id, { name: null })).status, 400);
  assert.equal((await patch(headers, id, { colour: "red" })).status, 400);
  const plain = await callApi("PATCH", `/api/accounts/${id}`, { headers, json: { name: "x" } });
  assert.equal(plain.status, 415);
  assert.equal((plain.body as { type: string }).type, `${PROBLEMS}unsupported-media-type`);
});

test("AN EMPTY PATCH CHANGES NOTHING AND IS NOT LOGGED AS A WRITE", async () => {
  const { scope, headers, id } = await withAccount();
  const r = await patch(headers, id, {});
  assert.equal(r.status, 200);
  assert.equal((await changes(scope)).length, 1);
});

test("PATCH DRY RUN: THE NEW STATE IS SHOWN, THE STORE KEEPS THE OLD", async () => {
  const { scope, headers, id } = await withAccount();
  const r = await patch(headers, id, { name: "Preview" }, "?dry_run=true");
  assert.equal(r.status, 200);
  assert.deepEqual([(r.body as Wire).name, (r.body as Wire).dry_run], ["Preview", true]);
  assert.equal((await scope.store.accounts.find(id))?.name, "Wallet");
  assert.equal((await changes(scope)).length, 1);
});

test("PATCH IDEMPOTENCY: THE REPLAY DOES NOT APPLY THE EDIT TWICE, A DIFFERENT PATCH IS REFUSED", async () => {
  const { headers, id } = await withAccount();
  const h = { ...headers, "idempotency-key": "p1" };
  const a = await patch(h, id, { name: "One" });
  await patch(headers, id, { name: "Two" });
  const replay = await patch(h, id, { name: "One" });
  assert.deepEqual(replay.body, a.body, "the stored answer, not a fresh one");
  const other = await patch(h, id, { name: "Three" });
  assert.equal(other.status, 422);
  assert.equal((other.body as { type: string }).type, `${PROBLEMS}idempotency-key-reused`);
});

/* --------------------------------- DELETE -------------------------------- */

test("DELETE ANSWERS 200 WITH WHAT WENT; ITS DRY RUN ANSWERS THE SAME PLUS dry_run, AND DELETES NOTHING", async () => {
  const { scope, headers, id } = await withAccount();
  const dry = await callApi("DELETE", `/api/accounts/${id}?dry_run=true`, { headers });
  assert.equal(dry.status, 200);
  assert.deepEqual(dry.body, {
    deleted: { id, note: "Deleted Wallet and 0 transactions.", effects: { transactions: 0, balances: 0, holdings: 0 } },
    dry_run: true,
  });
  assert.equal(dry.headers.get("dry-run"), "true");
  assert.equal((await scope.store.accounts.list()).length, 1);
  assert.equal((await changes(scope)).length, 1);

  const real = await callApi("DELETE", `/api/accounts/${id}`, { headers });
  assert.equal(real.status, 200);
  assert.deepEqual((real.body as { deleted: { id: string } }).deleted.id, id);
  assert.equal("dry_run" in (real.body as object), false, "a real delete carries no dry-run marker");
  assert.equal(real.headers.get("dry-run"), null);
  assert.equal((await scope.store.accounts.list()).length, 0);
  const rows = await changes(scope);
  assert.equal(rows[0].operation, "deleteAccount");
  assert.equal((await callApi("GET", `/api/accounts/${id}`, { headers })).status, 404);
});

test("DELETE REPLAYS UNDER ITS KEY: THE SECOND CALL IS 200 AND NOT A 404", async () => {
  const { headers, id } = await withAccount();
  const h = { ...headers, "idempotency-key": "d1" };
  assert.equal((await callApi("DELETE", `/api/accounts/${id}`, { headers: h })).status, 200);
  assert.equal((await callApi("DELETE", `/api/accounts/${id}`, { headers: h })).status, 200);
  assert.equal((await callApi("DELETE", `/api/accounts/${id}`, { headers })).status, 404, "without the key it is gone");
});

test("ANOTHER USER'S ACCOUNT IS 404 FOR PATCH AND DELETE, AND IS UNTOUCHED", async () => {
  const alice = await withAccount();
  const bob = await owner();
  const p = await patch(bob.headers, alice.id, { name: "mine now" });
  assert.equal(p.status, 404);
  assert.equal((p.body as { type: string }).type, `${PROBLEMS}not-found`);
  assert.equal((await callApi("DELETE", `/api/accounts/${alice.id}`, { headers: bob.headers })).status, 404);
  assert.equal((await alice.scope.store.accounts.find(alice.id))?.name, "Wallet");
  assert.equal((await changes(bob.scope)).length, 0, "a 404 is not a write");
});
