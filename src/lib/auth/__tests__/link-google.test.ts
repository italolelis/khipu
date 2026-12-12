import assert from "node:assert/strict";
import { test } from "node:test";
import { intentSpent, linkDestination } from "../link-google";

/* The route's one decision (khipu-private#303 review). A refusal with no intent signed a person out
   for nothing; only a refusal AFTER the intent was spent may end the session. */

test("no intent: refused quietly, the session is left alone", () => {
  assert.deepEqual(linkDestination({ linked: false, why: "no-intent" }), { to: "/account/security?link=refused", signOut: false });
});

test("a spent intent that was refused ends the Google session, which belongs to nobody of ours", () => {
  assert.equal(linkDestination({ linked: false, why: "held-by-another" }).signOut, true);
});

/* X-edc7a27576: a session that is not Google's is not Auth0's answer, so it is refused quietly. */
test("a session that is not Google's is refused quietly: nobody is signed out and the intent is kept", () => {
  const outcome = { linked: false, why: "not-google" } as const;
  assert.deepEqual(linkDestination(outcome), { to: "/account/security?link=refused", signOut: false });
  assert.equal(intentSpent(outcome), false);
});

test("every other outcome spends the intent, so its cookie is cleared", () => {
  for (const outcome of [{ linked: true }, { linked: false, why: "no-intent" }, { linked: false, why: "held-by-another" }] as const) {
    assert.equal(intentSpent(outcome), true, JSON.stringify(outcome));
  }
});

test("linked: back to /account with the done notice", () => {
  assert.deepEqual(linkDestination({ linked: true }), { to: "/account/security?link=done", signOut: false });
});
