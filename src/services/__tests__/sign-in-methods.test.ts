import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { globalScope, scopeFor } from "@/lib/scope";
import { management } from "@/services/account";
import {
  completeGoogleLink, LINK_INTENT_SECONDS, recordPasskeyAdded, removeSignInMethod, signInMethods,
  startGoogleLink,
} from "@/services/sign-in-methods";
import {
  OperationRefused, PermissionDenied, sessionContext, type Ctx, type Permission,
} from "@/services/operation";
import type { SignInProof } from "@/lib/auth/recent-sign-in";
import { SignInAgain } from "@/services/recent-sign-in";

/** A session that signed in a moment ago (khipu-private#327); the stale cases are their own tests. */
const RECENT: SignInProof = { auth: "on", signedInAt: Math.floor(Date.now() / 1000) };

/* ---------------------------------------------------------------------------
   SIGN-IN METHODS (khipu-private#310), TESTING SEAM 1 OF khipu-private#303: the Operations against a real
   store, with the Management API replaced and NOTHING reaching Auth0. `calls` is
   what Auth0 would have been asked, so a refusal is asserted as "and Auth0 heard
   nothing", and a removal as "and Auth0 was asked for exactly this one".

   THE LINK'S SAFETY IS THE POINT OF THE LAST HALF: a forged, expired, replayed or
   wrong-provider intent must attach nothing, and a spent intent must stay spent.
--------------------------------------------------------------------------- */

const { shared } = globalScope();
const real = { ...management };
const calls: string[] = [];
const made: string[] = [];
type Listed = {
  id: string; type: string; name?: string; created_at?: string; last_auth_at?: string;
  credential_backed_up?: boolean; credential_device_type?: string; aaguid?: string;
};
let listed: Record<string, Listed[] | Error> = {};

function stub(): void {
  Object.assign(management, {
    authEnabled: () => true,
    enabled: () => true,
    listAuthMethods: async (sub: string) => {
      calls.push(`list:${sub}`);
      const r = listed[sub] ?? [];
      if (r instanceof Error) throw r;
      return r;
    },
    deleteAuthMethod: async (sub: string, id: string) => { calls.push(`delete:${sub}:${id}`); },
  });
}

afterEach(() => { Object.assign(management, real); calls.length = 0; listed = {}; });
after(async () => { for (const id of made) await shared.identities.remove(id); });

const sub = (provider: string) => `${provider}|${randomUUID()}`;

/** A user with the given sign-ins already attached. */
async function userWith(...subs: [string, string?][]) {
  const created = await shared.identities.create({ email: `${randomUUID()}@example.invalid` });
  made.push(created.id);
  for (const [s, email] of subs) {
    await shared.identities.attach(created.id, { sub: s, email: email ?? null, emailVerified: true });
  }
  return { id: created.id, scope: scopeFor(created.id) };
}

const tokens = (scope: ReturnType<typeof scopeFor>): Ctx[] => {
  const all: Permission[] = ["khipu.read", "khipu.profile.read", "khipu.profile.write", "khipu.ai.write", "khipu.jobs.read"];
  return [
    { scope, actor: { kind: "PAT", id: "p1", permissions: all } },
    { scope, actor: { kind: "AUTH0_TOKEN", clientId: "app", permissions: all } },
  ];
};

const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");
const audited = async (scope: ReturnType<typeof scopeFor>, target: string) =>
  (await scope.store.audit.list(20)).filter((r) => r.target === target);

/* --------------------------------- the list -------------------------------- */

