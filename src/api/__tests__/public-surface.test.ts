import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { globSync } from "node:fs";
import { NextRequest } from "next/server";

/* ---------------------------------------------------------------------------
   WHAT `/api` EXPOSES WITHOUT A SESSION, AND THAT THE LOGIN PROXY LETS IT PASS.
   khipu-private#239: "GET /api, /api/docs and /api/openapi.yaml respond without a session,
   also with Auth0 configured".

   The proxy exempts a PREFIX, which its own header warns against; what makes it
   safe is that every route under `/api` either authenticates itself or is a
   document with no data. So this file pins the whole list of route files there:
   a new file under `src/app/api` fails here until somebody has decided, in this
   list, which of the two it is.

   The mock is installed before `@/proxy` is imported, dynamically, for the
   reason spelled out in `benchmark-options.test.ts`: a static import is hoisted
   above `mock.module`, the real client loads, and `authEnabled` is false — in
   which case every assertion below passes against a proxy that gates nothing.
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

const { proxy, isApiPath } = await import("@/proxy");

const visit = (path: string) => proxy(new NextRequest(`http://khipu.test${path}`));

test("WITH AUTH0 CONFIGURED, A VISITOR WITH NO SESSION STILL GETS A PAGE REDIRECTED (the control)", async () => {
  sessionLookups = 0;
  assert.ok(redirectsToLogin(await visit("/accounts")), "the proxy no longer gates pages; the assertions below prove nothing");
  assert.equal(sessionLookups, 1);
});

for (const path of ["/api", "/api/", "/api/docs", "/api/docs/redoc.js", "/api/openapi.yaml", "/api/accounts?limit=5"]) {
  test(`${path} passes the proxy with no session, and never asks for one`, async () => {
    sessionLookups = 0;
    const res = await visit(path);
    assert.ok(!redirectsToLogin(res), `${path} was redirected to the login page`);
    assert.equal(sessionLookups, 0);
    // And Auth0's middleware did not run: a bearer API has no cookie to refresh.
    assert.equal(res.headers.get("x-auth0"), null);
  });
}

for (const path of ["/apiary", "/apis", "/application", "/api-docs", "/accounts/api"]) {
  test(`${path} is NOT the API: the exemption is on a segment boundary`, async () => {
    assert.equal(isApiPath(path), false);
    assert.ok(redirectsToLogin(await visit(path)), `${path} should still need a session`);
  });
}

test("THE ROUTE FILES UNDER /api ARE EXACTLY THE ONES DECIDED ON, so a new one is a decision", () => {
  const files = globSync("src/app/api/**/route.ts").sort();
  assert.deepEqual(files, [
    // Authenticates in src/api/dispatch.ts before any operation not marked `security: []`.
    "src/app/api/[[...path]]/route.ts",
    // The rendered reference. Carries no data.
    "src/app/api/docs/redoc.js/route.ts",
    "src/app/api/docs/route.ts",
    // The contract itself. Carries no data.
    "src/app/api/openapi.yaml/route.ts",
  ]);
});
