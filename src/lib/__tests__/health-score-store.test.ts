import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   The health score's daily snapshots, through the port on whichever adapter
   the suite runs on (`npm run test:pg` runs this file on Postgres).

   ONE ROW PER DAY is the contract the trend depends on: a day of syncs must be
   one point, the latest, not twenty — and another user's points must never be
   in the series.
--------------------------------------------------------------------------- */

const mine = scopeFor("4e4e4e4e-0000-4000-8000-000000000001");
const theirs = scopeFor("4e4e4e4e-0000-4000-8000-000000000002");
await mine.store.users.ensure({ email: "score-a@example.invalid" });
await theirs.store.users.ensure({ email: "score-b@example.invalid" });

const row = (day: string, score: number) => ({ day, score, measurable: 100, breakdown: "[]", trigger: "sync" });

test("A SECOND WRITE ON THE SAME DAY REPLACES THE FIRST", async () => {
  await mine.store.healthScores.record(row("2026-09-01", 60));
  await mine.store.healthScores.record(row("2026-09-01", 64));
  await mine.store.healthScores.record(row("2026-09-02", 66));
  const h = await mine.store.healthScores.history("2026-09-01");
  assert.deepEqual(h.map((p) => [p.day, p.score]), [["2026-09-01", 64], ["2026-09-02", 66]]);
  assert.equal(await mine.store.healthScores.has("2026-09-02"), true);
  assert.equal(await mine.store.healthScores.has("2026-09-03"), false);
});

test("THE SERIES IS THIS SCOPE'S, AND STARTS WHERE IT IS ASKED TO", async () => {
  await theirs.store.healthScores.record(row("2026-09-02", 12));
  const h = await mine.store.healthScores.history("2026-09-02");
  assert.deepEqual(h.map((p) => p.score), [66], "another user's point leaked into the trend, or the start was ignored");
});
