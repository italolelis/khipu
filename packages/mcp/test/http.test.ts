import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { catchAll } from "@/api/__tests__/harness";
import { createCategory } from "@/lib/categories";
import { scopeFor } from "@/lib/scope";
import { sessionContext, type Permission } from "@/services/operation";
import { createToken } from "@/services/tokens";
import { createHttpApp, listen, type HttpApp, type HttpOptions } from "../src/http.js";

/* ---------------------------------------------------------------------------
   STREAMABLE HTTP (khipu-private#277). Two layers: the app's `fetch` called in-process with
   `Request`s (the gate: token, Host, Origin, method, body), and the SDK's own client
   pointed at it (what an agent sees: tool lists, isolation, a preview then a confirm).
   One test goes through a real socket on an ephemeral port. Invented values only.
--------------------------------------------------------------------------- */

const viaRoute = async (request: Request) => catchAll(request.method)(request.clone());

const app = (options: Partial<HttpOptions> = {}): HttpApp =>
  createHttpApp({ url: "http://khipu.test", fetch: viaRoute, ...options });

async function owner(permissions: Permission[]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `http-${scope.userId}@example.invalid` });
  const created = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: `http-${scope.userId}`, permissions });
  return { scope, token: created.secret, name: `http-${scope.userId}` };
}

const URL_ = "http://127.0.0.1:3333/mcp";
const rpc = (extra: Record<string, string> = {}, init: RequestInit = {}) =>
  new Request(URL_, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...extra },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    ...init,
  });

async function connect(a: Pick<HttpApp, "fetch">, token: string, url = URL_) {
  const client = new Client({ name: "http-test", version: "0.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: (input, init) => a.fetch(new Request(input, init)),
  }));
  return client;
}

test("NO TOKEN, OR A MALFORMED ONE, IS A 401 WITH WWW-Authenticate BEFORE ANYTHING RUNS", async () => {
  const calls: string[] = [];
  const a = app({ fetch: async (r) => { calls.push(r.url); return viaRoute(r); } });
  for (const headers of [{} as Record<string, string>, { authorization: "Bearer" }, { authorization: "Bearer " }, { authorization: "Basic abc" }, { authorization: "Bearer a b" }]) {
    const r = await a.fetch(rpc(headers));
    assert.equal(r.status, 401, JSON.stringify(headers));
    assert.equal(r.headers.get("www-authenticate"), "Bearer");
  }
  const query = await a.fetch(new Request(`${URL_}?token=khipu_pat_EXAMPLE`, { method: "POST", body: "{}" }));
  assert.equal(query.status, 401, "a token in the query string is never read");
  assert.deepEqual(calls, [], "the API was never asked");
  await a.close();
});

test("A DISALLOWED Host OR Origin IS A 403, AN ABSENT Origin IS FINE, AND CONFIGURED ONES ARE HONOURED", async () => {
  const { token } = await owner(["khipu.read"]);
  const auth = { authorization: `Bearer ${token}` };
  const a = app();
  assert.equal((await a.fetch(rpc({ ...auth, host: "evil.example" }))).status, 403);
  assert.equal((await a.fetch(rpc({ ...auth, host: "evil.example:3333" }))).status, 403);
  assert.equal((await a.fetch(rpc({ ...auth, origin: "https://evil.example" }))).status, 403);
  assert.equal((await a.fetch(rpc({ ...auth, origin: "null" }))).status, 403);
  assert.equal((await a.fetch(rpc({ ...auth, host: "localhost:3333", origin: "http://localhost:5173" }))).status, 200);
  assert.equal((await a.fetch(rpc({ ...auth, host: "[::1]:3333" }))).status, 200);
  assert.equal((await a.fetch(rpc({ host: "evil.example" }))).status, 403, "Host is judged before the token");
  await a.close();

  const remote = app({ allowedHosts: ["mcp.khipu.example"], allowedOrigins: ["https://app.khipu.example"] });
  assert.equal((await remote.fetch(rpc({ ...auth, host: "mcp.khipu.example", origin: "https://app.khipu.example" }))).status, 200);
  assert.equal((await remote.fetch(rpc({ ...auth, host: "localhost" }))).status, 403, "the default is replaced, not extended");
  assert.equal((await remote.fetch(rpc({ ...auth, host: "mcp.khipu.example", origin: "http://localhost:3000" }))).status, 403);
  await remote.close();
});

