import assert from "node:assert/strict";
import { test } from "node:test";
import { bunqKind } from "../adapters/bunq";

/* ---------------------------------------------------------------------------
   What kind of account a bunq monetary account is.

   bunq's API SAYS: each account arrives wrapped in its type —
   `MonetaryAccountBank`, `MonetaryAccountSavings`, `MonetaryAccountJoint`,
   `MonetaryAccountExternalSavings` — and the adapter used to ignore it and
   guess from the account's name, so a savings account called "Emergency
   Funds" became a current account. The type decides; the name is only the
   fallback for an account whose type says nothing either way.
--------------------------------------------------------------------------- */

test("THE TYPE BUNQ STATES DECIDES", () => {
  assert.equal(bunqKind("MonetaryAccountSavings", "Emergency Funds"), "savings");
  assert.equal(bunqKind("MonetaryAccountExternalSavings", "Anything"), "savings");
  assert.equal(bunqKind("MonetaryAccountBank", "Main"), "checking");
  assert.equal(bunqKind("MonetaryAccountJoint", "The two of us"), "checking");
});

test("and the name is the fallback it always was, for a type that does not say", () => {
  assert.equal(bunqKind("MonetaryAccountBank", "Travel Savings"), "savings");
  assert.equal(bunqKind(undefined, "Round-ups"), "savings");
  assert.equal(bunqKind(undefined, "Groceries"), "checking");
});