test("the list joins Khipu's sign-ins with what Auth0 knows: passkeys by device and date, Google, a password, email codes", async () => {
  stub();
  const db = sub("auth0"), google = sub("google-oauth2"), code = sub("email");
  const { scope } = await userWith([db, "ana@example.invalid"], [google, "ana@gmail.example"], [code, "ana@example.invalid"]);
  listed[db] = [
    { id: "pk1", type: "passkey", name: "Ana's MacBook", created_at: "2026-03-04T10:00:00.000Z" },
    { id: "pw", type: "password", created_at: "2026-01-02T10:00:00.000Z" },
    { id: "rc", type: "recovery-code" },
  ];

  const r = await signInMethods(sessionContext(scope), { sub: google });
  assert.equal(r.readable, true);
  assert.equal(r.canEdit, true);
  const byKind = Object.fromEntries(r.methods.map((m) => [m.kind, m]));
  assert.deepEqual(r.methods.map((m) => m.kind).sort(), ["email-code", "google", "passkey", "password"]);
  assert.equal(byKind.passkey!.detail, "Ana's MacBook");
  assert.equal(byKind.passkey!.addedAt, "2026-03-04T10:00:00.000Z");
  assert.equal(byKind.google!.detail, "ana@gmail.example");
  assert.equal(byKind.google!.current, true, "the Google sign-in is the one in use");
  assert.equal(byKind.password!.removable, false);
  assert.equal(r.hasPassword, true);
  assert.match(byKind.password!.whyNot ?? "", /cannot be removed here/);
});

test("a passkey says when it was last used and whether it syncs; a method that cannot say, says nothing", async () => {
  stub();
  const db = sub("auth0"), code = sub("email");
  const { scope } = await userWith([db, "ana@example.invalid"], [code, "ana@example.invalid"]);
  listed[db] = [
    { id: "a", type: "passkey", name: "Phone", last_auth_at: "2026-10-10T08:00:00.000Z", credential_backed_up: true },
    { id: "b", type: "passkey", name: "Key", credential_backed_up: false },
    /* No backup flag, but the provider says it is a single-device credential. */
    { id: "c", type: "passkey", name: "Laptop", credential_device_type: "single_device" },
    { id: "d", type: "passkey", name: "Old" },
    { id: "pw", type: "password", last_auth_at: "2026-10-01T00:00:00.000Z" },
  ];

  const r = await signInMethods(sessionContext(scope), { sub: code });
  const at = (key: string) => r.methods.find((m) => m.key === key)!;
  assert.equal(at(`passkey:${db}:a`).lastUsedAt, "2026-10-10T08:00:00.000Z");
  assert.equal(at(`passkey:${db}:a`).syncs, true);
  assert.equal(at(`passkey:${db}:b`).syncs, false);
  assert.equal(at(`passkey:${db}:c`).syncs, false);
  assert.equal(at(`passkey:${db}:d`).syncs, null, "nothing said is not 'this device only'");
  assert.equal(at(`passkey:${db}:d`).lastUsedAt, null);
  assert.equal(at(`password:${db}`).lastUsedAt, "2026-10-01T00:00:00.000Z");
  assert.equal(at(`password:${db}`).syncs, null, "syncing is a passkey's property");
  assert.equal(at(`identity:${code}`).lastUsedAt, null);
});

test("a passkey is named by the app that holds it, and the id it was named from never leaves the server (khipu-private#328)", async () => {
  stub();
  const db = sub("auth0"), code = sub("email");
  const { scope } = await userWith([db, "ana@example.invalid"], [code, "ana@example.invalid"]);
  const GOOGLE = "ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4";
  listed[db] = [
    { id: "a", type: "passkey", name: "Pixel", aaguid: GOOGLE },
    { id: "b", type: "passkey", name: "Old laptop", aaguid: "00000000-0000-0000-0000-000000000000" },
    { id: "c", type: "passkey", name: "Key" },
  ];

  const r = await signInMethods(sessionContext(scope), { sub: code });
  const at = (key: string) => r.methods.find((m) => m.key === key)!;
  assert.equal(at(`passkey:${db}:a`).provider?.name, "Google Password Manager");
  assert.match(at(`passkey:${db}:a`).provider?.icon?.light ?? "", /^data:image\/svg\+xml;base64,/);
  assert.equal(at(`passkey:${db}:a`).detail, "Pixel", "the device name stays beside the app's");
  assert.equal(at(`passkey:${db}:b`).provider, null, "the all-zeros id names nothing");
  assert.equal(at(`passkey:${db}:c`).provider, null);
  assert.equal(at(`identity:${code}`).provider, null);
  assert.ok(!JSON.stringify(r).includes(GOOGLE), "the raw id is not in what the page receives");
});

