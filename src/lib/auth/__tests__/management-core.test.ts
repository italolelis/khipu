import assert from "node:assert/strict";
import { test } from "node:test";
import { failureMessage, providerDetail, providerRefusal } from "@/lib/auth/management-core";

/* ---------------------------------------------------------------------------
   WHAT A REFUSAL FROM THE SIGN-IN SERVICE SAYS TO THE READER.

   Its messages used to reach the Account page as written, so a reader could be
   told "Could not authenticate to the Auth0 Management API (403). Check that the
   M2M application is authorised…". The provider is not the reader's business, and
   that sentence is not theirs to act on. The operator's detail goes to the server
   log; the reader gets a sentence about their own change.

   AN ALLOW-LIST. A list of banned words was tried first and review got two
   provider sentences past it, both asserted below.
--------------------------------------------------------------------------- */

const PROVIDER_WORDS = /auth0|guardian|connection|tenant|client|scope|grant|management|\bapi\b|m2m|token|audience|payload|properties|\{|"/i;

test("the few refusals about the reader's own change are told, in Khipu's words", () => {
  assert.equal(failureMessage(400, "The specified new email already exists"),
    "That email address is already used by another sign-in. Nothing was changed.");
  assert.match(failureMessage(400, "PasswordStrengthError: Password is too weak"), /too easy to guess/);
  assert.match(failureMessage(400, "Object didn't pass validation for format email: invalid email"), /does not look like an email/);
});

test("anything else is replaced, including the two that got past a list of banned words", () => {
  for (const detail of [
    "Missing required parameter: audience",
    "Payload validation error: 'Additional properties not allowed: user_metadata'.",
    "Insufficient scope, expected any of: update:users",
    "Connection Username-Password-Authentication is not enabled for this client",
    "Something nobody anticipated",
  ]) {
    const said = failureMessage(400, detail);
    assert.doesNotMatch(said, PROVIDER_WORDS, `"${detail}" leaked as "${said}"`);
    assert.equal(said, "That change was refused. Nothing was changed.");
  }
});

test("each kind of failure has its own plain sentence, and none names the provider", () => {
  const said = [401, 403, 404, 429, 500, 503, 0].map((s) => failureMessage(s, "Unauthorized: Auth0 Management API"));
  for (const s of said) assert.doesNotMatch(s, PROVIDER_WORDS);
  assert.match(failureMessage(403, ""), /permission/);
  assert.match(failureMessage(429, ""), /Wait a minute/);
  assert.match(failureMessage(503, ""), /could not be reached/);
  assert.ok(new Set(said).size >= 4, "not one sentence for everything");
});

test("every body shape is read the same way, so no path hands raw JSON onward", () => {
  assert.equal(providerDetail(`{"message":"The specified new email already exists"}`), "The specified new email already exists");
  assert.equal(providerDetail(`{"error":"invalid_request","error_description":"Missing required parameter: audience"}`),
    "Missing required parameter: audience");
  assert.equal(providerDetail("plain text"), "plain text");
});

test("the provider's detail goes to the log the operator docs point at, and only there", () => {
  const lines: string[] = [];
  const e = providerRefusal("a Management API token", 401, `{"error":"access_denied","error_description":"Unauthorized"}`, (l) => lines.push(l));
  assert.deepEqual(lines, ["[account] the identity provider refused a Management API token (401): Unauthorized"]);
  assert.equal(e.status, 401);
  assert.doesNotMatch(e.message, PROVIDER_WORDS);
  assert.doesNotMatch(e.message, /Unauthorized/);
});
