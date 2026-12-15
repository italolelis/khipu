import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { ManagementError } from "@/lib/auth/management-core";
import {
  accountOverview, changeEmail, changeName, management, recordAccountChange, removeTwoFactor,
  requestPasswordReset, startTwoFactorEnrolment,
} from "@/services/account";
import { PermissionDenied, sessionContext, systemContext, type Ctx, type Permission } from "@/services/operation";
import type { SignInProof } from "@/lib/auth/recent-sign-in";
import { SignInAgain } from "@/services/recent-sign-in";

/** A session that signed in a moment ago (khipu-private#327); the stale cases are their own tests. */
const RECENT: SignInProof = { auth: "on", signedInAt: Math.floor(Date.now() / 1000) };

/** A refusal the reader sees: the expected sentence, and never the provider's name. */
const plainly = (expected: RegExp) => (e: unknown) => {
  const message = e instanceof Error ? e.message : String(e);
  assert.match(message, expected);
  assert.doesNotMatch(message, /auth0/i, `the reader was told "${message}"`);
  return true;
};

/* ---------------------------------------------------------------------------
   ACCOUNT SECURITY (khipu-private#257). THE MANAGEMENT API IS REPLACED, AND NOTHING HERE
   REACHES AUTH0: `management` is the Service's seam for the outbound calls, and
   every test swaps its members for recorders. `calls` is what Auth0 would have
   been asked, so "refused a token" is asserted as "and Auth0 heard nothing", which
   is the half of the claim that matters (a thief's request must not cost a call).

   THE FIVE ACCOUNT Operations AND `accountOverview` ARE TRIED WITH EVERY KIND OF
   TOKEN HOLDING EVERY PERMISSION, because a refusal that only holds for a token
   missing a Permission is a refusal of the wrong thing.
--------------------------------------------------------------------------- */

const real = { ...management };
const calls: string[] = [];
let methods: { id: string; type: string }[] = [];

function stub(overrides: Partial<typeof management> = {}): void {
  Object.assign(management, {
    authEnabled: () => true,
    enabled: () => true,
    getUser: async (sub: string) => { calls.push(`getUser:${sub}`); return { user_id: sub, email: "owner@example.invalid", name: "Owner", email_verified: true, identities: [{ provider: "auth0", connection: "db", isSocial: false }] }; },
    updateName: async (sub: string, name: string) => { calls.push(`updateName:${sub}:${name}`); return {}; },
    updateEmail: async (sub: string, email: string) => { calls.push(`updateEmail:${sub}:${email}`); return {}; },
    sendPasswordReset: async (email: string) => { calls.push(`reset:${email}`); },
    listAuthMethods: async () => { calls.push("listAuthMethods"); return methods; },
    deleteAuthMethod: async (_s: string, id: string) => { calls.push(`delete:${id}`); },
    createEnrollmentTicket: async () => { calls.push("ticket"); return { ticket_id: "t", ticket_url: "https://auth.example.invalid/enrol" }; },
    ...overrides,
  });
}

afterEach(() => { Object.assign(management, real); calls.length = 0; methods = []; });

async function user() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `acct-${scope.userId}@example.invalid`, name: "Before" });
  return scope;
}

const every = (scope: Awaited<ReturnType<typeof user>>): Ctx[] => {
  const all: Permission[] = [
    "khipu.read", "khipu.profile.read", "khipu.profile.write", "khipu.ai.write", "khipu.jobs.read",
  ];
  return [
    { scope, actor: { kind: "PAT", id: "p1", permissions: all } },
    { scope, actor: { kind: "AUTH0_TOKEN", clientId: "app", permissions: all } },
  ];
};

const SUB = "auth0|abc";