test("ADDING GOOGLE OR REMOVING A WAY IN ASKS FOR A RECENT SIGN-IN FIRST: nothing is detached, deleted or started (khipu-private#327)", async () => {
  stub();
  const db = sub("auth0"), google = sub("google-oauth2"), code = sub("email");
  const { scope } = await userWith([db, "a@example.invalid"], [google, "a@gmail.example"], [code, "a@example.invalid"]);
  listed[db] = [{ id: "pk1", type: "passkey", name: "Phone" }, { id: "pk2", type: "passkey", name: "Key" }];
  const stale: SignInProof = { auth: "on", signedInAt: Math.floor(Date.now() / 1000) - 3600 };

  await assert.rejects(removeSignInMethod(sessionContext(scope), { sub: code, key: `identity:${google}`, signIn: stale }), SignInAgain);
  await assert.rejects(removeSignInMethod(sessionContext(scope), { sub: code, key: `passkey:${db}:pk1`, signIn: stale }), SignInAgain);
  await assert.rejects(startGoogleLink(sessionContext(scope), { signIn: { auth: "on", signedInAt: null } }), SignInAgain);

  assert.equal((await shared.identities.signInsOf(scope.userId)).length, 3, "nothing was detached");
  assert.ok(!calls.some((c) => c.startsWith("delete:")), "Auth0 was asked to delete nothing");
  assert.deepEqual((await scope.store.audit.list(10)).filter((r) => r.target?.startsWith("account:")), [],
    "no link was started and nothing was recorded");
});

test("when Auth0 cannot be read the list says so and nothing can be removed", async () => {
  stub();
  const db = sub("auth0"), google = sub("google-oauth2");
  const { scope } = await userWith([db, "a@example.invalid"], [google, "a@gmail.example"]);
  listed[db] = new Error("unreachable");

  const r = await signInMethods(sessionContext(scope), { sub: null });
  assert.equal(r.readable, false);
  assert.equal(r.canEdit, false);
  assert.equal(r.hasPassword, false, "the placeholder a failed read leaves is not a password");
  assert.ok(r.methods.every((m) => m.kind !== "passkey"));

  const google_ = r.methods.find((m) => m.kind === "google")!;
  await assert.rejects(removeSignInMethod(sessionContext(scope), { signIn: RECENT, sub: null, key: google_.key }),
    (e) => e instanceof OperationRefused && /could not read/.test(e.message));
  assert.equal((await shared.identities.signInsOf(scope.userId)).length, 2, "nothing was detached");
});

/* ------------------------------ session only ------------------------------- */

test("EVERY OPERATION REFUSES EVERY TOKEN, BEFORE AUTH0 IS CONTACTED AND BEFORE ANY INTENT IS SPENT", async () => {
  stub();
  const { scope } = await userWith([sub("auth0")]);
  const intent = await startGoogleLink(sessionContext(scope), { signIn: RECENT });
  for (const ctx of tokens(scope)) {
    const attempts: [string, () => Promise<unknown>][] = [
      ["signInMethods", () => signInMethods(ctx, { sub: "auth0|x" })],
      ["removeSignInMethod", () => removeSignInMethod(ctx, { signIn: RECENT, sub: "auth0|x", key: "identity:x" })],
      ["recordPasskeyAdded", () => recordPasskeyAdded(ctx)],
      ["startGoogleLink", () => startGoogleLink(ctx, { signIn: RECENT })],
      ["completeGoogleLink", () => completeGoogleLink(ctx.actor, { secret: intent.secret, sub: sub("google-oauth2") })],
    ];
    for (const [name, attempt] of attempts) {
      await assert.rejects(attempt, (e) => e instanceof PermissionDenied && /signed-in session/.test(e.message), `${ctx.actor.kind} ${name}`);
    }
  }
  assert.deepEqual(calls, [], "Auth0 was never asked");
  /* The intent survived the token's attempts: the legitimate callback still works. */
  const google = sub("google-oauth2");
  assert.deepEqual(await completeGoogleLink({ kind: "SESSION" }, { secret: intent.secret, sub: google }), { linked: true });
});

