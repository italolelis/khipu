import assert from "node:assert/strict";
import { test } from "node:test";
import { linkDestination } from "../link-google";

/* The route's one decision (khipu-private#303 review). A refusal with no intent signed a person out
   for nothing; only a refusal AFTER the intent was spent may end the session. */

test("no intent: refused quietly, the session is left alone", () => {
  assert.deepEqual(linkDestination({ linked: false, why: "no-intent" }), { to: "/account/security?link=refused", signOut: false });
});

test("a spent intent that was refused ends the Google session, which belongs to nobody of ours", () => {
  for (const why of ["not-google", "held-by-another"] as const) {
    assert.equal(linkDestination({ linked: false, why }).signOut, true, why);
  }
});

test("linked: back to /account with the done notice", () => {
  assert.deepEqual(linkDestination({ linked: true }), { to: "/account/security?link=done", signOut: false });
});
