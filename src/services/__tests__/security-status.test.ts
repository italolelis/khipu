import assert from "node:assert/strict";
import { test } from "node:test";
import { securityStatus } from "@/services/security-status";
import type { Factor } from "@/services/account";
import type { MethodKind, SignInMethod, SignInMethods } from "@/services/sign-in-methods";

/* ---------------------------------------------------------------------------
   THE ONE LINE AT THE TOP OF "SIGN-IN & SECURITY": what the parts add up to.

   Every state a person can be in, and the rule each one follows: say only what
   was read. A list that could not be read is "unknown" with its reason, never a
   reassurance; the second step is only reported on when there is a password for it
   to guard; and the counting is done here, in code, so the same person reads the
   same line on every visit.
--------------------------------------------------------------------------- */

const method = (kind: MethodKind, label = kind as string): SignInMethod => ({
  key: `${kind}:${Math.random()}`, kind, label, detail: null, addedAt: null, lastUsedAt: null,
  syncs: null, provider: null, current: false, removable: true, whyNot: null,
});
const list = (methods: SignInMethod[], readable = true): SignInMethods => ({
  methods, readable, canEdit: readable, canSetPassword: true,
  hasPassword: readable && methods.some((m) => m.kind === "password"),
});
const totp: Factor = { id: "t", type: "totp", name: null, createdAt: null, lastUsedAt: null };
const recovery: Factor = { id: "r", type: "recovery-code", name: null, createdAt: null, lastUsedAt: null };
const password = method("password", "Password");

const status = (methods: SignInMethods, factors: Factor[] = [], factorsReadable = true) =>
  securityStatus(methods, { factors, factorsReadable });

test("a list that could not be read is unknown, and says so, whatever else is known", () => {
  const s = status(list([method("password", "Password or passkeys")], false), [totp]);
  assert.equal(s.tone, "unknown");
  assert.match(s.text, /could not read how you sign in/);
});

test("one way in is the warning that matters most, ahead of the second step", () => {
  const s = status(list([password]), []);
  assert.equal(s.tone, "warn");
  assert.match(s.text, /^Only one way in\./);
});

test("a password with no second step is a warning, and names what to do", () => {
  const s = status(list([password, method("passkey")]), [recovery]);
  assert.equal(s.tone, "warn");
  assert.equal(s.text, "Two ways in, but your password has no second step yet.",
    "a recovery code is the way back in, not a second step");
});

test("a password with a second step is covered, and says why", () => {
  const s = status(list([password, method("passkey"), method("google")]), [totp, recovery]);
  assert.equal(s.tone, "pos");
  assert.equal(s.text, "Three ways in, and your password asks for a second step.");
});

test("no password at all is covered without a second step, because there is nothing to guess", () => {
  const s = status(list([method("passkey"), method("email-code")]), []);
  assert.equal(s.tone, "pos");
  assert.equal(s.text, "Two ways in, and none of them is a password.");
});

test("a password whose second step could not be checked says exactly that", () => {
  const s = status(list([password, method("passkey")]), [], false);
  assert.equal(s.tone, "unknown");
  assert.equal(s.text, "Two ways in. We could not check whether your password asks for a second step.");
});

test("no methods listed is unknown rather than a warning about zero", () => {
  assert.equal(status(list([])).tone, "unknown");
});

test("it counts KINDS of sign-in: two passkeys are not two separate ways in", () => {
  const s = status(list([method("passkey"), method("passkey")]));
  assert.equal(s.tone, "warn");
  assert.equal(s.text, "Every way in is a passkey. Add a different kind too, in case you lose them all at once.");
  assert.equal(status(list([method("passkey"), method("passkey"), method("email-code")])).text,
    "Two ways in, and none of them is a password.");
});

test("the second step is shown where it means something, and the rule lives here once", () => {
  assert.equal(status(list([method("passkey"), method("email-code")])).showSecondStep, false,
    "no password and nothing enrolled: a setup for a step that is not asked");
  assert.equal(status(list([password, method("passkey")])).showSecondStep, true);
  assert.equal(status(list([method("passkey"), method("google")]), [totp]).showSecondStep, true,
    "anything enrolled is always shown, whatever the open question about passkeys decides");
  assert.equal(status(list([method("password", "Password or passkeys")], false)).showSecondStep, true,
    "an unread list means nobody knows, so it is shown");
});
