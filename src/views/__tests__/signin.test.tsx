import assert from "node:assert/strict";
import { test } from "node:test";
import { FORBIDDEN, mockNavigation, pageContract, render, text } from "./render";
import type { CodeClient } from "@/lib/auth/passwordless-flow";

mockNavigation("/login");
const { SignIn } = await import("@/views/SignIn");
const { CheckInbox } = await import("@/views/CheckInbox");
const { handoffs } = await import("@/lib/auth/handoff");

/* ---------------------------------------------------------------------------
   The front door in every state a person can meet it: idle, code sent, wrong,
   expired, rate-limited, waiting for the inbox. khipu-private#306, seam 3 of khipu-private#303.

   THE SDK'S PASSWORDLESS CLIENT IS A STUB IN EVERY RENDER and none of these
   states reaches Auth0. The states are the view's `initial` prop, so no click
   is needed; what a click DOES with the SDK is `passwordless-flow.test.ts`.
--------------------------------------------------------------------------- */

const stub: CodeClient = { start: async () => {}, verify: async () => {} };
const view = (mode: "login" | "signup", initial?: Parameters<typeof SignIn>[0]["initial"], returnTo = "/") =>
  render(<SignIn mode={mode} returnTo={returnTo} links={handoffs(mode, returnTo)} initial={initial} client={stub} />);

const login = view("login");
const signup = view("signup");

for (const [name, html, where] of [["login", login, "/login"], ["signup", signup, "/signup"]] as const) {
  test(`${name}: holds the page contract in its figureless shape`, () => pageContract(html, where));
  test(`${name}: sits on the centred card, outside the dashboard frame`, () => {
    assert.match(html, /data-slot="auth-card"/);
    assert.doesNotMatch(html, /data-slot="(sidebar|app-bar)"/);
  });
  test(`${name}: shows the Khipu wordmark`, () => assert.match(html, /<span class="sr-only">Khipu<\/span>/));
}

test("idle: one email field and 'Send me a code'", () => {
  const words = text(login);
  assert.match(login, /type="email"/);
  assert.match(login, /autoComplete="username webauthn"|autocomplete="username webauthn"/i, "the token that lets a browser offer a saved passkey");
  assert.match(words, /Send me a code/);
  assert.doesNotMatch(login, /one-time-code/);
});

