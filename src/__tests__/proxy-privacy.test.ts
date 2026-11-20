import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { NextRequest } from "next/server";

/* ---------------------------------------------------------------------------
   /privacy IS READABLE WITH NO SESSION, AND NOTHING ELSE IS ALONG WITH IT. khipu-private#308.

   A privacy page behind the login is no use to the person deciding whether to
   sign up. The proxy exempts the one literal path, so this pins both halves:
   it passes with Auth0 configured and no session, and the neighbours that a
   sloppier prefix match would have let through still redirect.

   The mock is installed before `@/proxy` is imported, dynamically, for the
   reason spelled out in `api/__tests__/public-surface.test.ts`: a static import
   is hoisted above `mock.module`, `authEnabled` is false, and every assertion
   passes against a proxy that gates nothing.
--------------------------------------------------------------------------- */

const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";

let sessionLookups = 0;
const redirectsToLogin = (res: Response) =>
  res.status >= 300 && res.status < 400 && (res.headers.get("location") ?? "").startsWith("http://khipu.test/login");

mock.module("@/lib/auth0", {
  ...({ [EXPORTS_KEY]: {
    authEnabled: true,
    auth0: {
      middleware: async () => new Response(null, { headers: { "x-auth0": "ran" } }),
      getSession: async () => { sessionLookups++; return null; },
    },
  } } as Parameters<typeof mock.module>[1]),
});

const { proxy } = await import("@/proxy");
const visit = (path: string) => proxy(new NextRequest(`http://khipu.test${path}`));

test("THE CONTROL: with Auth0 configured, a page with no session redirects to sign-in", async () => {
  assert.ok(redirectsToLogin(await visit("/accounts")),
    "the proxy no longer gates pages; the assertions below prove nothing");
});

test("/privacy passes with no session and never asks for one", async () => {
  sessionLookups = 0;
  const res = await visit("/privacy");
  assert.ok(!redirectsToLogin(res), "/privacy was redirected to sign-in");
  assert.equal(sessionLookups, 0);
});

for (const path of ["/privacy/x", "/privacy-policy", "/privacyx", "/accounts/privacy", "/settings", "/"]) {
  test(`${path} is NOT the privacy page: the exemption is one literal path`, async () => {
    assert.ok(redirectsToLogin(await visit(path)), `${path} should still need a session`);
  });
}
