import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { globalScope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   Claiming the self-hosted user is conditional on it still being unclaimed (khipu-private#303
   review). Two first sign-ins arriving together used to both "adopt" the one
   unclaimed row: each wrote its subject, the second one silently sharing the
   first's whole Khipu. `claim` is now one atomic step that reports whether THIS
   caller won, and this runs on both adapters because the race is a database
   property, not a SQLite one.
--------------------------------------------------------------------------- */

const { shared } = globalScope();
const made: string[] = [];
after(async () => { for (const id of made) await shared.identities.remove(id); });

test("two concurrent claims of one unclaimed user have exactly one winner", async () => {
  const user = await shared.identities.create({});
  made.push(user.id);
  const [a, b] = [`auth0|${randomUUID()}`, `google-oauth2|${randomUUID()}`];

  const results = await Promise.all([
    shared.identities.claim(user.id, a, { email: null, emailVerified: false }),
    shared.identities.claim(user.id, b, { email: null, emailVerified: false }),
  ]);

  assert.equal(results.filter(Boolean).length, 1, `winners: ${JSON.stringify(results)}`);
  const signIns = await shared.identities.signInsOf(user.id);
  assert.equal(signIns.length, 1, "the loser's subject was attached too");
  assert.equal(signIns[0]!.sub, results[0] ? a : b);
});

test("a user that already has an Identity cannot be claimed", async () => {
  const user = await shared.identities.create({ auth0Sub: `auth0|${randomUUID()}` });
  made.push(user.id);
  const sub = `auth0|${randomUUID()}`;
  assert.equal(await shared.identities.claim(user.id, sub, {}), false);
  assert.equal(await shared.identities.bySub(sub), undefined);
});