test("code sent: names the address and offers a six-digit, paste-friendly field", () => {
  const html = view("login", { step: "code", email: "ana@example.com" });
  const words = text(html);
  assert.match(words, /six-digit code to ana@example\.com/);
  assert.match(html, /autoComplete="one-time-code"|autocomplete="one-time-code"/i);
  assert.match(html, /input[Mm]ode="nume/i); // spelled short: the design-system guard greps the literal
  assert.doesNotMatch(html, /maxLength|maxlength/, "a maxLength cuts a pasted '123 456' before it is cleaned");
  assert.match(words, /Send a new code/);
  assert.match(words, /Use a different email/);
});

for (const [problem, say] of [
  ["wrong", /not right.*try again/i],
  ["expired", /run out of time.*ask for a new one/i],
  ["rate-limited", /too many codes.*wait a few minutes/i],
  ["unreachable", /could not reach.*try again/i],
] as const) {
  test(`${problem}: says what to do, as an alert`, () => {
    const html = view("login", { step: "code", email: "ana@example.com", problem });
    assert.match(html, /role="alert"/);
    assert.match(text(html), say);
  });
}

test("a rate limit on the first request shows on the email step", () => {
  const html = view("login", { step: "email", email: "ana@example.com", problem: "rate-limited" });
  assert.match(text(html), /too many codes/i);
  assert.match(html, /Send me a code/);
});

test("login: Google and password hand off to Auth0, and 'new to Khipu' goes to sign-up", () => {
  const html = view("login", undefined, "/goals");
  assert.match(html, /href="\/auth\/login\?connection=google-oauth2&amp;returnTo=%2Fgoals"/);
  assert.match(html, /href="\/auth\/login\?connection=[^"]*&amp;returnTo=%2Fgoals"[^>]*>Use a password/);
  assert.doesNotMatch(html, /screen_hint/);
  assert.match(html, /Continue with Google/);
  assert.match(html, /href="\/signup"/);
});

test("signup: 'Create with a password' opens Auth0's sign-up screen", () => {
  assert.match(signup, /screen_hint=signup[^"]*"[^>]*>Create with a password/);
  assert.match(text(signup), /Create your Khipu/);
  assert.match(signup, /href="\/login"/);
});

test("signup: one plain sentence about where data lives, linking /privacy", () => {
  assert.match(text(signup), /stay in the database this Khipu runs on/);
  assert.match(signup, /href="\/privacy"/);
  assert.doesNotMatch(login, /href="\/privacy"/);
});

test("waiting: 'check your inbox to finish', the address, and a way to sign out", () => {
  const html = render(<CheckInbox email="ana@example.com" />);
  const words = text(html);
  assert.match(words, /Check your inbox to finish/);
  assert.match(words, /ana@example\.com/);
  assert.match(html, /href="\/auth\/logout"/);
  assert.match(words, /sign in again/i);
  assert.match(html, /data-slot="auth-card"/);
  assert.equal((html.match(/<h1[\s>]/g) ?? []).length, 1);
});

/* UNDER OIDC NOBODY SENT A MESSAGE (khipu-private#395 review, round 7). The provider decides whether the email is
   confirmed (ADR-0018) and Khipu sends nothing, so "we sent a message" would be false: the page says
   who has not confirmed it and where to do it, and keeps the same way out. */
test("waiting under OIDC: the provider confirms the email, and nothing claims a message was sent", () => {
  const html = render(<CheckInbox email="ana@example.com" confirm={{ by: "provider", url: "https://id.example" }} />);
  const words = text(html);
  assert.doesNotMatch(words, /we sent|inbox|press the link/i);
  assert.match(words, /ana@example\.com/);
  assert.match(words, /sign-in provider/i);
  assert.match(html, /href="https:\/\/id\.example"/);
  assert.match(html, /href="\/auth\/logout"/);
  assert.doesNotMatch(words, JARGON);
  assert.doesNotMatch(words, FORBIDDEN);
  assert.equal((html.match(/<h1[\s>]/g) ?? []).length, 1);
});

test("waiting: still reads well when the provider sent no address", () => {
  const words = text(render(<CheckInbox email={null} />));
  assert.match(words, /We sent you a message/);
  assert.doesNotMatch(words, FORBIDDEN);
});

/* THE OWNER'S RULE FOR THESE PAGES: plain words for a beginner, never "account"
   in the sign-in sense (it is "your Khipu"), no provider or protocol vocabulary. */
const JARGON = /\baccount\b|\bOTP\b|one-time|passwordless|\btoken\b|\bauth0\b|credential|authenticat|\bSSO\b|\bOAuth\b|webauthn|magic link|\bverify\b|\bverification\b/i;
const everyState = [
  login, signup,
  view("login", { step: "code", email: "ana@example.com" }),
  view("signup", { step: "code", email: "ana@example.com", resent: true }),
  ...(["wrong", "expired", "rate-limited", "unreachable"] as const)
    .map((problem) => view("login", { step: "code", email: "ana@example.com", problem })),
  render(<CheckInbox email="ana@example.com" />),
  view("login", { capability: "button" }),
  view("signup", { step: "offer" }),
  ...(["cancelled", "not-supported", "nothing-saved", "unreachable", "failed"] as const)
    .flatMap((passkeyProblem) => [
      view("login", { capability: "button", passkeyProblem }),
      view("signup", { step: "offer", passkeyProblem }),
    ]),
];

test("every state is in plain words: no jargon, no 'account'", () => {
  for (const html of everyState) assert.doesNotMatch(text(html), JARGON);
});

test("no placeholder reaches the screen in any state", () => {
  for (const html of everyState) assert.doesNotMatch(text(html), FORBIDDEN);
});

/* ------------------------------ passkeys (khipu-private#309) ------------------------------ */

test("a browser with no conditional sign-in gets one plain 'Sign in with a passkey' button", () => {
  const html = view("login", { capability: "button" });
  assert.match(text(html), /Sign in with a passkey/);
  assert.match(html, /autoComplete="username webauthn"|autocomplete="username webauthn"/i, "the field still carries the token");
});

test("before the page has asked the browser, and where it offers a passkey from the field, there is no button", () => {
  assert.doesNotMatch(text(login), /Sign in with a passkey/, "the server render does not know yet");
  assert.doesNotMatch(text(view("login", { capability: "conditional" })), /Sign in with a passkey/);
  assert.doesNotMatch(text(view("login", { capability: "none" })), /Sign in with a passkey/, "no passkeys here at all");
});

test("the button is not on the code step", () => {
  assert.doesNotMatch(text(view("login", { step: "code", email: "ana@example.com", capability: "button" })), /Sign in with a passkey/);
});

for (const [problem, say] of [
  ["cancelled", /nothing was changed.*use a code from your email/i],
  ["not-supported", /cannot use passkeys.*use a code/i],
  ["nothing-saved", /no passkey for Khipu saved on this device.*use a code/i],
  ["unreachable", /could not reach.*try again/i],
] as const) {
  test(`passkey ${problem}: says what happened and what to do, as an alert`, () => {
    const html = view("login", { capability: "button", passkeyProblem: problem });
    assert.match(html, new RegExp(`data-passkey-problem="${problem}"`));
    assert.match(html, /role="alert"/);
    assert.match(text(html), say);
  });
}

test("after signing up by code, 'Add a passkey on this device' is offered, and skipping is one press", () => {
  const html = view("signup", { step: "offer", email: "ana@example.com" });
  const words = text(html);
  assert.match(words, /Add a passkey on this device/);
  assert.match(words, /Not now/);
  assert.match(words, /Your Khipu is ready/);
  assert.equal((html.match(/<h1[\s>]/g) ?? []).length, 1);
  assert.doesNotMatch(words, /Continue with Google/, "the offer is one decision, not another menu");
});

test("the offer holds the page contract in its figureless shape", () => pageContract(view("signup", { step: "offer" }), "/signup"));
