import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { Auth0Client } from "@auth0/nextjs-auth0/server";
import { managementEndpoints, sessionClientOptions, signInDomain, tenantDomain } from "@/lib/auth/domains";
import { reauthUrl, SIGN_IN_MAX_AGE_SECONDS } from "@/lib/auth/recent-sign-in";

/* ---------------------------------------------------------------------------
   ONE TENANT, TWO NAMES, AND WHICH ONE EACH CALLER USES (khipu-private#323).

   The login test drives the REAL SDK with the options `src/lib/auth0.ts` passes
   it, and answers OIDC discovery from a stub, so what is asserted is where the
   browser is actually sent, not what a helper returns.
--------------------------------------------------------------------------- */

const TENANT = "tenant.eu.auth0.example";
const CUSTOM = "login.khipu.example";

function discovery(domain: string) {
  return {
    issuer: `https://${domain}/`,
    authorization_endpoint: `https://${domain}/authorize`,
    token_endpoint: `https://${domain}/oauth/token`,
    jwks_uri: `https://${domain}/.well-known/jwks.json`,
    end_session_endpoint: `https://${domain}/oidc/logout`,
    response_types_supported: ["code"],
  };
}

async function loginRedirect(env: Record<string, string | undefined>, path = "/auth/login"): Promise<URL> {
  const asked: string[] = [];
  const client = new Auth0Client({
    ...sessionClientOptions(env),
    clientId: "web-client", clientSecret: "web-secret",
    secret: "a-session-secret-of-at-least-thirty-two-characters",
    appBaseUrl: "http://localhost:3000",
    customFetch: async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      asked.push(url.host);
      return Response.json(discovery(url.host));
    },
  });
  const res = await client.middleware(new NextRequest(`http://localhost:3000${path}`));
  const location = res.headers.get("location");
  assert.ok(location, `the login route redirects (status ${res.status})`);
  assert.deepEqual([...new Set(asked)], [new URL(location).host], "discovery asked the domain it then redirected to");
  return new URL(location);
}

test("WITH A CUSTOM DOMAIN, /auth/login SENDS THE BROWSER TO IT, AND THE MANAGEMENT API STAYS ON THE TENANT", async () => {
  const env = { AUTH0_DOMAIN: TENANT, AUTH0_CUSTOM_DOMAIN: CUSTOM };

  const to = await loginRedirect(env);
  assert.equal(`${to.origin}${to.pathname}`, `https://${CUSTOM}/authorize`);

  /* Through the custom domain Auth0 answers this audience with a 403, "Service
     not enabled within domain" — measured on the live tenant. */
  assert.deepEqual(managementEndpoints(env), {
    tokenUrl: `https://${TENANT}/oauth/token`,
    audience: `https://${TENANT}/api/v2/`,
    apiBase: `https://${TENANT}/api/v2`,
  });
});

test("WITHOUT A CUSTOM DOMAIN, SIGN-IN AND THE MANAGEMENT API BOTH USE AUTH0_DOMAIN, AS BEFORE", async () => {
  for (const env of [{ AUTH0_DOMAIN: TENANT }, { AUTH0_DOMAIN: TENANT, AUTH0_CUSTOM_DOMAIN: "  " }]) {
    const to = await loginRedirect(env);
    assert.equal(`${to.origin}${to.pathname}`, `https://${TENANT}/authorize`);
    assert.equal(managementEndpoints(env)?.audience, `https://${TENANT}/api/v2/`);
  }
});

test("THE DOMAIN IS READ WHEN A REQUEST ASKS, NOT WHEN THE CLIENT IS BUILT", async () => {
  /* A standalone build evaluates `src/lib/auth0.ts` with no environment at all; the
     SDK's own default is a lazy read for exactly that reason, and this keeps it. */
  const env: Record<string, string | undefined> = {};
  const options = sessionClientOptions(env);
  env.AUTH0_DOMAIN = TENANT;
  env.AUTH0_CUSTOM_DOMAIN = CUSTOM;
  const to = await loginRedirect(env);
  assert.equal(to.host, CUSTOM);
  assert.equal(typeof options.domain, "function");
});

test("EVERY REDIRECT TO SIGN IN SENDS max_age AND THE FOUR SCOPES, so auth_time is always the original (khipu-private#327)", async () => {
  const to = await loginRedirect({ AUTH0_DOMAIN: TENANT });
  assert.equal(to.searchParams.get("max_age"), String(SIGN_IN_MAX_AGE_SECONDS));
  /* Giving the SDK authorizationParameters must not cost the default scopes. */
  assert.deepEqual(to.searchParams.get("scope")?.split(" ").sort(), ["email", "offline_access", "openid", "profile"]);
  /* A Google hand-off keeps max_age too; it only adds its own parameters. */
  const google = await loginRedirect({ AUTH0_DOMAIN: TENANT }, "/auth/login?connection=google-oauth2&prompt=login");
  assert.equal(google.searchParams.get("max_age"), String(SIGN_IN_MAX_AGE_SECONDS));
});

test("SIGNING IN AGAIN OVERRIDES IT WITH max_age=0, which forces the screen", async () => {
  const to = await loginRedirect({ AUTH0_DOMAIN: TENANT }, reauthUrl());
  assert.equal(to.searchParams.get("max_age"), "0");
  assert.equal(to.searchParams.get("prompt"), "login");
});

test("THE ACCESS-TOKEN ENDPOINT IS OFF: a borrowed session cannot mint a bearer for the account API", async () => {
  const client = new Auth0Client({
    ...sessionClientOptions({ AUTH0_DOMAIN: TENANT }),
    clientId: "web-client", clientSecret: "web-secret",
    secret: "a-session-secret-of-at-least-thirty-two-characters", appBaseUrl: "http://localhost:3000",
    customFetch: async () => Response.json(discovery(TENANT)),
  });
  const res = await client.middleware(new NextRequest("http://localhost:3000/auth/access-token"));
  assert.equal(res.headers.get("x-middleware-next"), "1", "the SDK does not answer it; the request falls through");
});

test("THE NAMES THEMSELVES: TRIMMED, AND ABSENT RATHER THAN EMPTY", () => {
  assert.equal(tenantDomain({ AUTH0_DOMAIN: ` ${TENANT} ` }), TENANT);
  assert.equal(tenantDomain({ AUTH0_DOMAIN: "" }), null);
  assert.equal(signInDomain({ AUTH0_DOMAIN: TENANT, AUTH0_CUSTOM_DOMAIN: ` ${CUSTOM} ` }), CUSTOM);
  assert.equal(signInDomain({ AUTH0_CUSTOM_DOMAIN: CUSTOM }), null,
    "a custom domain alone is not an Auth0 configuration: the Management API and the API's keys need the tenant");
  assert.equal(managementEndpoints({ AUTH0_CUSTOM_DOMAIN: CUSTOM }), null);
});
