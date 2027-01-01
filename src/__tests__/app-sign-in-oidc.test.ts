import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { startFakeIssuer } from "@/lib/auth/__tests__/fake-issuer";
import { appRequest, codeGrant, confirmation, outcomeOf, passed, press, refreshGrant, tokenRequest, type Tokens } from "./app-sign-in";

/* ---------------------------------------------------------------------------
   A NATIVE APP SIGNS IN THROUGH AN OIDC PROVIDER (ADR-0045), over the real protocol: the
   app's request goes through the proxy, the fake issuer signs an ID token, and the code that
   comes back is exchanged for tokens `/api` accepts. The provider never learns there is an app.
--------------------------------------------------------------------------- */

const ORIGIN = "https://khipu.test";
const provider = await startFakeIssuer();
Object.assign(process.env, { AUTH0_DOMAIN: "", AUTH0_CLIENT_ID: "", AUTH0_CLIENT_SECRET: "",
  OIDC_ISSUER: provider.url, OIDC_CLIENT_ID: "khipu", OIDC_CLIENT_SECRET: "secret",
  OIDC_SESSION_SECRET: "a-test-secret-long-enough-for-encryption", APP_BASE_URL: ORIGIN });

// First: it loads the Auth0 SDK, which needs the whole of `next/headers` and not the stand-in below.
const { proxy } = await import("@/proxy");

const jar = new Map<string, string>();
const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
mock.module("next/headers", { [EXPORTS_KEY]: {
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined) }),
} } as unknown as Parameters<typeof mock.module>[1]);

const { GET: authorize, POST: confirm } = await import("@/app/oauth/authorize/route");
const { POST: token } = await import("@/app/oauth/token/route");
const { currentUserId } = await import("@/lib/auth/current");
const { globalScope, scopeFor } = await import("@/lib/scope");
const { signOutEverywhere } = await import("@/services/account");
const { sessionContext } = await import("@/services/operation");
const { callApi } = await import("@/api/__tests__/harness");

const made = new Set<string>();
after(async () => { for (const id of made) await globalScope().shared.identities.remove(id); provider.close(); });

