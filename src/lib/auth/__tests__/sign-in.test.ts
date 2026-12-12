import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import type { Identities, Identity } from "@/domain/identity";
import { globalScope } from "@/lib/scope";
import { resolveSignIn } from "@/lib/auth/sign-in";

/* ---------------------------------------------------------------------------
   The sign-in policy against a real store (khipu-private#304): the pure decision is pinned in
   `identity-decision.test.ts`; this proves the store half — that a second
   Identity really lands on the same user, and that a refused one leaves no trace.
   The self-hosted adoption branch is not driven here because it fires only when
   one user exists, and this store is shared by every test file.
--------------------------------------------------------------------------- */

const { shared } = globalScope();
const made: string[] = [];
const sub = (provider: string) => `${provider}|${randomUUID()}`;
const address = () => `${randomUUID()}@example.test`;

async function signedIn(s: string, profile: Parameters<typeof resolveSignIn>[1]): Promise<string> {
  const r = await resolveSignIn(s, profile);
  assert.equal(r.status, "signed-in", `expected signed-in, got ${JSON.stringify(r)}`);
  if (r.status !== "signed-in") throw new Error("unreachable");
  made.push(r.userId);
  return r.userId;
}

after(async () => {
  for (const id of new Set(made)) await shared.identities.remove(id);
});

test("a second verified Identity with the same email joins the same user", async () => {
  const email = address();
  const first = sub("auth0"), second = sub("google-oauth2");
  const user = await signedIn(first, { email, emailVerified: true });
  const joined = await signedIn(second, { email: ` ${email.toUpperCase()} `, emailVerified: true });

  assert.equal(joined, user);
  assert.equal((await shared.identities.bySub(first))?.id, user);
  assert.equal((await shared.identities.bySub(second))?.id, user);
  assert.deepEqual((await shared.identities.signInsOf(user)).map((i) => i.sub).sort(),
    [first, second].sort());

  /* And a third, and a repeat of the second: neither mints a user. */
  assert.equal(await signedIn(sub("github"), { email, emailVerified: true }), user);
  assert.equal(await signedIn(second, { email, emailVerified: true }), user);
});

test("THE TAKEOVER: an unverified Identity with a known email waits and creates nothing", async () => {
  const email = address();
  const owner = await signedIn(sub("auth0"), { email, emailVerified: true });
  const before = (await shared.identities.all()).length;

  const attacker = sub("auth0");
  const result = await resolveSignIn(attacker, { email, emailVerified: false });

  assert.deepEqual(result, { status: "waiting", email });
  assert.equal(await shared.identities.bySub(attacker), undefined, "an Identity was stored");
  assert.equal((await shared.identities.all()).length, before, "a user was created");
  assert.deepEqual((await shared.identities.signInsOf(owner)).length, 1,
    "the unconfirmed Identity was attached to the owner");
});

test("an Identity with no email waits, and creates nothing", async () => {
  const before = (await shared.identities.all()).length;
  assert.deepEqual(await resolveSignIn(sub("auth0"), { emailVerified: true }),
    { status: "waiting", email: null });
  assert.equal((await shared.identities.all()).length, before);
});

test("a verified Identity with a different email is a different user", async () => {
  const a = await signedIn(sub("auth0"), { email: address(), emailVerified: true });
  const b = await signedIn(sub("google-oauth2"), { email: address(), emailVerified: true });
  assert.notEqual(a, b);
});

test("an existing Identity that was never verified cannot be joined onto", async () => {
  const email = address();
  const legacy = sub("auth0");
  const user = (await shared.identities.create({ auth0Sub: legacy, email })).id;
  made.push(user);

  const other = await signedIn(sub("google-oauth2"), { email, emailVerified: true });
  assert.notEqual(other, user, "a verified sign-in joined an unverified Identity");
});

test("a known subject is refreshed at sign-in, and only then can it be joined onto", async () => {
  const email = address();
  const legacy = sub("auth0");
  const user = (await shared.identities.create({ auth0Sub: legacy, email })).id;
  made.push(user);

  assert.equal(await signedIn(legacy, { email, emailVerified: true }), user);
  assert.equal(await signedIn(sub("google-oauth2"), { email, emailVerified: true }), user);
});

test("the same subject is signed in as the same user every time", async () => {
  const s = sub("auth0");
  const email = address();
  const user = await signedIn(s, { email, emailVerified: true });
  assert.equal(await signedIn(s, { email, emailVerified: true }), user);
});

/* ---------------------------------------------------------------------------
   THE SELF-HOSTED ADOPTION BRANCH, through `resolveSignIn`, on a store of its own.
   The shared test store holds many users, so the one-row condition can never be met
   there; `resolveSignIn` takes its identities store as a seam for exactly this.
--------------------------------------------------------------------------- */