/* ---------------------------- removing a method ---------------------------- */

test("THE LAST METHOD CANNOT BE REMOVED: refused in the Operation, and Auth0 hears nothing of a delete", async () => {
  stub();
  const db = sub("auth0");
  const { scope } = await userWith([db, "a@example.invalid"]);
  listed[db] = [{ id: "pk1", type: "passkey", name: "Only phone", created_at: "2026-02-01T00:00:00.000Z" }];
  const [only] = (await signInMethods(sessionContext(scope), { sub: null })).methods;
  assert.equal(only!.kind, "passkey");

  await assert.rejects(removeSignInMethod(sessionContext(scope), { signIn: RECENT, sub: null, key: only!.key }),
    (e) => e instanceof OperationRefused && /only way you can sign in/.test(e.message));
  assert.ok(!calls.some((c) => c.startsWith("delete")), "no authenticator was deleted");
  assert.deepEqual(await audited(scope, "account:sign-in-method-removed"), []);
});

test("TWO REMOVALS AT ONCE cannot strip every method: one wins, the other is refused", async () => {
  stub();
  const google = sub("google-oauth2"), code = sub("email");
  const { scope } = await userWith([google, "a@gmail.example"], [code, "a@example.invalid"]);
  const keys = (await signInMethods(sessionContext(scope), { sub: null })).methods.map((m) => m.key);

  const settled = await Promise.allSettled(keys.map((key) =>
    removeSignInMethod(sessionContext(scope), { signIn: RECENT, sub: null, key })));

  assert.equal(settled.filter((r) => r.status === "fulfilled").length, 1, JSON.stringify(settled));
  assert.equal((await shared.identities.signInsOf(scope.userId)).length, 1, "the user was locked out");
});

test("TWO PASSKEY REMOVALS AT ONCE: Auth0 is asked for one delete, because the second reads the list the first left", async () => {
  stub();
  const db = sub("auth0");
  const { scope } = await userWith([db, "a@example.invalid"]);
  listed[db] = [{ id: "pk1", type: "passkey", name: "one" }, { id: "pk2", type: "passkey", name: "two" }];
  Object.assign(management, {
    deleteAuthMethod: async (owner: string, id: string) => {
      await new Promise((r) => setTimeout(r, 20)); // long enough for a second request to interleave
      calls.push(`delete:${owner}:${id}`);
      listed[owner] = (listed[owner] as { id: string }[]).filter((m) => m.id !== id) as never;
    },
  });

  const settled = await Promise.allSettled(["pk1", "pk2"].map((id) =>
    removeSignInMethod(sessionContext(scope), { signIn: RECENT, sub: null, key: `passkey:${db}:${id}` })));

  assert.equal(settled.filter((r) => r.status === "fulfilled").length, 1, JSON.stringify(settled));
  assert.equal(calls.filter((c) => c.startsWith("delete:")).length, 1);
});