test("EVERY ACCOUNT OPERATION REFUSES EVERY TOKEN, HOLDING EVERY PERMISSION, BEFORE AUTH0 IS CONTACTED", async () => {
  stub();
  const scope = await user();
  for (const ctx of every(scope)) {
    const attempts: [string, () => Promise<unknown>][] = [
      ["accountOverview", () => accountOverview(ctx, { sub: SUB })],
      ["changeName", () => changeName(ctx, { sub: SUB, name: "X" })],
      ["changeEmail", () => changeEmail(ctx, { signIn: RECENT, sub: SUB, email: "x@example.invalid" })],
      ["requestPasswordReset", () => requestPasswordReset(ctx, { sub: SUB })],
      ["startTwoFactorEnrolment", () => startTwoFactorEnrolment(ctx, { signIn: RECENT, sub: SUB })],
      ["removeTwoFactor", () => removeTwoFactor(ctx, { signIn: RECENT, sub: SUB, methodId: "m" })],
      ["recordAccountChange", () => recordAccountChange(ctx, { change: "name", name: "X" })],
    ];
    for (const [name, attempt] of attempts) {
      await assert.rejects(attempt, (e) => e instanceof PermissionDenied && /signed-in session/.test(e.message), `${ctx.actor.kind} ${name}`);
    }
  }
  assert.deepEqual(calls, [], "Auth0 was never asked");
  assert.equal((await scope.store.users.current())?.name, "Before", "nothing was mirrored locally");
  assert.deepEqual((await scope.store.audit.list(20)).filter((r) => r.operation.startsWith("record")), []);
});

test("THE EMAIL AND THE SECOND STEP ASK FOR A RECENT SIGN-IN FIRST, AND AUTH0 HEARS NOTHING UNTIL THEN (khipu-private#327)", async () => {
  methods = [{ id: "totp1", type: "totp" }, { id: "key1", type: "webauthn-roaming" }];
  stub();
  const scope = await user();
  const ctx = sessionContext(scope);
  const stale: SignInProof[] = [
    { auth: "on", signedInAt: Math.floor(Date.now() / 1000) - 3600 },
    { auth: "on", signedInAt: null },
  ];
  for (const signIn of stale) {
    await assert.rejects(changeEmail(ctx, { sub: SUB, email: "new@example.invalid", signIn }), SignInAgain);
    await assert.rejects(startTwoFactorEnrolment(ctx, { sub: SUB, signIn }), SignInAgain);
    await assert.rejects(removeTwoFactor(ctx, { sub: SUB, methodId: "key1", signIn }), SignInAgain);
  }
  assert.deepEqual(calls, [], "Auth0 was never asked");
  assert.equal((await scope.store.users.current())?.email, `acct-${scope.userId}@example.invalid`, "nothing was mirrored");

  /* Not asked: a name is a label, and a reset link proves the mailbox by itself. */
  await changeName(ctx, { sub: SUB, name: "Still fine" });
  /* And an instance with no sign-in has nothing to repeat. */
  stub({ enabled: () => false, authEnabled: () => false });
  await assert.rejects(changeEmail(ctx, { sub: SUB, email: "x@example.invalid", signIn: { auth: "off" } }),
    (e) => !(e instanceof SignInAgain), "refused for the instance's own reason, never for freshness");
});

test("THE FIVE ARE DECLARED sessionOnly, SO THE PARITY GUARD AND THE WRAPPER AGREE", () => {
  for (const op of [accountOverview, changeName, changeEmail, requestPasswordReset, startTwoFactorEnrolment, removeTwoFactor, recordAccountChange]) {
    assert.equal(op.sessionOnly, true, op.operationName);
  }
});

test("CHANGING THE NAME GOES TO AUTH0 FIRST, THEN IS MIRRORED, AND THE AUDIT ROW NAMES THE KIND NOT THE VALUE", async () => {
  stub();
  const scope = await user();
  const r = await changeName(sessionContext(scope), { sub: SUB, name: "  After  " });
  assert.equal(r.message, "Name updated.");
  assert.deepEqual(calls, [`updateName:${SUB}:After`]);
  assert.equal((await scope.store.users.current())?.name, "After");
  const row = (await scope.store.audit.list(10)).find((x) => x.operation === "recordAccountChange");
  assert.deepEqual([row?.actor, row?.target], ["SESSION", "account:name"]);
  assert.ok(!JSON.stringify(row).includes("After"), "the new value is not in the log");
});

test("AUTH0 REFUSING LEAVES THE LOCAL RECORD AND THE LOG UNTOUCHED", async () => {
  stub({ updateName: async () => { throw new ManagementError("Auth0 says no", 403); } });
  const scope = await user();
  await assert.rejects(changeName(sessionContext(scope), { sub: SUB, name: "After" }), /Auth0 says no/);
  assert.equal((await scope.store.users.current())?.name, "Before");
  assert.deepEqual((await scope.store.audit.list(10)).filter((x) => x.operation === "recordAccountChange"), []);
});

