import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import Database from "better-sqlite3";
import { globalScope } from "@/lib/scope";
import { resolveSignIn } from "@/lib/auth/sign-in";

/* ---------------------------------------------------------------------------
   A database migrated by `npm run db:push` (khipu-private#304). That path applies the schema
   and never runs migration 000014's backfill, so the owner's subject is still in
   `users.auth0_sub` and `user_identities` is empty. Signing in must find that user,
   move the subject, and NOT mint a new empty user — which would make the owner's
   data look gone.

   The legacy column is written through a raw handle because the port deliberately
   has no way to write it: nothing but a migration ever should.

   test-pg: sqlite-only because it plants state with a raw better-sqlite3 handle,
   and the legacy-column path is what `db:push` leaves behind, which is a SQLite
   workflow. The identities port itself runs on Postgres in
   `src/storage/__tests__/store-parity.test.ts`.
--------------------------------------------------------------------------- */

const raw = new Database(process.env.KHIPU_DB!);
const { shared } = globalScope();
const made: string[] = [];

after(async () => {
  for (const id of made) await shared.identities.remove(id);
  raw.close();
});

test("a user with a legacy subject and no identity row signs in as itself, and the subject moves", async () => {
  const sub = `auth0|${randomUUID()}`;
  const user = await shared.identities.create({ email: `${randomUUID()}@example.test` });
  made.push(user.id);
  raw.prepare("UPDATE users SET auth0_sub = ? WHERE id = ?").run(sub, user.id);
  const before = (await shared.identities.all()).length;

  const r = await resolveSignIn(sub, { email: "owner@example.test", emailVerified: false });

  assert.deepEqual(r, { status: "signed-in", userId: user.id });
  assert.equal((await shared.identities.all()).length, before, "a new user was minted");
  assert.equal((await shared.identities.bySub(sub))?.id, user.id);
  assert.equal(
    (raw.prepare("SELECT auth0_sub AS s FROM users WHERE id = ?").get(user.id) as { s: string | null }).s,
    null, "the legacy column was not cleared");
});

/* THE TAKEOVER THROUGH ADOPTION (khipu-private#303 review). The a real database was migrated
   by `db:push`, so their subject is in the legacy column and `user_identities` is
   empty. `all()` used to read only the new table, so that row looked unclaimed and
   a stranger signing in first — with a verified address of their own — was handed
   the owner's whole Khipu. The adoption branch fires only when one user exists, and
   this store holds many, so the view of it is narrowed to the owner by the seam
   `resolveSignIn` offers; `all()` and `claim` are the real adapter's. */
test("a stranger arriving before the owner on the legacy path gets a NEW empty user", async () => {
  const ownerSub = `auth0|${randomUUID()}`;
  const owner = await shared.identities.create({});
  made.push(owner.id);
  const unclaimedBefore = await shared.identities.unclaimed();
  raw.prepare("UPDATE users SET auth0_sub = ? WHERE id = ?").run(ownerSub, owner.id);
  assert.equal(await shared.identities.unclaimed(), unclaimedBefore - 1,
    "a row whose subject sits in the legacy column was counted as unclaimed");

  const onlyOwner = Object.create(shared.identities, {
    all: { value: async () => (await shared.identities.all()).filter((i) => i.id === owner.id) },
  }) as typeof shared.identities;

  const stranger = await resolveSignIn(`google-oauth2|${randomUUID()}`,
    { email: "stranger@example.test", emailVerified: true }, onlyOwner);
  assert.equal(stranger.status, "signed-in");
  if (stranger.status !== "signed-in") return;
  made.push(stranger.userId);
  assert.notEqual(stranger.userId, owner.id, "the stranger was handed the owner's Khipu");

  const back = await resolveSignIn(ownerSub, { email: "owner@example.test", emailVerified: true }, onlyOwner);
  assert.deepEqual(back, { status: "signed-in", userId: owner.id });
});