test("GET AND DELETE ARE 405, AND OTHER PATHS ARE 404", async () => {
  const a = app();
  for (const method of ["GET", "DELETE", "PUT"]) {
    const r = await a.fetch(new Request(URL_, { method, headers: { authorization: "Bearer x" } }));
    assert.equal(r.status, 405, method);
    assert.equal(r.headers.get("allow"), "POST");
  }
  assert.equal((await a.fetch(new Request("http://127.0.0.1:3333/other", { method: "POST" }))).status, 404);
  await a.close();
});

test("A BODY OVER THE CAP IS A 413", async () => {
  const { token } = await owner(["khipu.read"]);
  const a = app({ maxBodyBytes: 64 });
  const r = await a.fetch(rpc({ authorization: `Bearer ${token}` }, { body: JSON.stringify({ pad: "x".repeat(500) }) }));
  assert.equal(r.status, 413);
  await a.close();
});

test("TWO TOKENS SEE THEIR OWN TOOL LISTS AND THEIR OWN DATA, AND import_statement IS NEVER LISTED", async () => {
  const a = app();
  const reader = await owner(["khipu.accounts.read"]);
  const writer = await owner(["khipu.accounts.read", "khipu.rules.write"]);
  for (const [o, n] of [[reader, "Reader Main"], [writer, "Writer Main"]] as const) {
    await o.scope.store.accounts.create({ sourceKey: `h-${o.scope.userId}`, name: n, institution: null, kind: "checking", currency: "EUR" });
  }
  const c1 = await connect(a, reader.token);
  const c2 = await connect(a, writer.token);
  try {
    const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name);
    const n1 = await names(c1);
    const n2 = await names(c2);
    assert.ok(!n1.includes("create_rule") && n2.includes("create_rule"));
    for (const n of [n1, n2]) assert.ok(!n.includes("import_statement"), "stdio only");

    const accounts = async (c: Client) => JSON.stringify((await c.callTool({ name: "list_accounts", arguments: {} })).structuredContent);
    const [r1, r2] = [await accounts(c1), await accounts(c2)];
    assert.match(r1, /Reader Main/); assert.doesNotMatch(r1, /Writer Main/);
    assert.match(r2, /Writer Main/); assert.doesNotMatch(r2, /Reader Main/);
    const who = async (c: Client) => (await c.callTool({ name: "whoami", arguments: {} })).structuredContent as { name: string };
    assert.equal((await who(c1)).name, reader.name);
    assert.equal((await who(c2)).name, writer.name);
  } finally { await c1.close(); await c2.close(); await a.close(); }
});

test("A WELL-FORMED BUT BOGUS TOKEN IS A 401 BEFORE ANY TOOL RUNS, AND AN UNREACHABLE KHIPU IS A 503", async () => {
  const a = app();
  const r = await a.fetch(rpc({ authorization: "Bearer khipu_pat_EXAMPLE-not-a-real-token" }));
  assert.equal(r.status, 401);
  assert.equal(r.headers.get("www-authenticate"), "Bearer");
  await a.close();

  const down = app({ fetch: async () => { throw new Error("connection refused"); } });
  assert.equal((await down.fetch(rpc({ authorization: "Bearer khipu_pat_EXAMPLE" }))).status, 503);
  await down.close();
  const failing = app({ fetch: async () => new Response("{}", { status: 500 }) });
  assert.equal((await failing.fetch(rpc({ authorization: "Bearer khipu_pat_EXAMPLE" }))).status, 503);
  await failing.close();
});

test("AN UNAUTHENTICATED REQUEST WITH A LARGE BODY IS REFUSED WITHOUT THE BODY BEING READ", async () => {
  const a = app({ maxBodyBytes: 64 });
  for (const authorization of [undefined, "Bearer khipu_pat_EXAMPLE-not-a-real-token"]) {
    let pulled = false;
    const body = new ReadableStream<Uint8Array>({ pull(controller) { pulled = true; controller.enqueue(new Uint8Array(1024)); } }, { highWaterMark: 0 });
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (authorization) headers.authorization = authorization;
    const r = await a.fetch(new Request(URL_, { method: "POST", headers, body, duplex: "half" } as RequestInit));
    assert.equal(r.status, 401);
    assert.equal(pulled, false, "the body stream was never read");
    await body.cancel().catch(() => undefined);
  }
  await a.close();
});

