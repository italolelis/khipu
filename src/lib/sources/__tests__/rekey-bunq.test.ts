import assert from "node:assert/strict";
import { test } from "node:test";
import { ibanOf, isRealData, planRekey, type AccountKeyRow } from "../../../../scripts/rekey-bunq-accounts";

/* ---------------------------------------------------------------------------
   The one-off bunq re-key (#84, ADR-0015): which accounts move, which are
   refused, and that it will not touch `data/` by accident. The planner is pure,
   so this needs no database; the script applies it in one transaction and is
   rehearsed on a `VACUUM INTO` copy. Every IBAN here is an invented test value.
--------------------------------------------------------------------------- */

const USER = "u1";
const acct = (id: string, sourceKey: string, externalId: string | null, institution = "bunq", userId = USER): AccountKeyRow =>
  ({ id, userId, institution, sourceKey, externalId });

test("A BUNQ ACCOUNT MOVES FROM BUNQ'S ID TO ITS IBAN, normalised", () => {
  const { moves, refused } = planRekey([acct("a", "bunq-1001", "nl00 test 0000 0000 01")]);
  assert.deepEqual(moves, [{ id: "a", userId: USER, from: "bunq-1001", to: "bunq-NL00TEST0000000001", iban: "NL00TEST0000000001" }]);
  assert.deepEqual(refused, []);
});

test("IT IS IDEMPOTENT: an account already keyed on its IBAN is left alone", () => {
  assert.deepEqual(planRekey([acct("a", "bunq-NL00TEST0000000001", "NL00TEST0000000001")]), { moves: [], refused: [] });
});

test("AN ACCOUNT WITH NO IBAN KEEPS BUNQ'S ID, and is reported", () => {
  assert.deepEqual(planRekey([acct("a", "bunq-2002", "2002")]).refused, [{ id: "a", reason: "no-iban" }]);
});

test("A KEY ANOTHER ROUTE ALREADY TOOK IS REFUSED, never merged", () => {
  const { moves, refused } = planRekey([
    acct("legacy", "bunq-1001", "NL00TEST0000000001"),
    acct("dup", "bunq-NL00TEST0000000001", "NL00TEST0000000001"),
  ]);
  assert.deepEqual(moves, []);
  assert.deepEqual(refused, [{ id: "legacy", reason: "key-taken" }]);
});

test("ONLY BUNQ, and the same IBAN in another scope is that scope's own account", () => {
  const { moves } = planRekey([
    acct("other-source", "bunq-crypto-1", "NL00TEST0000000001", "bunq-crypto"),
    acct("mine", "bunq-1001", "NL00TEST0000000001"),
    acct("theirs", "bunq-1001", "NL00TEST0000000001", "bunq", "u2"),
  ]);
  assert.deepEqual(moves.map((m) => m.id), ["mine", "theirs"]);
});

test("bunq's own ids never pass for an IBAN", () => {
  assert.equal(ibanOf("12345678"), null);
  assert.equal(ibanOf(null), null);
});

test("THE REAL DATABASE IS RECOGNISED, so it can be refused", () => {
  assert.equal(isRealData("data/khipu.db", "/repo"), true);
  assert.equal(isRealData("/repo/data/khipu.db", "/repo"), true);
  assert.equal(isRealData(".tmp/rekey.db", "/repo"), false);
  assert.equal(isRealData("/repo/database.db", "/repo"), false);
  // Another checkout's file is the same real database.
  assert.equal(isRealData("/elsewhere/khipu/data/khipu.db", "/repo/worktree"), true);
  assert.equal(isRealData("/tmp/khipu.db", "/repo"), true);
});