test("removing a passkey deletes it at Auth0 for the subject that owns it, and writes an audit row", async () => {
  stub();
  const db = sub("auth0"), google = sub("google-oauth2");
  const { scope } = await userWith([db, "a@example.invalid"], [google, "a@gmail.example"]);
  listed[db] = [{ id: "pk1", type: "passkey", name: "Phone" }, { id: "pk2", type: "passkey", name: "Laptop" }];
  const methods = (await signInMethods(sessionContext(scope), { sub: google })).methods;
  const phone = methods.find((m) => m.detail === "Phone")!;

  const done = await removeSignInMethod(sessionContext(scope), { signIn: RECENT, sub: google, key: phone.key });
  assert.equal(done.message, "Passkey removed.");
  assert.ok(calls.includes(`delete:${db}:pk1`));
  assert.equal(calls.filter((c) => c.startsWith("delete")).length, 1);
  assert.equal((await audited(scope, "account:sign-in-method-removed")).length, 1);
  assert.equal((await shared.identities.signInsOf(scope.userId)).length, 2, "the Khipu sign-ins are untouched");
});

test("removing Google detaches it from Khipu, and a sign-in is the only thing that ever changes", async () => {
  stub();
  const db = sub("auth0"), google = sub("google-oauth2");
  const { scope } = await userWith([db, "a@example.invalid"], [google, "a@gmail.example"]);
  listed[db] = [{ id: "pw", type: "password" }];
  const g = (await signInMethods(sessionContext(scope), { sub: db })).methods.find((m) => m.kind === "google")!;

  await removeSignInMethod(sessionContext(scope), { signIn: RECENT, sub: db, key: g.key });
  assert.deepEqual((await shared.identities.signInsOf(scope.userId)).map((i) => i.sub), [db]);
  assert.equal(await shared.identities.bySub(google), undefined);
  assert.equal((await audited(scope, "account:sign-in-method-removed")).length, 1);
  assert.ok(!calls.some((c) => c.startsWith("delete")), "no Auth0 delete for a Khipu-side detach");
});

test("the method in use right now cannot be removed, which would sign the reader out into an empty Khipu", async () => {
  stub();
  const db = sub("auth0"), google = sub("google-oauth2");
  const { scope } = await userWith([db, "a@example.invalid"], [google, "a@gmail.example"]);
  listed[db] = [{ id: "pw", type: "password" }];
  const g = (await signInMethods(sessionContext(scope), { sub: google })).methods.find((m) => m.kind === "google")!;

  await assert.rejects(removeSignInMethod(sessionContext(scope), { signIn: RECENT, sub: google, key: g.key }),
    (e) => e instanceof OperationRefused && /signed in with this right now/.test(e.message));
  assert.equal((await shared.identities.signInsOf(scope.userId)).length, 2);
});

test("a password cannot be removed, and a key the list never made matches nothing", async () => {
  stub();
  const db = sub("auth0"), google = sub("google-oauth2");
  const other = await userWith([sub("google-oauth2"), "x@example.invalid"]);
  const { scope } = await userWith([db, "a@example.invalid"], [google, "a@gmail.example"]);
  listed[db] = [{ id: "pw", type: "password" }];
  const pw = (await signInMethods(sessionContext(scope), { sub: google })).methods.find((m) => m.kind === "password")!;

  await assert.rejects(removeSignInMethod(sessionContext(scope), { signIn: RECENT, sub: google, key: pw.key }),
    (e) => e instanceof OperationRefused && /cannot be removed here/.test(e.message));

  /* Another user's sign-in, named by a client that invented the key. */
  const theirs = (await shared.identities.signInsOf(other.id))[0]!.sub;
  for (const key of [`identity:${theirs}`, `passkey:${db}:nope`, "identity:", "../x"]) {
    await assert.rejects(removeSignInMethod(sessionContext(scope), { signIn: RECENT, sub: google, key }),
      (e) => e instanceof OperationRefused && /not on your Khipu/.test(e.message), key);
  }
  assert.equal((await shared.identities.signInsOf(other.id)).length, 1, "the other user's sign-in is untouched");
});

test("recording a passkey leaves an audit row", async () => {
  const { scope } = await userWith([sub("auth0")]);
  await recordPasskeyAdded(sessionContext(scope));
  assert.equal((await audited(scope, "account:sign-in-method-added")).length, 1);
});