/** A phone's browser: it keeps cookies, and the proxy runs before any route. */
async function visit(path: string): Promise<Response> {
  const request = new NextRequest(new URL(path, ORIGIN), {
    headers: { "sec-fetch-mode": "navigate", cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") },
  });
  const res = await proxy(request);
  for (const c of res.headers.getSetCookie()) {
    const [, name, value] = /^([^=]+)=([^;]*)/.exec(c)!;
    if (value) jar.set(name!, value); else jar.delete(name!);
  }
  return passed(res) ? authorize(request) : res;
}
/** The confirmation's button, pressed in that browser. */
async function pressed(page: Response): Promise<Response> {
  const request = press(ORIGIN, await confirmation(page), { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") });
  assert.ok(passed(await proxy(request)));
  return confirm(request);
}
const pathOf = (res: Response) => {
  const url = new URL(res.headers.get("location")!, ORIGIN);
  assert.equal(url.origin, ORIGIN);
  return url.pathname + url.search;
};

/** From a redirect to Khipu's own sign-in, through the provider, to whatever `returnTo` answers. */
async function throughProvider(start: Response): Promise<{ asked: URLSearchParams; back: Response }> {
  assert.ok(pathOf(start).startsWith("/auth/login?"), pathOf(start));
  const asked = new URL((await visit(pathOf(start))).headers.get("location")!).searchParams;
  const code = randomUUID();
  provider.codes.set(code, asked);
  const landed = await visit(`/auth/callback?code=${code}&state=${asked.get("state")}`);
  return { asked, back: await visit(pathOf(landed)) };
}

const now = () => Math.floor(Date.now() / 1000);
function newReader(claims: Record<string, unknown> = {}) {
  jar.clear();
  const sub = randomUUID();
  provider.claims = { sub, email: `${sub}@example.test`, ...claims };
}
const post = async (body: Record<string, string>) => {
  const request = tokenRequest(ORIGIN, body);
  assert.ok(passed(await proxy(request)), "the proxy sent an app's token request to sign in");
  return token(request);
};
const profile = (access: string) => callApi("GET", "/api/profile", { headers: { authorization: `Bearer ${access}` } });

async function signIn(): Promise<Tokens> {
  newReader();
  const app = appRequest();
  const { back } = await throughProvider(await visit(app.path));
  made.add(await currentUserId());
  const res = await post(codeGrant(outcomeOf(await pressed(back), app.state).get("code")!, app.verifier));
  assert.equal(res.status, 200);
  return await res.json() as Tokens;
}

test("THE WHOLE HANDOFF: no session, the provider, the confirmation, a code, tokens, the API, a refresh", async () => {
  const tokens = await signIn();
  assert.equal(tokens.token_type, "Bearer");
  assert.equal(tokens.expires_in, 900);
  assert.equal((await profile(tokens.access_token)).status, 200);

  const refreshed = await post(refreshGrant(tokens.refresh_token));
  assert.equal(refreshed.headers.get("cache-control"), "no-store");
  const next = await refreshed.json() as Tokens;
  assert.equal((await profile(next.access_token)).status, 200);

  const reused = await post(refreshGrant(tokens.refresh_token));
  assert.equal(reused.status, 400);
  assert.equal((await reused.json() as { error: string }).error, "invalid_grant");
  assert.equal((await profile(next.access_token)).status, 401);
});

test("A SIGN-IN THAT IS NOT RECENT IS REPEATED WITH prompt=login AND max_age=0, then lets the device in", async () => {
  newReader({ auth_time: now() - 3600 });
  const app = appRequest();
  // The provider's own session answers the first redirect with an old sign-in.
  const { back: stale } = await throughProvider(await visit(app.path));
  made.add(await currentUserId());
  assert.equal(new URL(stale.headers.get("location")!, ORIGIN).searchParams.get("prompt"), "login");

  provider.claims = { ...provider.claims, auth_time: now() };
  const { asked, back } = await throughProvider(stale);
  assert.equal(asked.get("prompt"), "login");
  assert.equal(asked.get("max_age"), "0");
  assert.ok(outcomeOf(await pressed(back), app.state).get("code"));
});

test("A PROVIDER THAT NEVER SAYS WHEN IS ASKED ONCE, then the app is told, and nobody goes round for ever", async () => {
  newReader({ auth_time: undefined });
  const app = appRequest();
  const { back: first } = await throughProvider(await visit(app.path));
  made.add(await currentUserId());
  const { back } = await throughProvider(first);
  const outcome = outcomeOf(back, app.state);
  assert.equal(outcome.get("error"), "access_denied");
  assert.equal(outcome.has("code"), false);
});

test("an unconfirmed email is no Khipu user, so it gets no code", async () => {
  newReader({ email_verified: false });
  const app = appRequest();
  const { back } = await throughProvider(await visit(app.path));
  assert.equal(outcomeOf(back, app.state).get("error"), "access_denied");
});

test("ANOTHER REDIRECT GETS A PAGE AND NO REDIRECT, even with a session", async () => {
  await signIn();
  for (const other of ["https://evil.test/cb", "https://khipu.money/app/callback"]) {
    const params = new URLSearchParams(appRequest().path.split("?")[1]);
    params.set("redirect_uri", other);
    const path = `/oauth/authorize?${params}`;
    for (const res of [await visit(path), await confirm(press(ORIGIN, path))]) {
      assert.equal(res.status, 400);
      assert.equal(res.headers.get("location"), null);
      assert.ok(!(await res.text()).includes(other));
    }
  }
});

test("SIGN OUT EVERYWHERE SIGNS THE PHONE OUT", async () => {
  const tokens = await signIn();
  assert.equal((await profile(tokens.access_token)).status, 200);
  const real = Date.now;
  try {
    // The cutoff is strict to the second, so the owner acts a second later.
    Date.now = () => real() + 1000;
    await signOutEverywhere(sessionContext(scopeFor(await currentUserId())));
  } finally { Date.now = real; }
  assert.equal((await profile(tokens.access_token)).status, 401);
  assert.equal((await post(refreshGrant(tokens.refresh_token))).status, 400);
});

test("the token endpoint takes a form of a sensible size, and only a neighbour of its path is not public", async () => {
  const wrongType = await token(new NextRequest(`${ORIGIN}/oauth/token`, {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
  assert.equal((await wrongType.json() as { error: string }).error, "invalid_request");
  const huge = await token(tokenRequest(ORIGIN, { grant_type: "refresh_token", refresh_token: "x".repeat(20_000) }));
  assert.equal(huge.status, 400);
  for (const path of ["/oauth/token/x", "/oauth/tokens", "/oauth"]) {
    assert.equal(passed(await proxy(new NextRequest(`${ORIGIN}${path}`))), false, path);
  }
});

test("A BANK'S ANSWER TO THE APP IS FORWARDED WITH NO SESSION; any other state is sent to sign in", async () => {
  await signIn();
  const scope = scopeFor(await currentUserId());
  jar.clear();
  const { createHash } = await import("node:crypto");
  const issue = (state: string, byApp: boolean) => scope.store.aggregator.issueConsentState(
    createHash("sha256").update(state).digest("hex"), "bunq", now(), byApp);
  const [app, web] = [randomUUID(), randomUUID()];
  await issue(app, true); await issue(web, false);

  assert.equal(outcomeOf(await visit(`/banks/callback?state=${app}&code=c`), app).get("code"), "c");
  for (const state of [web, "nobody-issued-this"]) {
    const path = `/banks/callback?state=${state}&code=c`;
    const login = new URL(pathOf(await visit(path)), ORIGIN);
    assert.equal(login.pathname, "/auth/login");
    assert.equal(login.searchParams.get("returnTo"), path);
  }
});
