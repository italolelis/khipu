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
  /* Advice was the last model call (#174), and #180 removed the client and deleted any
     key a reader had saved: the page says it is gone, not kept. */
  ["nothing goes to an AI model", /never sends anything to an ai model/i],
  ["a saved OpenRouter key was deleted", /own openrouter key.{0,80}deleted/i],
  ["how to delete everything", /delete everything/i],
] as const) {
  test(`it says: ${name}`, () => assert.match(words, re));
}

/* It also linked to `/settings`, where the saved model key could be found. The key was
   deleted by #180 and Settings holds nothing the page talks about, so the link went. */
test("it links back to the app", () => {
  assert.match(html, /href="\/"/);
  assert.doesNotMatch(html, /href="\/settings"/);
});

test("it uses no jargon a beginner would trip on", () => {
  assert.doesNotMatch(words, /ciphertext|M2M|machine-to-machine|envelope|argon|webauthn|\bDEK\b/i);
});

/* THE KEY AND THE SWITCH ARE GONE (#180), so the page promises neither: no AI key among
   what is stored, and no switch in Settings that turns AI off. */
test("it claims no AI key is stored and no AI switch exists", () => {
  assert.doesNotMatch(words, /your ai key|switch in settings that turns ai off|still stored there/i);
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