function fakeStore(rows: Identity[], wins = true) {
  const claimed: Array<{ id: string; sub: string }> = [];
  const createdSubs: string[] = [];
  const store = {
    async bySub() { return undefined; },
    async adoptLegacySub() { return undefined; },
    async usersVerifiedFor() { return []; },
    async signInsOf() { return []; },
    async all() { return rows; },
    async claim(id: string, sub: string) { if (wins) claimed.push({ id, sub }); return wins; },
    async create(p: { auth0Sub?: string | null }) {
      createdSubs.push(p.auth0Sub ?? "");
      return { id: "new-user", auth0Sub: p.auth0Sub ?? null, email: null };
    },
    async touch() {}, async refresh() {}, async attach() {},
  } as unknown as Identities;
  return { store, claimed, createdSubs };
}

const verified = { email: "owner@example.test", emailVerified: true };
/* THE OPERATOR NAMES THE OWNER (F-d3924c79d8): without it no sign-in is ever handed the row. */
const operator = { email: "owner@example.test", sub: null };

test("ADOPTION: the one unclaimed self-hosted row is claimed by the first verified sign-in", async () => {
  const f = fakeStore([{ id: "solo", auth0Sub: null, email: null }]);
  const r = await resolveSignIn("auth0|owner", verified, f.store, undefined, { owner: operator });
  assert.deepEqual(r, { status: "signed-in", userId: "solo" });
  assert.deepEqual(f.claimed, [{ id: "solo", sub: "auth0|owner" }]);
  assert.deepEqual(f.createdSubs, []);
});

test("ADOPTION lost to a concurrent claim: the loser gets a user of their own", async () => {
  const f = fakeStore([{ id: "solo", auth0Sub: null, email: null }], false);
  const r = await resolveSignIn("auth0|second", verified, f.store, undefined, { owner: operator });
  assert.deepEqual(r, { status: "signed-in", userId: "new-user" });
  assert.deepEqual(f.createdSubs, ["auth0|second"]);
});

test("ADOPTION is refused with two users: first to sign in does not win", async () => {
  const f = fakeStore([
    { id: "a", auth0Sub: null, email: null }, { id: "b", auth0Sub: null, email: null },
  ]);
  const r = await resolveSignIn("auth0|stranger", verified, f.store, undefined, { owner: operator });
  assert.deepEqual(r, { status: "signed-in", userId: "new-user" });
  assert.deepEqual(f.claimed, []);
});

test("ADOPTION is refused when the single row is already claimed", async () => {
  const f = fakeStore([{ id: "solo", auth0Sub: "auth0|someone", email: "x@example.test" }]);
  await resolveSignIn("auth0|other", verified, f.store, undefined, { owner: operator });
  assert.deepEqual(f.claimed, []);
  assert.deepEqual(f.createdSubs, ["auth0|other"]);
});

test("ADOPTION waits for a verified email: an unverified sign-in claims nothing", async () => {
  const f = fakeStore([{ id: "solo", auth0Sub: null, email: null }]);
  const r = await resolveSignIn("auth0|squatter", { email: "x@example.test", emailVerified: false }, f.store);
  assert.equal(r.status, "waiting");
  assert.deepEqual(f.claimed, []);
});

/* THE ATTACK: anyone who registers with an address they own, verified, signs in first on an
   instance that still holds the one unclaimed row. Only the operator's named owner is handed it. */
const unclaimed = () => fakeStore([{ id: "solo", auth0Sub: null, email: null }]);
const stranger = { email: "attacker@example.test", emailVerified: true };

test("ADOPTION is refused to a verified sign-in that is not the operator's owner", async () => {
  const f = unclaimed();
  const r = await resolveSignIn("auth0|attacker", stranger, f.store, undefined, { owner: operator });
  assert.deepEqual(r, { status: "signed-in", userId: "new-user" });
  assert.deepEqual(f.claimed, []);
  assert.deepEqual(f.createdSubs, ["auth0|attacker"]);
});

test("ADOPTION fails closed with no owner named, and logs why", async () => {
  const f = unclaimed();
  const logged: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => { logged.push(args.join(" ")); };
  try {
    const none = { email: null, sub: null };
    for (const profile of [stranger, verified]) {
      const r = await resolveSignIn("auth0|first", profile, f.store, undefined, { owner: none });
      assert.deepEqual(r, { status: "signed-in", userId: "new-user" });
    }
  } finally { console.warn = warn; }
  assert.deepEqual(f.claimed, []);
  assert.equal(logged.length, 2);
  assert.match(logged[0]!, /KHIPU_OWNER_EMAIL/);
  assert.match(logged[0]!, /KHIPU_OWNER_SUB/);
});