test("A NAME AND AN EMAIL ARE CHECKED BEFORE AUTH0 IS ASKED; AN EMAIL NEEDS AUTH0 AT ALL", async () => {
  stub();
  const scope = await user();
  const ctx = sessionContext(scope);
  await assert.rejects(changeName(ctx, { sub: SUB, name: "   " }), /cannot be empty/);
  await assert.rejects(changeName(ctx, { sub: SUB, name: "x".repeat(101) }), /too long/);
  await assert.rejects(changeEmail(ctx, { signIn: RECENT, sub: SUB, email: "not-an-address" }), /does not look like/);
  assert.deepEqual(calls, []);

  stub({ enabled: () => false });
  await assert.rejects(changeEmail(ctx, { signIn: RECENT, sub: SUB, email: "a@example.invalid" }), plainly(/Changing your email is not available/));
  assert.deepEqual(calls, []);

  stub();
  const done = await changeEmail(ctx, { signIn: RECENT, sub: SUB, email: " New@Example.invalid " });
  assert.match(done.message, /new@example\.invalid/);
  assert.equal((await scope.store.users.current())?.email, "new@example.invalid");
  assert.deepEqual(calls, [`updateEmail:${SUB}:new@example.invalid`]);
});

test("NO PASSWORD RESET FOR A KHIPU WITH NO PASSWORD DATABASE SIGN-IN: the email would do nothing, so none is sent", async () => {
  stub();
  const scope = await user();
  await scope.shared.identities.attach(scope.userId, { sub: "email|only-codes", email: "owner@example.invalid", emailVerified: true });
  await assert.rejects(requestPasswordReset(sessionContext(scope), { sub: "email|only-codes" }), /emailed codes or Google/);
  assert.deepEqual(calls, [], "Auth0 was never asked");
  assert.equal((await accountOverview(sessionContext(scope), { sub: "email|only-codes" })).canSetPassword, false);
});

test("A PASSWORD RESET GOES TO THE ADDRESS AUTH0 HOLDS, AND IS LOGGED AS A KIND", async () => {
  stub();
  const scope = await user();
  await scope.shared.identities.attach(scope.userId, { sub: SUB, email: "owner@example.invalid", emailVerified: true });
  assert.equal((await accountOverview(sessionContext(scope), { sub: SUB })).canSetPassword, true);
  calls.length = 0;
  const r = await requestPasswordReset(sessionContext(scope), { sub: SUB });
  assert.match(r.message, /owner@example\.invalid/);
  assert.deepEqual(calls, [`getUser:${SUB}`, "reset:owner@example.invalid"]);
  assert.ok((await scope.store.audit.list(10)).some((x) => x.target === "account:password-reset"));

  stub({ authEnabled: () => false });
  await assert.rejects(requestPasswordReset(sessionContext(scope), { sub: null }), plainly(/Resetting a password is not available/));
});

test("ENROLMENT RETURNS THE ONE-TIME URL; WITHOUT AUTH0 IT REFUSES", async () => {
  stub();
  const scope = await user();
  assert.deepEqual(await startTwoFactorEnrolment(sessionContext(scope), { signIn: RECENT, sub: SUB }), { url: "https://auth.example.invalid/enrol" });
  stub({ enabled: () => false });
  await assert.rejects(startTwoFactorEnrolment(sessionContext(scope), { signIn: RECENT, sub: SUB }), plainly(/Setting up a second step is not available/));
});

test("THE LAST REAL SECOND FACTOR CANNOT BE REMOVED, AND AUTH0 IS NEVER ASKED TO DELETE IT", async () => {
  stub();
  const scope = await user();
  const ctx = sessionContext(scope);
  methods = [{ id: "totp1", type: "totp" }, { id: "rc", type: "recovery-code" }];
  await assert.rejects(removeTwoFactor(ctx, { signIn: RECENT, sub: SUB, methodId: "totp1" }), plainly(/only second step/));
  assert.ok(!calls.some((c) => c.startsWith("delete:")), "nothing was deleted");

  await assert.rejects(removeTwoFactor(ctx, { signIn: RECENT, sub: SUB, methodId: "nope" }), plainly(/not on your Khipu/));

  methods = [{ id: "totp1", type: "totp" }, { id: "key1", type: "webauthn-roaming" }, { id: "rc", type: "recovery-code" }];
  assert.deepEqual(await removeTwoFactor(ctx, { signIn: RECENT, sub: SUB, methodId: "key1" }), { message: "Second step removed." });
  assert.ok(calls.includes("delete:key1"));
  assert.ok((await scope.store.audit.list(10)).some((x) => x.target === "account:two-factor-removal"));
});

