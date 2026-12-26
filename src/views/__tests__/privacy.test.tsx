import assert from "node:assert/strict";
import { test } from "node:test";
import { FORBIDDEN, pageContract, render, text } from "./render";

const { Privacy } = await import("@/views/Privacy");

/* ---------------------------------------------------------------------------
   The privacy page says the six things it owes a reader, in words a beginner
   can follow, and holds the page contract in its figureless shape. Each claim
   is checked against the code where it is written (`views/Privacy.tsx`); this
   file guards that none of them is quietly dropped.
--------------------------------------------------------------------------- */

const html = render(<Privacy signIn={{ mode: "auth0" }} />);
const words = text(html);

test("it holds the page contract: one h1, a title, no hero card", () => {
  pageContract(html, "/privacy");
});

for (const [name, re] of [
  ["what Khipu stores", /what khipu stores/i],
  ["where it is kept", /your own database/i],
  ["the server operator can read everything", /whoever runs the server can read everything/i],
  ["bank logins are encrypted but the key sits beside the app", /key .{0,40}beside the app/i],
  ["what Auth0 holds", /auth0 holds/i],
  ["Auth0 never holds finances", /never your (money|finances)/i],
  /* Advice was the last model call (#174): no feature sends anything now, and a key a
     reader saved is named as kept and unused rather than left implying it still works. */
  ["nothing goes to an AI model", /no longer sends anything to an ai model/i],
  ["a saved OpenRouter key is not used", /own openrouter key.{0,80}nothing uses it/i],
  ["how to delete everything", /delete everything/i],
] as const) {
  test(`it says: ${name}`, () => assert.match(words, re));
}

test("it links back to the app and names its sources of truth", () => {
  assert.match(html, /href="\/"/);
  assert.match(html, /href="\/settings"/);
});

test("it uses no jargon a beginner would trip on", () => {
  assert.doesNotMatch(words, /ciphertext|M2M|machine-to-machine|envelope|argon|webauthn|\bDEK\b/i);
});

test("no placeholder reaches the screen", () => {
  assert.doesNotMatch(words, FORBIDDEN);
});

/* THE OWNER'S RULE FOR THE FRONT DOOR, EXTENDED HERE (khipu-private#303 review): "account" is not the word
   for what a person has in Khipu, it is "your Khipu". The plural stays: a bank account is a
   thing the page really does mean. And "access token" is never left unexplained. */
test("no 'account' in the sign-in sense, and an access token is explained in plain words", () => {
  assert.doesNotMatch(words, /\baccount\b/i);
  assert.match(words, /access token.{0,15}is a long secret code/i);
  assert.match(words, /cancel it there at any time/i);
});

/* UNDER OIDC THE PAGE MUST NOT NAME AUTH0 (khipu-private#394 review). Every sentence here is a claim about
   the code, and on an OIDC deployment Auth0 is never contacted: the claims are about the
   sign-in provider the person running Khipu chose, and the page links to it. */
test("under OIDC it names the configured provider, never Auth0, and still says it never gets your finances", () => {
  const oidc = render(<Privacy signIn={{ mode: "oidc", home: "https://id.example/" }} />);
  const said = text(oidc);
  assert.doesNotMatch(said, /auth0/i);
  assert.match(said, /sign-in provider/i);
  assert.match(oidc, /href="https:\/\/id\.example\/"/);
  assert.match(said, /never your (money|finances)/i);
  assert.doesNotMatch(said, FORBIDDEN);
  pageContract(oidc, "/privacy");
});