test("ADOPTION matches the owner's email case-insensitively, and only when it is verified", async () => {
  const f = unclaimed();
  const upper = { email: " OWNER@Example.test ", emailVerified: true };
  assert.deepEqual(await resolveSignIn("auth0|owner", upper, f.store, undefined, { owner: operator }),
    { status: "signed-in", userId: "solo" });
  assert.deepEqual(f.claimed, [{ id: "solo", sub: "auth0|owner" }]);

  const g = unclaimed();
  const unconfirmed = { email: "owner@example.test", emailVerified: false };
  assert.equal((await resolveSignIn("auth0|squat", unconfirmed, g.store, undefined, { owner: operator })).status, "waiting");
  assert.deepEqual(g.claimed, []);
});

test("ADOPTION also matches the owner's provider subject", async () => {
  const f = unclaimed();
  const bySub = { email: null, sub: "auth0|the-owner" };
  assert.equal((await resolveSignIn("auth0|someone-else", stranger, f.store, undefined, { owner: bySub })).status, "signed-in");
  assert.deepEqual(f.claimed, []);
  const g = unclaimed();
  assert.deepEqual(await resolveSignIn("auth0|the-owner", stranger, g.store, undefined, { owner: bySub }),
    { status: "signed-in", userId: "solo" });
  assert.deepEqual(g.claimed, [{ id: "solo", sub: "auth0|the-owner" }]);
});

/* ---------------------------------------------------------------------------
   THE JOIN ASKS THE PROVIDER WHAT IT ASSERTS NOW (X-3b886df833). The stored email and its
   verified flag are only as fresh as that subject's last sign-in, so an address the owner
   has since replaced, or let go, still vouched for them. `confirmEmail` is the live answer.
--------------------------------------------------------------------------- */

test("THE STALE JOIN: an address the owner replaced no longer joins a new sign-in to them", async () => {
  const email = address();
  const ownerSub = sub("auth0");
  const owner = await signedIn(ownerSub, { email, emailVerified: true });
  /* The owner changed their address at the provider; Khipu's row still says `email`, verified. */
  const providerNow = async () => ({ email: address(), verified: false });

  const attacker = sub("google-oauth2");
  const before = (await shared.identities.all()).length;
  const result = await resolveSignIn(attacker, { email, emailVerified: true }, undefined, undefined,
    { confirmEmail: providerNow });
  assert.equal(result.status, "signed-in");
  if (result.status !== "signed-in") throw new Error("unreachable");
  made.push(result.userId);
  assert.notEqual(result.userId, owner, "the replaced address joined the attacker to the owner");
  assert.equal((await shared.identities.all()).length, before + 1, "a user of their own, not a join");
  assert.deepEqual((await shared.identities.signInsOf(owner)).map((i) => i.sub), [ownerSub]);
});

test("a join the provider still vouches for goes through, and the answer is asked of the vouching subject", async () => {
  const email = address();
  const ownerSub = sub("auth0");
  const owner = await signedIn(ownerSub, { email, emailVerified: true });
  const asked: string[] = [];
  const confirmEmail = async (s: string) => { asked.push(s); return { email: ` ${email.toUpperCase()}`, verified: true }; };
  const joined = await resolveSignIn(sub("google-oauth2"), { email, emailVerified: true }, undefined, undefined, { confirmEmail });
  assert.deepEqual(joined, { status: "signed-in", userId: owner });
  assert.deepEqual(asked, [ownerSub]);
});

test("a subject the provider no longer has does not vouch; an unreachable provider signs nobody in", async () => {
  const email = address();
  const owner = await signedIn(sub("auth0"), { email, emailVerified: true });
  const gone = await resolveSignIn(sub("github"), { email, emailVerified: true }, undefined, undefined,
    { confirmEmail: async () => null });
  assert.equal(gone.status, "signed-in");
  if (gone.status === "signed-in") { made.push(gone.userId); assert.notEqual(gone.userId, owner); }

  const other = address();
  await signedIn(sub("auth0"), { email: other, emailVerified: true });
  const attacker = sub("github");
  await assert.rejects(resolveSignIn(attacker, { email: other, emailVerified: true }, undefined, undefined,
    { confirmEmail: async () => { throw new Error("provider unreachable"); } }), /unreachable/);
  assert.equal(await shared.identities.bySub(attacker), undefined, "an outage must not mint a user");
});

/* ------------------------------ a passkey sign-in (khipu-private#309) ------------------------------ */

/* A passkey is held by a user of Auth0's DATABASE connection, so signing in with one
   presents a subject like `auth0|…` and, unlike an emailed code (`email|…`), is a
   different Identity from the one that made the Khipu. It is no special case here:
   the same rules as any second sign-in method decide it. */

test("a passkey on the database connection joins the Khipu made by an emailed code, when both prove the address", async () => {
  const email = address();
  const code = sub("email"), passkey = sub("auth0");
  const user = await signedIn(code, { email, emailVerified: true });
  assert.equal(await signedIn(passkey, { email, emailVerified: true }), user);
  assert.equal(await signedIn(passkey, { email, emailVerified: true }), user, "and the next passkey sign-in is the known subject");
  assert.equal((await shared.identities.bySub(passkey))?.id, user);
});

