/* What the three app sign-in tests share: the app's half of the handoff, spoken to the real
   route handlers. The proxy is each test's own to run, since what it does is the mode. */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { NextRequest } from "next/server";

export const CALLBACK = "money.khipu.app:/callback";

export function appRequest() {
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(8).toString("hex");
  const params = new URLSearchParams({
    response_type: "code", client_id: "khipu-app", redirect_uri: CALLBACK, state, device_name: "Phone",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  });
  return { verifier, state, path: `/oauth/authorize?${params}` };
}

/** The outcome in a redirect to the app, having checked it is one and carries the app's state. */
export function outcomeOf(res: Response, state: string): URLSearchParams {
  const url = new URL(res.headers.get("location") ?? "", "https://not-the-app.test");
  assert.equal(url.protocol + url.pathname, CALLBACK, `not sent to the app: ${url.href}`);
  assert.equal(url.searchParams.get("state"), state);
  assert.match(res.headers.get("cache-control") ?? "", /no-store/);
  return url.searchParams;
}

/**
 * Where the confirmation's one button posts, having checked that this IS the confirmation: it
 * names the device, redirects nowhere, holds no code, and cannot be framed by another page.
 */
export async function confirmation(res: Response): Promise<string> {
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("location"), null);
  assert.match(res.headers.get("cache-control") ?? "", /no-store/);
  assert.match(res.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  /* `no-referrer` would make the browser post `Origin: null`, and the button would be refused. */
  assert.equal(res.headers.get("referrer-policy"), "same-origin");
  const html = await res.text();
  assert.match(html, /<h1>Sign in on Phone\?<\/h1>/);
  assert.equal(html.match(/<button/g)?.length, 1);
  const action = /<form method="post" action="([^"]+)">/.exec(html);
  assert.ok(action, "the page has no form");
  return action[1]!.replaceAll("&amp;", "&");
}

/** The button pressed: what a browser sends for a form on a page of `origin`. */
export const press = (at: string, path: string, headers: Record<string, string> = {}) =>
  new NextRequest(new URL(path, at), { method: "POST", headers: { host: new URL(at).host, origin: at, ...headers } });

export function tokenRequest(origin: string, body: Record<string, string>, headers: Record<string, string> = {}) {
  return new NextRequest(`${origin}/oauth/token`, {
    method: "POST", headers: { host: new URL(origin).host, "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams({ client_id: "khipu-app", ...body }).toString(),
  });
}

export const codeGrant = (code: string, verifier: string) =>
  ({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: CALLBACK });
export const refreshGrant = (refresh_token: string) => ({ grant_type: "refresh_token", refresh_token });

export type Tokens = { access_token: string; refresh_token: string; token_type: string; expires_in: number };
export const passed = (res: Response) => res.headers.get("x-middleware-next") === "1";
