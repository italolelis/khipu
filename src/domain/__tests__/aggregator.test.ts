import { test } from "node:test";
import assert from "node:assert/strict";
import { consentInForce } from "../aggregator";

/* ONE RULE FOR "IS THIS CONSENT IN FORCE", pure, in epoch seconds like `validUntil`. */
const NOW = 1_800_000_000;

test("A CONSENT IS IN FORCE ONLY WHILE STORED ACTIVE AND BEFORE ITS END DATE", () => {
  assert.equal(consentInForce({ status: "active", validUntil: NOW + 1 }, NOW), true);
  assert.equal(consentInForce({ status: "active", validUntil: NOW }, NOW), false, "the end date itself is over");
  assert.equal(consentInForce({ status: "active", validUntil: NOW - 60 }, NOW), false, "lapsed but still stored active");
  assert.equal(consentInForce({ status: "expired", validUntil: NOW + 999 }, NOW), false);
  assert.equal(consentInForce({ status: "revoked", validUntil: NOW + 999 }, NOW), false);
  assert.equal(consentInForce(null, NOW), false);
  assert.equal(consentInForce(undefined, NOW), false);
});