test("a passkey whose address is not confirmed waits: it never joins and never creates a Khipu", async () => {
  const email = address();
  const owner = await signedIn(sub("email"), { email, emailVerified: true });
  const before = (await shared.identities.all()).length;
  const passkey = sub("auth0");
  assert.deepEqual(await resolveSignIn(passkey, { email, emailVerified: false }), { status: "waiting", email });
  assert.equal(await shared.identities.bySub(passkey), undefined);
  assert.equal((await shared.identities.all()).length, before);
  assert.equal((await shared.identities.signInsOf(owner)).length, 1);
});

test("a passkey that is a person's first way in makes their Khipu, and a code with the same address joins it", async () => {
  const email = address();
  const passkey = sub("auth0");
  const user = await signedIn(passkey, { email, emailVerified: true });
  assert.equal(await signedIn(sub("email"), { email, emailVerified: true }), user);
});

/* ---------------------------------------------------------------------------
   ADR-0040. A REMOVED SIGN-IN CANNOT ATTACH ITSELF AGAIN, and a session the owner
   ended is not signed in by presenting it.

   The first is the takeover the audit found: detaching deleted only the Identity row,
   so the same subject signing in again missed `bySub`, matched the owner's other
   Identity by verified email, and the join re-attached it. Usually the case, since
   Google and a password on one address is how most people sign in.
--------------------------------------------------------------------------- */

test("A REMOVED SIGN-IN SIGNING IN AGAIN DOES NOT JOIN BY EMAIL: it is refused, and creates nothing", async () => {
  const email = address();
  const password = sub("auth0"), google = sub("google-oauth2");
  const owner = await signedIn(password, { email, emailVerified: true });
  assert.equal(await signedIn(google, { email, emailVerified: true }), owner);
  assert.equal(await shared.identities.detach(owner, google), "removed");
  const users = (await shared.identities.all()).length;

  const again = await resolveSignIn(google, { email, emailVerified: true });

  assert.deepEqual(again, { status: "removed" });
  assert.equal(await shared.identities.bySub(google), undefined, "the subject was attached again");
  assert.equal((await shared.identities.all()).length, users, "a user was created for it");
  /* The owner's own way in is untouched. */
  assert.equal(await signedIn(password, { email, emailVerified: true }), owner);
});

test("A REMOVED SIGN-IN LINKED AGAIN ON PURPOSE SIGNS IN: attaching it forgets the removal", async () => {
  const email = address();
  const password = sub("auth0"), google = sub("google-oauth2");
  const owner = await signedIn(password, { email, emailVerified: true });
  await signedIn(google, { email, emailVerified: true });
  await shared.identities.detach(owner, google);

  await shared.identities.attach(owner, { sub: google, email, emailVerified: true });

  assert.equal(await shared.identities.wasRemoved(owner, google), false);
  assert.equal(await signedIn(google, { email, emailVerified: true }), owner);
  /* And removed a second time, it is refused a second time. */
  await shared.identities.detach(owner, google);
  assert.deepEqual(await resolveSignIn(google, { email, emailVerified: true }), { status: "removed" });
});

test("A REMOVAL IS THE REMOVING USER'S: the subject is no business of anyone else's", async () => {
  const email = address();
  const password = sub("auth0"), google = sub("google-oauth2");
  const owner = await signedIn(password, { email, emailVerified: true });
  await signedIn(google, { email, emailVerified: true });
  await shared.identities.detach(owner, google);
  const other = await signedIn(sub("auth0"), { email: address(), emailVerified: true });
  assert.equal(await shared.identities.wasRemoved(other, google), false);
  assert.equal(await shared.identities.wasRemoved(owner, google), true);
});

test("A SESSION ISSUED BEFORE THE OWNER ENDED ACCESS IS NOT SIGNED IN; ONE ISSUED AFTER IS", async () => {
  const email = address();
  const password = sub("auth0");
  const owner = await signedIn(password, { email, emailVerified: true });
  const cutoff = Math.floor(Date.now() / 1000);
  const { scopeFor } = await import("@/lib/scope");
  await scopeFor(owner).store.users.endSessions(cutoff);

  assert.deepEqual(await resolveSignIn(password, { email, emailVerified: true }, undefined, cutoff - 60), { status: "ended" });
  assert.deepEqual(await resolveSignIn(password, { email, emailVerified: true }, undefined, cutoff), { status: "signed-in", userId: owner });
  /* A caller that does not say when its credential was issued is not checked: the API
     and the link flow have their own doors, and this one is the session's. */
  assert.equal((await resolveSignIn(password, { email, emailVerified: true })).status, "signed-in");
});
