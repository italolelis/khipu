/* OIDC's two public seams: real HTTP through the proxy and current identity
   resolution against the test store. The issuer signs tokens rather than
   mocking the verifier, so a forged identity must survive the actual protocol. */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, test, mock } from "node:test";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { NextRequest } from "next/server";

async function listen(server: Server): Promise<string> {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No address");
  return `http://127.0.0.1:${addr.port}`;
}
const keys = await generateKeyPair("RS256");
const jwk = { ...await exportJWK(keys.publicKey), kid: "test", alg: "RS256", use: "sig" };
let issuer = "";
let claimsOverride: Record<string, unknown> = {};
let badSignature = false;
let endSession: string | undefined;
let discoveryReads = 0;
let clientAuthMethod = "client_secret_post";
// Claims served only from userinfo, as a provider that keeps its ID tokens minimal does.
let userinfo: Record<string, unknown> | null = null;
// An OAuth error the token endpoint answers with, as a provider refusing the client does.
let tokenRefusal: { error: string; error_description: string } | null = null;
const wrongKeys = await generateKeyPair("RS256");
const codes = new Map<string, URLSearchParams>();
const idp = createServer(async (req, res) => {
  res.setHeader("content-type", "application/json");
  if (req.url?.endsWith("/.well-known/openid-configuration")) {
    discoveryReads++;
    res.end(JSON.stringify({ issuer, end_session_endpoint: endSession, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/jwks`, userinfo_endpoint: `${issuer}/userinfo`,
      response_types_supported: ["code"], subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"], token_endpoint_auth_methods_supported: [clientAuthMethod] }));
  } else if (req.url?.endsWith("/jwks")) res.end(JSON.stringify({ keys: [jwk] }));
  else if (req.url?.endsWith("/userinfo")) {
    if (req.headers.authorization !== "Bearer discard-me" || !userinfo) { res.writeHead(401); res.end("{}"); return; }
    res.end(JSON.stringify(userinfo));
  }
  else if (req.url?.endsWith("/token")) {
    let body = "";
    for await (const chunk of req) body += chunk;
    const params = new URLSearchParams(body);
    if (clientAuthMethod === "client_secret_basic" && !req.headers.authorization?.startsWith("Basic ")) {
      res.writeHead(401); res.end('{}'); return;
    }
    if (tokenRefusal) { res.writeHead(400); res.end(JSON.stringify(tokenRefusal)); return; }
    const auth = codes.get(params.get("code") ?? "");
    if (!auth) { res.writeHead(400); res.end('{}'); return; }
    codes.delete(params.get("code")!);
    const { createHash } = await import("node:crypto");
    assert.equal(createHash("sha256").update(params.get("code_verifier")!).digest("base64url"), auth.get("code_challenge"));
    const token = await new SignJWT({ nonce: auth.get("nonce"), email: "reader@example.test", email_verified: true,
      name: "Reader", auth_time: Math.floor(Date.now() / 1000), ...claimsOverride }).setProtectedHeader({ alg: "RS256", kid: "test" })
      .setSubject(String(claimsOverride.sub ?? "reader")).setIssuer(String(claimsOverride.iss ?? issuer)).setAudience(String(claimsOverride.aud ?? "khipu")).setIssuedAt().setExpirationTime(typeof claimsOverride.exp === "number" ? claimsOverride.exp : "5m").sign(badSignature ? wrongKeys.privateKey : keys.privateKey);
    res.end(JSON.stringify({ access_token: "discard-me", token_type: "Bearer", id_token: token }));
  } else { res.writeHead(404); res.end('{}'); }
});
issuer = await listen(idp);
Object.assign(process.env, { AUTH0_DOMAIN: "", AUTH0_CLIENT_ID: "", AUTH0_CLIENT_SECRET: "",
  OIDC_ISSUER: issuer, OIDC_CLIENT_ID: "khipu", OIDC_CLIENT_SECRET: "secret",
  OIDC_SESSION_SECRET: "a-test-secret-long-enough-for-encryption", APP_BASE_URL: "https://khipu.test" });
/* Each scenario models a separate deployment, so the configuration is re-read from
   process.env on every call instead of the once-per-process answer production keeps.
   The real module is spread so every other export is the real one, and only the two
   functions that would otherwise reach the memo are replaced. */
const config = await import("../config");
const configNow = () => config.resolveAuthConfig(process.env);
// Node 22 (CI) names the option `namedExports`; 23+ renamed it `exports` and
// ignores the old key, so a mock written for one is EMPTY on the other.
const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
mock.module("@/lib/auth/config", { [EXPORTS_KEY]: {
  ...config,
  resolveAuthConfig: configNow,
  hasSignInProvider: (given = configNow()) => config.hasSignInProvider(given),
} } as unknown as Parameters<typeof mock.module>[1]);
const { proxy } = await import("@/proxy");
const app = createServer(async (req, res) => {
  try {
    /* Node's fetch always sends `Sec-Fetch-Mode: cors` and will not take another value, so a
       test says what kind of request it is in `x-test-fetch-mode`, as a browser would say it. */
    const headers = { ...req.headers } as Record<string, string>;
    headers["sec-fetch-mode"] = headers["x-test-fetch-mode"] ?? "navigate";
    delete headers["x-test-fetch-mode"];
    const response = await proxy(new NextRequest(`https://khipu.test${req.url}`, { headers }));
    res.writeHead(response.status, { ...Object.fromEntries(response.headers), "set-cookie": response.headers.getSetCookie() });
    res.end(await response.text());
  } catch (error) { res.writeHead(500); res.end(String(error)); }
});
const base = await listen(app);
after(() => { idp.close(); app.close(); });
const visit = (path: string, cookie = "", mode = "navigate") =>
  fetch(`${base}${path}`, { redirect: "manual", headers: { cookie, "x-test-fetch-mode": mode } });
const cookieOf = (res: Response) => res.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");

test("login redirects with PKCE S256, state, nonce and the ordinary max_age", async () => {
  const res = await visit("/auth/login?returnTo=%2Faccount");
  assert.equal(res.status, 307);
  const url = new URL(res.headers.get("location")!);
  assert.equal(url.origin, issuer);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.ok(url.searchParams.get("state"));
  assert.ok(url.searchParams.get("nonce"));
  assert.equal(url.searchParams.get("scope"), "openid profile email");
  assert.equal(url.searchParams.get("max_age"), "2592000");
});

async function login(returnTo = "/account", query = "") {
  const start = await visit(`/auth/login?returnTo=${encodeURIComponent(returnTo)}${query}`);
  const auth = new URL(start.headers.get("location")!).searchParams;
  const code = crypto.randomUUID();
  codes.set(code, auth);
  const response = await visit(`/auth/callback?code=${code}&state=${auth.get("state")}`, cookieOf(start));
  return response;
}
let requestCookie = "";
mock.module("next/headers", { [EXPORTS_KEY]: { cookies: async () => ({ get: (name: string) => {
  const value = requestCookie.split("; ").find(c => c.startsWith(`${name}=`))?.slice(name.length + 1);
  return value ? { value } : undefined;
} }) } } as unknown as Parameters<typeof mock.module>[1]);
const current = await import("@/lib/auth/current");

test("callback establishes an encrypted secure session, returns safely, and resolves the same user", async () => {
  const response = await login();
  assert.equal(response.status, 307, await response.clone().text());
  assert.equal(response.headers.get("location"), "https://khipu.test/account");
  const cookie = response.headers.getSetCookie().find(c => c.startsWith("__Host-khipu-oidc="))!;
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/i);
  assert.ok(!cookie.includes("reader@example.test"));
  requestCookie = cookieOf(response);
  const first = await current.currentUserId();
  assert.equal(await current.currentUserId(), first);
  assert.equal((await current.currentSignInProof()).auth, "on");
  const again = await login("//evil.test");
  assert.equal(again.headers.get("location"), "https://khipu.test/");
  requestCookie = cookieOf(again);
  assert.equal(await current.currentUserId(), first);
  const { globalScope } = await import("@/lib/scope");
  await globalScope().shared.identities.remove(first);
});

for (const [name, changes] of Object.entries({ issuer: { iss: "https://evil.test" }, audience: { aud: "other" }, nonce: { nonce: "wrong" }, expiry: { exp: 1 }, signature: {} })) {
  test(`a token with wrong ${name} is refused without a session`, async () => {
    claimsOverride = changes;
    badSignature = name === "signature";
    const response = await login();
      assert.equal(response.status, 502);
      assert.ok(!cookieOf(response).includes("__Host-khipu-oidc="));
    claimsOverride = {};
    badSignature = false;
  });
}

/* OVERLAPPING SIGN-INS EACH FINISH (khipu-private#395 review, round 9). When a session expires, a second tab or
   an RSC prefetch starts its own login. With one shared transaction cookie the last one to start
   overwrote the others, so their callbacks failed the state check and the failure page cleared
   the survivor's cookie too. Each login now keeps its own, keyed by its state. */
test("two sign-ins started together both complete", async () => {
  const startOf = async () => {
    const start = await visit("/auth/login?returnTo=%2Faccount");
    const auth = new URL(start.headers.get("location")!).searchParams;
    const code = crypto.randomUUID();
    codes.set(code, auth);
    return { cookie: cookieOf(start), code, state: auth.get("state") };
  };
  const first = await startOf();
  const second = await startOf();
  // The browser holds both cookies, and sends both with each callback.
  const jar = `${first.cookie}; ${second.cookie}`;
  const firstDone = await visit(`/auth/callback?code=${first.code}&state=${first.state}`, jar);
  assert.equal(firstDone.status, 307, await firstDone.clone().text());
  const secondDone = await visit(`/auth/callback?code=${second.code}&state=${second.state}`, jar);
  assert.equal(secondDone.status, 307, await secondDone.clone().text());
  requestCookie = cookieOf(secondDone);
  const { globalScope } = await import("@/lib/scope");
  await globalScope().shared.identities.remove(await current.currentUserId());
});

test("state mismatch and a callback with no transaction are refused", async t => {
  const log = t.mock.method(console, "error", () => {});
  const start = await visit("/auth/login");
  assert.equal((await visit("/auth/callback?code=x&state=wrong", cookieOf(start))).status, 502);
  assert.equal((await visit("/auth/callback?code=x&state=x")).status, 502);
  const output = JSON.stringify(log.mock.calls.map(call => call.arguments));
  assert.match(output, /Error: Missing login transaction/);
  assert.doesNotMatch(output, /code=x|__Host-khipu|discard-me|stack/);
});

test("known subjects keep signing in when email confirmation changes", async () => {
  requestCookie = cookieOf(await login());
  const id = await current.currentUserId();
  claimsOverride = { email_verified: false };
  requestCookie = cookieOf(await login());
  assert.deepEqual(await current.currentSignIn(), { status: "signed-in", userId: id });
  // Absent from the ID token AND from userinfo: the provider does not say, so it is false.
  claimsOverride = { email_verified: undefined };
  userinfo = { sub: "reader" };
  requestCookie = cookieOf(await login());
  assert.deepEqual(await current.currentSignIn(), { status: "signed-in", userId: id });
  userinfo = null;
  claimsOverride = { sub: "unconfirmed-new", email_verified: false };
  requestCookie = cookieOf(await login());
  assert.deepEqual(await current.currentSignIn(), { status: "waiting", email: "reader@example.test" });
  claimsOverride = {};
  const { globalScope } = await import("@/lib/scope");
  await globalScope().shared.identities.remove(id);
});

test("a stale proof refuses token creation; a fresh one mints a Personal Access Token the API accepts under OIDC, and a provider token is refused", async () => {
  const { createToken } = await import("@/services/tokens");
  const { sessionContext } = await import("@/services/operation");
  claimsOverride = { auth_time: Math.floor(Date.now() / 1000) - 31 * 86400 };
  const stale = await login();
  assert.equal(stale.status, 307);
  requestCookie = cookieOf(stale);
  const scope = await current.currentScope();
  const forced = await login("/account", "&prompt=login&max_age=0");
  assert.equal(forced.status, 307);
  requestCookie = cookieOf(forced);
  await assert.rejects(createToken(sessionContext(scope), { signIn: await current.currentSignInProof(), name: "test", permissions: ["khipu.read"] }), /sign in again/i);
  const start = await visit("/auth/login?prompt=login&max_age=0");
  const params = new URL(start.headers.get("location")!).searchParams;
  assert.equal(params.get("prompt"), "login");
  assert.equal(params.get("max_age"), "0");
  claimsOverride = {};
  requestCookie = cookieOf(await login("/account", "&prompt=login&max_age=0"));
  const token = await createToken(sessionContext(scope), { signIn: await current.currentSignInProof(), name: "test", permissions: ["khipu.read"] });
  const { callApi } = await import("@/api/__tests__/harness");
  assert.equal((await callApi("GET", "/api/accounts", { headers: { authorization: `Bearer ${token.secret}` } })).status, 200);
  assert.equal((await callApi("GET", "/api/accounts", { headers: { authorization: "Bearer provider-access-token" } })).status, 401);
  await scope.shared.identities.remove(scope.userId);
});

test("the same email or subject at another issuer never joins another user", async () => {
  requestCookie = cookieOf(await login());
  const first = await current.currentUserId();
  const previous = issuer;
  issuer += "/another";
  process.env.OIDC_ISSUER = issuer;
  requestCookie = cookieOf(await login());
  const second = await current.currentUserId();
  assert.notEqual(first, second);
  claimsOverride = { sub: "another-reader" };
  requestCookie = cookieOf(await login());
  const third = await current.currentUserId();
  assert.notEqual(third, second);
  assert.notEqual(third, first);
  claimsOverride = {};
  issuer = previous;
  process.env.OIDC_ISSUER = issuer;
  const { globalScope } = await import("@/lib/scope");
  for (const id of [first, second, third]) await globalScope().shared.identities.remove(id);
});

/* THE IDENTITY KEY IS THE ISSUER THE PROVIDER ASSERTED, not the string an operator typed (khipu-private#395
   review). For a bare-origin issuer, as here, `OIDC_ISSUER` with and without a trailing slash both
   pass discovery; keyed on the typed value, editing that one character would hand every reader a
   new, empty Khipu. */
test("the configured issuer's spelling never splits a reader into two users", async () => {
  requestCookie = cookieOf(await login());
  const first = await current.currentUserId();
  process.env.OIDC_ISSUER = `${issuer}/`;
  const response = await login();
  assert.equal(response.status, 307, await response.clone().text());
  requestCookie = cookieOf(response);
  assert.equal(await current.currentUserId(), first);
  process.env.OIDC_ISSUER = issuer;
  const { globalScope } = await import("@/lib/scope");
  await globalScope().shared.identities.remove(first);
});

/* A PROVIDER THAT KEEPS ITS ID TOKEN MINIMAL (khipu-private#395 review, round 3). Authelia 4.39 by default
   leaves email, email_verified and name out of the ID token and serves them from userinfo; read
   from the ID token alone, every first sign-in there would be "check your inbox". The access
   token is used for that one request during the callback and then dropped, like the rest. */
test("claims the ID token omits are read from userinfo, so a minimal ID token still signs in", async () => {
  claimsOverride = { sub: "minimal-reader", email: undefined, email_verified: undefined, name: undefined };
  userinfo = { sub: "minimal-reader", email: "minimal@example.test", email_verified: true, name: "Min" };
  try {
    requestCookie = cookieOf(await login());
    const result = await current.currentSignIn();
    assert.equal(result.status, "signed-in");
    if (result.status === "signed-in") {
      const { globalScope } = await import("@/lib/scope");
      await globalScope().shared.identities.remove(result.userId);
    }
  } finally {
    claimsOverride = {};
    userinfo = null;
  }
});

/* USERINFO IS ASKED, NOT TRUSTED TO ANSWER (khipu-private#395 review, round 7). A failed userinfo read is
   "the provider did not say" — absent, so false (khipu-private#304) — not a broken sign-in: a known reader
   still gets in and a new one waits at the unconfirmed state, with the failure in the log. */
test("a userinfo failure is an unconfirmed email, not a failed sign-in", async t => {
  t.mock.method(console, "error", () => {});
  requestCookie = cookieOf(await login());
  const known = await current.currentUserId();
  claimsOverride = { email_verified: undefined };
  userinfo = null; // the fake answers 401
  try {
    const again = await login();
    assert.equal(again.status, 307, await again.clone().text());
    requestCookie = cookieOf(again);
    assert.deepEqual(await current.currentSignIn(), { status: "signed-in", userId: known });
    claimsOverride = { sub: "userinfo-down", email_verified: undefined };
    requestCookie = cookieOf(await login());
    assert.equal((await current.currentSignIn()).status, "waiting");
  } finally {
    claimsOverride = {};
  }
  const { globalScope } = await import("@/lib/scope");
  await globalScope().shared.identities.remove(known);
});

/* AN EMAIL AND ITS FLAG COME FROM ONE SOURCE (khipu-private#395 review, round 7). Pairing the ID token's
   address with userinfo's `email_verified` would vouch for an address userinfo never confirmed. */
test("when userinfo decides email_verified, the email shown is userinfo's too", async () => {
  claimsOverride = { sub: "paired-reader", email: "token@example.test", email_verified: undefined };
  userinfo = { sub: "paired-reader", email: "userinfo@example.test", email_verified: true };
  try {
    requestCookie = cookieOf(await login());
    assert.deepEqual(await current.currentProviderProfile(), { email: "userinfo@example.test", emailVerified: true });
    const result = await current.currentSignIn();
    if (result.status === "signed-in") {
      const { globalScope } = await import("@/lib/scope");
      await globalScope().shared.identities.remove(result.userId);
    }
  } finally {
    claimsOverride = {};
    userinfo = null;
  }
});

/* WHERE THE READER IS SENT TO MANAGE THEIR SIGN-IN (khipu-private#395 review, round 11). The issuer is a
   protocol identifier, not a page: Keycloak's is `…/realms/<realm>`, which answers with JSON. The
   links say "your sign-in provider", so they go to the provider's own site, its origin. */
test("pages link to the provider's site, not its issuer identifier", () => {
  const previous = process.env.OIDC_ISSUER;
  process.env.OIDC_ISSUER = `${issuer}/realms/khipu`;
  try {
    assert.deepEqual(current.signInProvider(), { mode: "oidc", home: `${new URL(issuer).origin}/` });
  } finally {
    process.env.OIDC_ISSUER = previous;
  }
});

test("logout clears the session and uses endpoint, configured URL, then sign-in", async () => {
  const local = await visit("/auth/logout");
  assert.equal(local.headers.get("location"), "https://khipu.test/login");
  assert.match(local.headers.get("set-cookie")!, /__Host-khipu-oidc=;.*Max-Age=0/i);
  process.env.OIDC_LOGOUT_URL = `${issuer}/logout`;
  assert.equal((await visit("/auth/logout")).headers.get("location"), `${issuer}/logout`);
  const previous = issuer;
  issuer += "/logout-provider";
  process.env.OIDC_ISSUER = issuer;
  endSession = `${issuer}/end-session`;
  const endpoint = new URL((await visit("/auth/logout")).headers.get("location")!);
  assert.equal(endpoint.pathname, "/logout-provider/end-session");
  assert.equal(endpoint.searchParams.get("post_logout_redirect_uri"), "https://khipu.test/login");
  assert.equal(endpoint.searchParams.has("id_token_hint"), false);
  assert.equal(endpoint.searchParams.get("client_id"), "khipu");
  const reads = discoveryReads;
  await visit("/auth/login");
  assert.equal(discoveryReads, reads, "discovery is reused");
  issuer = previous;
  process.env.OIDC_ISSUER = issuer;
  delete process.env.OIDC_LOGOUT_URL;
  endSession = undefined;
});

test("provider outages say what failed; signup redirects to login", async () => {
  const signup = await visit("/signup?returnTo=%2Fgoals");
  assert.equal(signup.headers.get("location"), "https://khipu.test/auth/login?returnTo=%2Fgoals");
  process.env.OIDC_ISSUER = "http://127.0.0.1:1";
  const response = await visit("/auth/login");
  assert.equal(response.status, 502);
  assert.match(await response.text(), /provider may be unreachable/);
  process.env.OIDC_ISSUER = issuer;
});

test("contradictory and incomplete startup configuration refuses requests", async () => {
  process.env.AUTH0_DOMAIN = "tenant.test";
  process.env.AUTH0_CLIENT_ID = "client";
  process.env.AUTH0_CLIENT_SECRET = "secret";
  assert.match(await (await visit("/auth/login")).text(), /both configured/);
  process.env.AUTH0_DOMAIN = process.env.AUTH0_CLIENT_ID = process.env.AUTH0_CLIENT_SECRET = "";
  process.env.OIDC_CLIENT_ID = "";
  assert.match(await (await visit("/auth/login")).text(), /missing OIDC_CLIENT_ID/);
  process.env.OIDC_CLIENT_ID = "khipu";
});

test("missing auth_time is no recent proof, even after an explicit prompt=login (X-cf56ff1970)", async () => {
  const { isRecent } = await import("@/lib/auth/recent-sign-in");
  claimsOverride = { auth_time: undefined };
  requestCookie = cookieOf(await login());
  let proof = await current.currentSignInProof();
  assert.equal(proof.auth === "on" && isRecent(proof.signedInAt), false);
  requestCookie = cookieOf(await login("/account", "&prompt=login"));
  proof = await current.currentSignInProof();
  /* A provider that ignores prompt=login and max_age=0 and sends no auth_time has shown nothing:
     the request's own parameter is not proof the person typed a credential. */
  assert.deepEqual(proof, { auth: "on", signedInAt: null });
  assert.equal(proof.auth === "on" && isRecent(proof.signedInAt), false);
  const id = await current.currentUserId();
  const { globalScope } = await import("@/lib/scope");
  await globalScope().shared.identities.remove(id);
  claimsOverride = {};
});

/* THE SESSION COOKIE IS RE-ISSUED ONLY WHEN IT IS DUE (khipu-private#395 review, round 11). Re-sealed on every
   request, a slow response in one tab could put back a cookie another tab had just replaced (a
   fresh step-up, or a different reader's sign-in). Rolling at most hourly keeps the day-long
   rolling limit within an hour and leaves that race only at the moment a roll is due. */
test("a fresh session cookie is not re-issued on every request, and a due one is", async t => {
  const response = await login();
  const cookie = cookieOf(response);
  const reissued = (r: Response) => r.headers.getSetCookie().some((c) => c.startsWith("__Host-khipu-oidc="));
  assert.equal(reissued(await visit("/account", cookie)), false);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  try {
    t.mock.timers.tick(61 * 60 * 1000);
    assert.equal(reissued(await visit("/account", cookie)), true);
  } finally {
    t.mock.timers.reset();
    requestCookie = cookie;
    const { globalScope } = await import("@/lib/scope");
    await globalScope().shared.identities.remove(await current.currentUserId());
  }
});

test("tampered cookies are anonymous; rolling expiry is one day and never extends past three", async t => {
  const response = await login();
  requestCookie = cookieOf(response);
  const originalCookie = requestCookie;
  const id = await current.currentUserId();
  requestCookie = requestCookie.replace(/(__Host-khipu-oidc=)./, "$1x");
  await assert.rejects(current.currentUserId(), current.NotAuthenticatedError);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  try {
    t.mock.timers.tick(23 * 3600 * 1000);
    const rolled = await visit("/account", originalCookie);
    assert.equal(rolled.status, 200);
    requestCookie = cookieOf(rolled);
    assert.equal(await current.currentUserId(), id);
    t.mock.timers.tick(2 * 3600 * 1000);
    requestCookie = originalCookie;
    await assert.rejects(current.currentUserId(), current.NotAuthenticatedError);
    requestCookie = cookieOf(rolled);
    assert.equal(await current.currentUserId(), id);
    for (let i = 0; i < 2; i++) {
      const next = await visit("/account", requestCookie);
      requestCookie = cookieOf(next);
      t.mock.timers.tick(23 * 3600 * 1000);
    }
    // At 71 hours the rolled session still exists; hour 73 passes its absolute limit.
    assert.equal(await current.currentUserId(), id);
    t.mock.timers.tick(2 * 3600 * 1000);
    await assert.rejects(current.currentUserId(), current.NotAuthenticatedError);
  } finally {
    t.mock.timers.reset();
    const { globalScope } = await import("@/lib/scope");
    await globalScope().shared.identities.remove(id);
  }
});


/* THE OPERATOR'S CLUE IS THE PROVIDER'S OWN REASON (khipu-private#395 review, round 6). A provider refusing the
   token request (a client registered for another authentication method, a wrong secret) answers
   with an OAuth `error` and `error_description`; openid-client's message is generic, so without
   them the log said only that something failed. Neither field carries a token. */
test("a provider's refusal of the token request is logged with its OAuth reason", async t => {
  const logged = t.mock.method(console, "error", () => {});
  tokenRefusal = { error: "invalid_client", error_description: "client authentication failed" };
  try {
    assert.equal((await login()).status, 502);
  } finally {
    tokenRefusal = null;
  }
  const lines = logged.mock.calls.map((call) => call.arguments.join(" "));
  assert.ok(lines.some((line) => /invalid_client/.test(line) && /client authentication failed/.test(line)), lines.join("\n"));
});

/* THE PROVIDER SAYING NO IS AN ANSWER, NOT AN OUTAGE (khipu-private#395 review, round 8). Admission is the
   provider's (khipu-private#394 story 13): a reader outside the client's policy comes back with
   `error=access_denied`. That page must say so — not "may be unreachable" — and must not offer a
   Sign in that goes straight back to the same refusal; signing out of the provider is the way to
   try another identity. The reason goes to the log as the provider gave it. */
test("a reader the provider refuses is told so, offered sign-out, and the reason is logged", async t => {
  const logged = t.mock.method(console, "error", () => {});
  const start = await visit("/auth/login");
  const state = new URL(start.headers.get("location")!).searchParams.get("state");
  const denied = await visit(`/auth/callback?error=access_denied&error_description=not+in+group&state=${state}`, cookieOf(start));
  assert.equal(denied.status, 403);
  const page = await denied.text();
  assert.match(page, /did not let you in/i);
  assert.doesNotMatch(page, /unreachable/i);
  assert.match(page, /href="\/auth\/logout"/);
  assert.doesNotMatch(page, /href="\/auth\/login"/);
  const lines = logged.mock.calls.map((call) => call.arguments.join(" "));
  assert.ok(lines.some((line) => /access_denied/.test(line) && /not in group/.test(line)), lines.join("\n"));
});

test("providers advertising basic client authentication can sign in", async () => {
  const previous = issuer;
  issuer += "/basic";
  process.env.OIDC_ISSUER = issuer;
  clientAuthMethod = "client_secret_basic";
  try { assert.equal((await login()).status, 307); }
  finally { issuer = previous; process.env.OIDC_ISSUER = issuer; clientAuthMethod = "client_secret_post"; }
});


/* WHO GETS THROUGH WITHOUT A SESSION, UNDER OIDC (khipu-private#395 review, round 7). The proxy decides it for
   both providers from one list (`proxy.ts`): the probes, the API (bearer tokens are checked by the
   API itself) and the public pages pass untouched; anything else, a lookalike of a public page
   included, is sent to sign in. A regression either loops /login or opens a page. */
test("with no session, probes, the API and public pages pass, and nothing else does", async () => {
  for (const path of ["/live", "/ready", "/api/accounts", "/login", "/privacy"]) {
    const response = await visit(path);
    assert.equal(response.headers.get("x-middleware-next"), "1", `${path} should pass through`);
    assert.equal(response.headers.get("location"), null, `${path} should not redirect`);
  }
  for (const path of ["/privacy/x", "/login/x", "/account"]) {
    const location = new URL((await visit(path)).headers.get("location") ?? "", "https://khipu.test");
    assert.equal(location.pathname, "/auth/login", `${path} should start sign-in`);
  }
});

/* A BACKGROUND REQUEST NEVER STARTS A LOGIN (khipu-private#395 review, round 11). After a session expires, the
   jobs poll, the refresh triggers and RSC fetches keep arriving; each sent to /auth/login minted a
   transaction cookie the fetch could never complete, and enough of them overflow the request
   header limit (431) for every page, /login included. Only a page the reader navigated to goes
   to the provider; anything else is sent to /login, which sets nothing, as Auth0 mode does. */
test("with no session, a background request is sent to /login and starts no login", async () => {
  for (const [path, mode] of [["/internal/jobs", "cors"], ["/goals", "cors"], ["/internal/prices/refresh", "same-origin"]] as const) {
    const response = await visit(path, "", mode);
    assert.equal(new URL(response.headers.get("location") ?? "", "https://khipu.test").pathname, "/login", path);
    assert.ok(!response.headers.getSetCookie().some((c) => c.startsWith("__Host-khipu-oidc-login-")), `${path} set a transaction cookie`);
  }
});

/* AND THE ONES THAT DO START A LOGIN ARE BOUNDED. Many tabs navigating at once each start one; the
   browser keeps every cookie for its ten minutes, so the count is capped instead of trusted. */
test("live login transactions are capped, so a burst of sign-ins cannot overflow the headers", async () => {
  // A browser's cookie jar, as far as this test needs one: set, replace, and delete on Max-Age=0.
  const jar = new Map<string, string>();
  const sent = () => [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
  const absorb = (response: Response) => {
    for (const line of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = line.split(";");
      const at = pair.indexOf("=");
      const [name, value] = [pair.slice(0, at), pair.slice(at + 1)];
      if (value === "" || attributes.some((a) => /max-age=0/i.test(a))) jar.delete(name);
      else jar.set(name, value);
    }
  };
  for (let i = 0; i < 12; i++) {
    const page = await visit("/goals", sent());
    const login = new URL(page.headers.get("location") ?? "", "https://khipu.test");
    absorb(await visit(login.pathname + login.search, sent()));
  }
  const live = [...jar.keys()].filter((name) => name.startsWith("__Host-khipu-oidc-login-"));
  assert.ok(live.length >= 1 && live.length <= 5, `${live.length} transaction cookies are live`);
});

test("a protected page without a live session starts sign-in with its return path", async () => {
  const response = await visit("/goals?view=plan");
  const to = new URL(response.headers.get("location")!);
  assert.equal(to.pathname, "/auth/login");
  assert.equal(to.searchParams.get("returnTo"), "/goals?view=plan");
});

/* ENDING ACCESS ENDS IT UNDER OIDC TOO (ADR-0040). The sealed cookie is the whole session,
   so nothing could end one before its three days were up: an owner who signed out
   everywhere left every copied cookie working. The proxy now compares the cookie's
   `createdAt` with the reader's cutoff and treats an older one as no session at all. */
test("a session from before the reader ended access is signed out at the door, and signing in again works", async t => {
  const response = await login();
  const cookie = cookieOf(response);
  requestCookie = cookie;
  const id = await current.currentUserId();
  const { globalScope, scopeFor } = await import("@/lib/scope");
  const { signOutEverywhere } = await import("@/services/account");
  const { sessionContext } = await import("@/services/operation");
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  try {
    t.mock.timers.tick(60 * 1000);
    await signOutEverywhere(sessionContext(scopeFor(id)));

    const page = await visit("/account", cookie);
    assert.equal(page.status, 307);
    assert.match(page.headers.getSetCookie().join("\n"), /__Host-khipu-oidc=;.*Max-Age=0/i, "the cookie is cleared");
    const poll = await visit("/internal/jobs", cookie, "cors");
    assert.equal(new URL(poll.headers.get("location")!).pathname, "/login", "a poll is signed out, not a 500");
    await assert.rejects(current.currentUserId(), current.NotAuthenticatedError, "and the page's own check refuses it");

    t.mock.timers.tick(1000);
    requestCookie = cookieOf(await login());
    assert.equal(await current.currentUserId(), id, "a new sign-in is the same reader, and it stands");
  } finally {
    t.mock.timers.reset();
    await globalScope().shared.identities.remove(id);
  }
});

/* X-243fdca6c8: A ROLL THAT LANDS AFTER LOGOUT DOES NOT BRING THE SESSION BACK. A request
   carrying a due cookie can still be in flight when the reader signs out; its response
   re-sets the old session after logout cleared it. Logout now leaves a marker in THIS
   browser, and a session created before it is no session: logout on one device signs that
   device out, and only that one, as it always did. */
test("a session cookie rolled by a request from before logout is refused after it", async t => {
  const response = await login();
  const cookie = cookieOf(response);
  requestCookie = cookie;
  const id = await current.currentUserId();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  try {
    t.mock.timers.tick(61 * 60 * 1000);
    const inFlight = await visit("/account", cookie);
    const late = cookieOf(inFlight);
    assert.ok(late.includes("__Host-khipu-oidc="), "the control: the roll did re-issue the cookie");
    const out = await visit("/auth/logout", cookie);
    const { OIDC_SIGNED_OUT_COOKIE } = await import("@/lib/auth/oidc");
    const marker = cookieOf(out).split("; ").filter((c) => c.startsWith(`${OIDC_SIGNED_OUT_COOKIE}=`) && c.length > OIDC_SIGNED_OUT_COOKIE.length + 1);
    assert.equal(marker.length, 1, "logout left its marker");

    /* The browser applies the late Set-Cookie after the logout's: the jar holds both. */
    const jar = [late, ...marker].join("; ");
    const after = await visit("/account", jar);
    assert.equal(after.status, 307);
    assert.match(after.headers.getSetCookie().join("\n"), /__Host-khipu-oidc=;.*Max-Age=0/i);
    requestCookie = jar;
    await assert.rejects(current.currentUserId(), current.NotAuthenticatedError);

    /* Signing in again in that browser clears the marker and works. */
    t.mock.timers.tick(1000);
    const again = await login();
    assert.match(again.headers.getSetCookie().join("\n"), new RegExp(`${marker[0]!.split("=")[0]}=;.*Max-Age=0`, "i"));
    requestCookie = cookieOf(again);
    assert.equal(await current.currentUserId(), id);
  } finally {
    t.mock.timers.reset();
    const { globalScope } = await import("@/lib/scope");
    await globalScope().shared.identities.remove(id);
  }
});