/* --------------------------------- linking --------------------------------- */

test("linking Google attaches it to the user who started, EVEN WITH A DIFFERENT EMAIL, and audits it", async () => {
  const { scope, id } = await userWith([sub("auth0"), "ana@example.invalid"]);
  const { secret } = await startGoogleLink(sessionContext(scope), { signIn: RECENT });
  const google = sub("google-oauth2");

  const r = await completeGoogleLink({ kind: "SESSION" }, {
    secret, sub: google, email: "someone.else@gmail.example", emailVerified: true,
  });
  assert.deepEqual(r, { linked: true });
  assert.equal((await shared.identities.bySub(google))?.id, id);
  assert.equal((await shared.identities.signInsOf(id)).find((i) => i.sub === google)?.email, "someone.else@gmail.example");
  assert.equal((await audited(scope, "account:google-link-started")).length, 1);
  assert.equal((await audited(scope, "account:sign-in-method-added")).length, 1);
});

test("only the hash of the secret is held, and the intent expires", async () => {
  const { scope } = await userWith([sub("auth0")]);
  const now = 1_000_000;
  const { secret } = await startGoogleLink(sessionContext(scope), { signIn: RECENT, now });
  assert.equal(await shared.identities.redeemLink(secret, now), undefined, "the raw secret is not the key");
  /* At the expiry it finds nothing; before it, the intent is still good. */
  assert.equal(await shared.identities.redeemLink(hash(secret), now + LINK_INTENT_SECONDS), undefined);
  assert.equal(await shared.identities.redeemLink(hash(secret), now + LINK_INTENT_SECONDS - 1), scope.userId);
});

test("A REPLAYED INTENT ATTACHES NOTHING: the second use finds the intent spent", async () => {
  const { scope, id } = await userWith([sub("auth0")]);
  const { secret } = await startGoogleLink(sessionContext(scope), { signIn: RECENT });
  const first = sub("google-oauth2"), second = sub("google-oauth2");

  assert.deepEqual(await completeGoogleLink({ kind: "SESSION" }, { secret, sub: first }), { linked: true });
  assert.deepEqual(await completeGoogleLink({ kind: "SESSION" }, { secret, sub: second }), { linked: false, why: "no-intent" });
  assert.equal(await shared.identities.bySub(second), undefined);
  assert.deepEqual((await shared.identities.signInsOf(id)).map((i) => i.sub).filter((s) => s === second), []);
});

test("A FORGED OR MISSING INTENT ATTACHES NOTHING, and spends nobody's real one", async () => {
  const { scope } = await userWith([sub("auth0")]);
  const real = await startGoogleLink(sessionContext(scope), { signIn: RECENT });
  const attacker = sub("google-oauth2");

  for (const secret of [null, "", "guess", real.secret.slice(0, -1) + "x", hash(real.secret)]) {
    assert.deepEqual(await completeGoogleLink({ kind: "SESSION" }, { secret, sub: attacker }), { linked: false, why: "no-intent" }, String(secret));
  }
  assert.equal(await shared.identities.bySub(attacker), undefined);
  /* The real intent is still good. */
  assert.deepEqual(await completeGoogleLink({ kind: "SESSION" }, { secret: real.secret, sub: sub("google-oauth2") }), { linked: true });
});

test("an intent binds to the user who started it: a second user's intent cannot reach the first", async () => {
  const a = await userWith([sub("auth0")]);
  const b = await userWith([sub("auth0")]);
  await startGoogleLink(sessionContext(a.scope), { signIn: RECENT });
  const bs = await startGoogleLink(sessionContext(b.scope), { signIn: RECENT });
  const google = sub("google-oauth2");

  await completeGoogleLink({ kind: "SESSION" }, { secret: bs.secret, sub: google });
  assert.equal((await shared.identities.bySub(google))?.id, b.id);
  assert.equal((await shared.identities.signInsOf(a.id)).some((i) => i.sub === google), false);
});

