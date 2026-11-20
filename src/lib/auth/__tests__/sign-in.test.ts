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

test("ADOPTION: the one unclaimed self-hosted row is claimed by the first verified sign-in", async () => {
  const f = fakeStore([{ id: "solo", auth0Sub: null, email: null }]);
  const r = await resolveSignIn("auth0|owner", verified, f.store);
  assert.deepEqual(r, { status: "signed-in", userId: "solo" });
  assert.deepEqual(f.claimed, [{ id: "solo", sub: "auth0|owner" }]);
  assert.deepEqual(f.createdSubs, []);
});

test("ADOPTION lost to a concurrent claim: the loser gets a user of their own", async () => {
  const f = fakeStore([{ id: "solo", auth0Sub: null, email: null }], false);
  const r = await resolveSignIn("auth0|second", verified, f.store);
  assert.deepEqual(r, { status: "signed-in", userId: "new-user" });
  assert.deepEqual(f.createdSubs, ["auth0|second"]);
});

test("ADOPTION is refused with two users: first to sign in does not win", async () => {
  const f = fakeStore([
    { id: "a", auth0Sub: null, email: null }, { id: "b", auth0Sub: null, email: null },
  ]);
  const r = await resolveSignIn("auth0|stranger", verified, f.store);
  assert.deepEqual(r, { status: "signed-in", userId: "new-user" });
  assert.deepEqual(f.claimed, []);
});

test("ADOPTION is refused when the single row is already claimed", async () => {
  const f = fakeStore([{ id: "solo", auth0Sub: "auth0|someone", email: "x@example.test" }]);
  await resolveSignIn("auth0|other", verified, f.store);
  assert.deepEqual(f.claimed, []);
  assert.deepEqual(f.createdSubs, ["auth0|other"]);
});

test("ADOPTION waits for a verified email: an unverified sign-in claims nothing", async () => {
  const f = fakeStore([{ id: "solo", auth0Sub: null, email: null }]);
  const r = await resolveSignIn("auth0|squatter", { email: "x@example.test", emailVerified: false }, f.store);
  assert.equal(r.status, "waiting");
  assert.deepEqual(f.claimed, []);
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
