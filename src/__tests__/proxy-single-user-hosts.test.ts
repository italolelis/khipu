import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { NextRequest } from "next/server";

/* ---------------------------------------------------------------------------
   SINGLE-USER MODE ANSWERS ONLY TO ITS OWN NAMES (X-b0ab212816). The proxy is where the
   request first meets Khipu, and in this mode nothing after it asks who is calling, so a
   rebound hostname got the dashboard. The policy is `lib/auth/hosts.ts`; this proves the
   proxy applies it, before a page runs, and only in this mode.

   `@/lib/auth0` is mocked before `@/proxy` is imported, for the reason in
   `proxy-privacy.test.ts`: a hoisted static import would read the real environment.
--------------------------------------------------------------------------- */

const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
mock.module("@/lib/auth0", {
  ...({ [EXPORTS_KEY]: {
    authEnabled: false,
    auth0: { middleware: async () => new Response(null), getSession: async () => null },
  } } as Parameters<typeof mock.module>[1]),
});

const { proxy } = await import("@/proxy");
const visit = (url: string, headers: Record<string, string> = {}, method = "GET") =>
  proxy(new NextRequest(url, { method, headers }));

test("the owner's own addresses reach the app", async () => {
  for (const url of ["http://localhost:3000/", "http://127.0.0.1:3000/accounts", "http://[::1]:3000/"]) {
    const res = await visit(url);
    assert.equal(res.status, 200, url);
    assert.equal(res.headers.get("x-middleware-next"), "1", `${url} was not passed on`);
  }
});

test("THE REBINDING: another hostname is refused before any page runs", async () => {
  const res = await visit("http://attacker.example:3000/", { host: "attacker.example:3000" });
  assert.equal(res.status, 421);
  assert.notEqual(res.headers.get("x-middleware-next"), "1");
  assert.match(await res.text(), /KHIPU_ALLOWED_HOSTS/);
  assert.equal(res.headers.get("content-type")?.startsWith("text/plain"), true);
});

test("a foreign Origin on a state-changing request is refused even at an expected host", async () => {
  const res = await visit("http://localhost:3000/accounts",
    { host: "localhost:3000", origin: "https://attacker.example", "next-action": "x" }, "POST");
  assert.equal(res.status, 421);
});

test("the probes answer whatever the name, so an orchestrator can reach them by IP", async () => {
  for (const path of ["/live", "/ready"]) {
    const res = await visit(`http://10.1.2.3:3000${path}`, { host: "10.1.2.3:3000" });
    assert.equal(res.headers.get("x-middleware-next"), "1", path);
  }
});