test("Host IS PARSED, NOT SPLIT: userinfo, other hosts, other ports and malformed values are refused", async () => {
  const { token } = await owner(["khipu.read"]);
  const auth = { authorization: `Bearer ${token}` };
  const a = app();
  for (const host of ["localhost:x@evil.com", "evil.com", "evil.com:3333", "localhost@evil.com", "localhost/evil", "localhost:abc"]) {
    assert.equal((await a.fetch(rpc({ ...auth, host }))).status, 403, host);
  }
  for (const host of ["LOCALHOST:3333", "[::1]:3333", "[::1]", "127.0.0.1:9"]) {
    assert.equal((await a.fetch(rpc({ ...auth, host }))).status, 200, host);
  }
  await a.close();

  const pinned = app({ allowedHosts: ["mcp.khipu.example:8443"] });
  assert.equal((await pinned.fetch(rpc({ ...auth, host: "MCP.Khipu.Example:8443" }))).status, 200);
  assert.equal((await pinned.fetch(rpc({ ...auth, host: "mcp.khipu.example:9" }))).status, 403, "wrong port");
  assert.equal((await pinned.fetch(rpc({ ...auth, host: "mcp.khipu.example" }))).status, 403, "no port, pinned entry");
  await pinned.close();
});

test("A WRITE PREVIEWS THEN CONFIRMS OVER HTTP, AND THE HANDLE ONLY WORKS FOR ITS OWN TOKEN", async () => {
  const a = app();
  const o = await owner(["khipu.transactions.write"]);
  const other = await owner(["khipu.transactions.write"]);
  const account = (await o.scope.store.accounts.create({ sourceKey: `hw-${o.scope.userId}`, name: "Main", institution: null, kind: "checking", currency: "EUR" })).id;
  const food = await createCategory(o.scope, `Food ${o.scope.userId}`, "variable");
  const tx = await o.scope.store.transactions.create({
    accountId: account, date: "2024-05-01", amount: -100, currency: "EUR", description: "SUPERMARKT 42", counterparty: "Supermarkt", externalId: "e-1",
  });
  const c = await connect(a, o.token);
  const args = { transaction_id: tx.id, category_id: food.id };
  try {
    const preview = (await c.callTool({ name: "categorise_transaction", arguments: args })).structuredContent as { status: string; confirmation: string };
    assert.equal(preview.status, "PREVIEW");
    assert.equal((await o.scope.store.transactions.find(tx.id))?.categoryId ?? null, null, "a preview writes nothing");

    const stranger = await connect(a, other.token);
    const refused = await stranger.callTool({ name: "categorise_transaction", arguments: { ...args, confirm: preview.confirmation } });
    assert.equal(refused.isError, true, "another token cannot present the handle");
    await stranger.close();

    const done = await c.callTool({ name: "categorise_transaction", arguments: { ...args, confirm: preview.confirmation } });
    assert.notEqual(done.isError, true);
    assert.equal((await o.scope.store.transactions.find(tx.id))?.categoryId, food.id);
  } finally { await c.close(); await a.close(); }
});

test("OVER A REAL SOCKET: bind, authenticate, list tools, and refuse a GET and an oversize body", async () => {
  const { token } = await owner(["khipu.read"]);
  const running = await listen(app(), { host: "127.0.0.1", port: 0 });
  try {
    const base = `http://127.0.0.1:${running.port}/mcp`;
    assert.equal((await fetch(base, { method: "POST", body: "{}" })).status, 401);
    assert.equal((await fetch(base, { method: "GET", headers: { authorization: `Bearer ${token}` } })).status, 405);
    const c = new Client({ name: "socket", version: "0.0.0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(base), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    assert.ok((await c.listTools()).tools.some((t) => t.name === "get_net_worth"));
    const r = await c.callTool({ name: "whoami", arguments: {} });
    assert.notEqual(r.isError, true);
    await c.close();
    const big = await fetch(base, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "x".repeat(2 * 1024 * 1024) });
    assert.equal(big.status, 413);
  } finally { await running.close(); }
});

test("GET /live ANSWERS 200 WITH NO TOKEN AND ANY Host, WITHOUT CALLING THE API, AND /mcp IS STILL GATED", async () => {
  let calls = 0;
  const a = app({ fetch: async () => { calls++; throw new Error("the API must not be called"); } });
  for (const host of ["10.1.2.3:3333", "evil.example", "localhost"]) {
    const r = await a.fetch(new Request("http://127.0.0.1:3333/live", { headers: { host } }));
    assert.equal(r.status, 200, host);
    assert.deepEqual(await r.json(), { status: "live" });
  }
  assert.equal(calls, 0);
  assert.equal((await a.fetch(new Request("http://127.0.0.1:3333/live", { method: "POST" }))).status, 404, "only GET");
  assert.equal((await a.fetch(rpc({ host: "10.1.2.3:3333" }))).status, 403, "/mcp keeps its Host gate");
  assert.equal((await a.fetch(rpc())).status, 401, "/mcp keeps its token gate");
  assert.equal(calls, 0);
});