/* F-0b956b3f3e. `removeTwoFactor` took any method id Auth0 listed and counted every non-recovery
   method as a "real" second step, so a session could delete the password or a passkey here,
   past the guards `removeSignInMethod` holds for them, and a password made the only second step
   look like one of two. And the list, check and delete were not serialised. */
test("REMOVING A SECOND STEP CANNOT REMOVE A PASSKEY OR THE PASSWORD, AND AUTH0 IS NEVER ASKED TO", async () => {
  stub();
  const scope = await user();
  methods = [{ id: "pw", type: "password" }, { id: "pk", type: "passkey" }, { id: "totp1", type: "totp" }, { id: "totp2", type: "totp" }];
  for (const methodId of ["pw", "pk"]) {
    await assert.rejects(removeTwoFactor(sessionContext(scope), { signIn: RECENT, sub: SUB, methodId }), plainly(/not on your Khipu/));
  }
  assert.ok(!calls.some((c) => c.startsWith("delete:")), "nothing was deleted");
});

test("A PASSWORD AND A PASSKEY DO NOT COUNT AS SECOND STEPS: the only real one is still refused", async () => {
  stub();
  const scope = await user();
  methods = [{ id: "pw", type: "password" }, { id: "pk", type: "passkey" }, { id: "totp1", type: "totp" }, { id: "rc", type: "recovery-code" }];
  await assert.rejects(removeTwoFactor(sessionContext(scope), { signIn: RECENT, sub: SUB, methodId: "totp1" }), plainly(/only second step/));
  assert.ok(!calls.some((c) => c.startsWith("delete:")));
});

test("TWO REMOVALS AT ONCE OF THE LAST TWO SECOND STEPS: one wins, the other is refused", async () => {
  /* Auth0's list is what a removal leaves: each delete takes the method off it. */
  methods = [{ id: "totp1", type: "totp" }, { id: "key1", type: "webauthn-roaming" }];
  stub({
    listAuthMethods: async () => { await new Promise((r) => setTimeout(r, 5)); return [...methods]; },
    deleteAuthMethod: async (_s: string, id: string) => {
      await new Promise((r) => setTimeout(r, 5));
      calls.push(`delete:${id}`);
      methods = methods.filter((m) => m.id !== id);
    },
  });
  const scope = await user();
  const results = await Promise.allSettled([
    removeTwoFactor(sessionContext(scope), { signIn: RECENT, sub: SUB, methodId: "totp1" }),
    removeTwoFactor(sessionContext(scope), { signIn: RECENT, sub: SUB, methodId: "key1" }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(calls.filter((c) => c.startsWith("delete:")).length, 1, "one second step is left");
});

test("THE OVERVIEW SHOWS WHAT AUTH0 SAYS, AND DEGRADES TO THE LOCAL ROW WHEN AUTH0 CANNOT BE READ", async () => {
  methods = [{ id: "totp1", type: "totp" }];
  stub();
  const scope = await user();
  const full = await accountOverview(sessionContext(scope), { sub: SUB });
  assert.equal(full.canEdit, true);
  assert.equal(full.email, "owner@example.invalid");
  assert.deepEqual(full.factors.map((f) => f.id), ["totp1"]);
  /* The provider's connection names stay on the server: the screen stopped printing
     them, and a field nobody renders still travels to the browser in the payload. */
  assert.equal("identities" in full, false);

  stub({
    getUser: async () => { throw new ManagementError("grant expired", 401); },
    listAuthMethods: async () => { throw new Error("forbidden"); },
  });
  const degraded = await accountOverview(systemContext(scope), { sub: SUB });
  assert.equal(degraded.problem, "grant expired");
  assert.equal(degraded.factorsReadable, false);
  assert.equal(degraded.name, "Before", "the local row still renders the screen");
});
