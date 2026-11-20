import assert from "node:assert/strict";
import { test } from "node:test";
import { decideIdentity, type SignInIdentity } from "@/lib/auth/identity-decision";

const id = (sub: string, email: string | null, emailVerified: boolean): SignInIdentity =>
  ({ sub, email, emailVerified });

test("both emails verified and equal: the incoming Identity joins", () => {
  const existing = [id("auth0|a", "ada@example.test", true)];
  assert.deepEqual(decideIdentity(existing, id("google-oauth2|1", "ada@example.test", true)),
    { kind: "join" });
});

test("the match ignores case and surrounding whitespace", () => {
  const existing = [id("auth0|a", "Ada@Example.test", true)];
  assert.deepEqual(decideIdentity(existing, id("google-oauth2|1", "  ada@example.TEST ", true)),
    { kind: "join" });
});

test("verified on both sides but a different email: a new user", () => {
  const existing = [id("auth0|a", "ada@example.test", true)];
  assert.deepEqual(decideIdentity(existing, id("google-oauth2|1", "grace@example.test", true)),
    { kind: "new" });
});

test("THE TAKEOVER: an unverified incoming email never joins, and creates nothing", () => {
  const existing = [id("auth0|a", "ada@example.test", true)];
  assert.deepEqual(decideIdentity(existing, id("auth0|attacker", "ada@example.test", false)),
    { kind: "wait" });
});

test("an existing Identity whose email is unverified never absorbs a verified one", () => {
  const existing = [id("auth0|a", "ada@example.test", false)];
  assert.deepEqual(decideIdentity(existing, id("google-oauth2|1", "ada@example.test", true)),
    { kind: "new" });
});

test("an incoming Identity with no email waits: there is nothing to confirm", () => {
  assert.deepEqual(decideIdentity([], id("auth0|x", null, true)), { kind: "wait" });
  assert.deepEqual(decideIdentity([], id("auth0|x", "   ", true)), { kind: "wait" });
});

test("no existing Identities and a verified email: a new user", () => {
  assert.deepEqual(decideIdentity([], id("auth0|x", "ada@example.test", true)), { kind: "new" });
});

test("an unverified incoming email waits even when nobody else has it", () => {
  assert.deepEqual(decideIdentity([], id("auth0|x", "ada@example.test", false)), { kind: "wait" });
});

test("a user already holding two Identities takes a third on either one's email", () => {
  const existing = [
    id("auth0|a", "ada@example.test", true),
    id("google-oauth2|1", "ada.work@example.test", true),
  ];
  assert.deepEqual(decideIdentity(existing, id("github|9", "ada.work@example.test", true)),
    { kind: "join" });
});
