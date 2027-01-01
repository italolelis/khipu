import assert from "node:assert/strict";
import { test } from "node:test";
import {
  APP_CLIENT_ID, APP_REDIRECT_URI, authorizeAgainPath, parseAuthorize, parseTokenRequest,
} from "../app-handoff";
import { safeReturnTo } from "../passwordless-flow";

/* What the native app's two OAuth routes accept, with no store and no session (ADR-0045).
   RFC 6749 § 4.1.2.1 is the rule that matters most: a wrong client or redirect is never
   answered with a redirect. */

const GOOD: Record<string, string> = {
  response_type: "code", client_id: "khipu-app", redirect_uri: "money.khipu.app:/callback",
  code_challenge: "c".repeat(43), code_challenge_method: "S256", device_name: "Phone", state: "s t&a=te",
};
const query = (changes: Record<string, string | undefined> = {}) => {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...GOOD, ...changes })) if (v !== undefined) params.set(k, v);
  return params;
};

test("a good request is read", () => {
  assert.deepEqual(parseAuthorize(query()), {
    kind: "ok",
    request: { codeChallenge: "c".repeat(43), deviceName: "Phone", state: "s t&a=te", reauthenticated: false },
  });
});

for (const [name, changes] of Object.entries({
  "another redirect": { redirect_uri: "https://evil.test/cb" },
  "the link it was before #207": { redirect_uri: "https://khipu.money/app/callback" },
  "our scheme with another path": { redirect_uri: "money.khipu.app://callback" },
  "a redirect that only starts like ours": { redirect_uri: `${APP_REDIRECT_URI}/x` },
  "our redirect with a query": { redirect_uri: `${APP_REDIRECT_URI}?a=1` },
  "no redirect": { redirect_uri: undefined },
  "another client": { client_id: "other" },
  "no client": { client_id: undefined },
})) {
  test(`${name.toUpperCase()} IS ANSWERED ON A PAGE, NEVER REDIRECTED`, () => {
    assert.deepEqual(parseAuthorize(query(changes)), { kind: "page" });
  });
}

test("and so is one sent twice, where the second might be the one obeyed", () => {
  const twice = query();
  twice.append("redirect_uri", "https://evil.test/cb");
  assert.deepEqual(parseAuthorize(twice), { kind: "page" });
});

for (const [name, changes, error] of [
  ["the implicit flow", { response_type: "token" }, "unsupported_response_type"],
  ["no response type", { response_type: undefined }, "invalid_request"],
  ["PKCE plain", { code_challenge_method: "plain" }, "invalid_request"],
  ["no method, which means plain", { code_challenge_method: undefined }, "invalid_request"],
  ["no challenge", { code_challenge: undefined }, "invalid_request"],
  ["a challenge that is no SHA-256", { code_challenge: "short" }, "invalid_request"],
  ["no device name", { device_name: "  " }, "invalid_request"],
] as const) {
  test(`${name} goes back to the app as ${error}, with its state`, () => {
    const parsed = parseAuthorize(query(changes));
    assert.equal(parsed.kind, "redirect");
    const url = new URL(parsed.kind === "redirect" ? parsed.to : "");
    assert.equal(url.protocol + url.pathname, "money.khipu.app:/callback");
    assert.equal(url.searchParams.get("error"), error);
    assert.equal(url.searchParams.get("state"), "s t&a=te");
    assert.equal(url.searchParams.has("code"), false);
  });
}

test("a state too long for the sign-in cookie is refused before the sign-in, and not echoed", () => {
  const parsed = parseAuthorize(query({ state: "é".repeat(100) }));
  assert.equal(parsed.kind, "redirect");
  assert.equal(new URL(parsed.kind === "redirect" ? parsed.to : "").searchParams.has("state"), false);
});

test("the request survives signing in again, marked so it is asked once", () => {
  const parsed = parseAuthorize(query());
  assert.ok(parsed.kind === "ok");
  const path = authorizeAgainPath(parsed.request);
  assert.equal(safeReturnTo(path), path, "returnTo would not bring it back");
  assert.deepEqual(parseAuthorize(new URL(path, "https://khipu.test").searchParams),
    { kind: "ok", request: { ...parsed.request, reauthenticated: true } });
});

const exchange = {
  grant_type: "authorization_code", client_id: APP_CLIENT_ID, code: "abc", code_verifier: "v".repeat(43),
  redirect_uri: APP_REDIRECT_URI,
};
const form = (body: Record<string, string | undefined>) =>
  new URLSearchParams(Object.entries(body).filter((e): e is [string, string] => e[1] !== undefined));

test("the token endpoint reads its two grants", () => {
  assert.deepEqual(parseTokenRequest(form(exchange)), { grant: "authorization_code", code: "abc", verifier: "v".repeat(43) });
  assert.deepEqual(parseTokenRequest(form({ grant_type: "refresh_token", client_id: APP_CLIENT_ID, refresh_token: "r" })),
    { grant: "refresh_token", refreshToken: "r" });
});

for (const [name, changes, error] of [
  ["no client", { client_id: undefined }, "invalid_client"],
  ["another grant", { grant_type: "password" }, "unsupported_grant_type"],
  ["no grant", { grant_type: undefined }, "invalid_request"],
  ["no verifier", { code_verifier: undefined }, "invalid_request"],
  ["a short verifier", { code_verifier: "v".repeat(42) }, "invalid_request"],
  ["the redirect it was before #207", { redirect_uri: "https://khipu.money/app/callback" }, "invalid_grant"],
  ["another redirect than the code's", { redirect_uri: "https://evil.test" }, "invalid_grant"],
] as const) {
  test(`the token endpoint answers ${name} with ${error}`, () => {
    const answer = parseTokenRequest(form({ ...exchange, ...changes }));
    assert.equal("error" in answer && answer.error, error);
  });
}