test("a login another user already holds is refused and the intent is spent; one that is not Google is refused too", async () => {
  const owner = await userWith([sub("google-oauth2"), "o@example.invalid"]);
  const heldSub = (await shared.identities.signInsOf(owner.id))[0]!.sub;
  const me = await userWith([sub("auth0")]);

  const one = await startGoogleLink(sessionContext(me.scope), { signIn: RECENT });
  assert.deepEqual(await completeGoogleLink({ kind: "SESSION" }, { secret: one.secret, sub: heldSub }), { linked: false, why: "held-by-another" });
  assert.equal((await shared.identities.bySub(heldSub))?.id, owner.id, "it did not move");
  assert.deepEqual(await completeGoogleLink({ kind: "SESSION" }, { secret: one.secret, sub: sub("google-oauth2") }), { linked: false, why: "no-intent" });

  const two = await startGoogleLink(sessionContext(me.scope), { signIn: RECENT });
  const notGoogle = sub("auth0");
  assert.deepEqual(await completeGoogleLink({ kind: "SESSION" }, { secret: two.secret, sub: notGoogle }), { linked: false, why: "not-google" });
  assert.equal(await shared.identities.bySub(notGoogle), undefined);
});

/* X-edc7a27576: THE RETURN ROUTE IS A GET, so another site can send the victim's browser to it, with
   their cookies, while they are mid-link. A session that is not Google's is not Auth0's answer, so it
   must neither spend the pending intent nor end the session: the real return, a moment later, finishes. */
test("a cross-site GET that carries a non-Google session spends nothing, and the real return still links", async () => {
  const me = await userWith([sub("auth0")]);
  const pending = await startGoogleLink(sessionContext(me.scope), { signIn: RECENT });

  const own = (await shared.identities.signInsOf(me.id))[0]!.sub;
  assert.deepEqual(await completeGoogleLink({ kind: "SESSION" }, { secret: pending.secret, sub: own }), { linked: false, why: "not-google" });

  const google = sub("google-oauth2");
  assert.deepEqual(await completeGoogleLink({ kind: "SESSION" }, { secret: pending.secret, sub: google }), { linked: true });
  assert.equal((await shared.identities.bySub(google))?.id, me.id);
});

/* ADR-0040: A REMOVED GOOGLE LOGIN DOES NOT COME BACK BY ITSELF, AND THE LINK STILL BRINGS IT
   BACK ON PURPOSE. Before, removal deleted one row and the same login's next sign-in matched
   the owner's password Identity by email and re-attached itself, under "Google removed". */
test("A REMOVED GOOGLE LOGIN SIGNING IN AGAIN IS REFUSED; LINKING IT AGAIN ON PURPOSE WORKS", async () => {
  stub();
  const email = `${randomUUID()}@example.invalid`;
  const password = sub("auth0"), google = sub("google-oauth2");
  const { scope, id } = await userWith([password, email], [google, email]);
  listed = { [password]: [{ id: "pw", type: "password" }] };
  const { resolveSignIn } = await import("@/lib/auth/sign-in");

  await removeSignInMethod(sessionContext(scope), { signIn: RECENT, sub: password, key: `identity:${google}` });
  assert.deepEqual(await resolveSignIn(google, { email, emailVerified: true }), { status: "removed" });
  assert.equal(await shared.identities.bySub(google), undefined);

  const { secret } = await startGoogleLink(sessionContext(scope), { signIn: { auth: "on", signedInAt: Math.floor(Date.now() / 1000) } });
  assert.deepEqual(await completeGoogleLink({ kind: "SESSION" }, { secret, sub: google, email, emailVerified: true }), { linked: true });
  assert.deepEqual(await resolveSignIn(google, { email, emailVerified: true }), { status: "signed-in", userId: id });
});
