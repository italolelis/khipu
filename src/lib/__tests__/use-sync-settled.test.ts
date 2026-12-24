import assert from "node:assert/strict";
import { test } from "node:test";
import { settles } from "@/lib/use-sync-settled";

/* A card's "Syncing X…" is taken back by the first poll that proves X stopped.
   Each case is a way the line could be cleared too early or never. */

const since = 1_000;

test("a poll asked after the sync, with the source no longer running, settles it", () => {
  assert.equal(settles("bunq", since, { askedAt: 2_000, running: [] }), true);
});

test("the source still running does not settle it", () => {
  assert.equal(settles("bunq", since, { askedAt: 2_000, running: ["bunq"] }), false);
});

test("ANOTHER source still running does not hold it: each card waits only for its own", () => {
  assert.equal(settles("wise", since, { askedAt: 2_000, running: ["trading212", "ing"] }), true);
});

test("a poll asked BEFORE the sync was acknowledged is not believed, even without the job", () => {
  // In flight when Sync was pressed, so it cannot have seen the new job.
  assert.equal(settles("bunq", since, { askedAt: 900, running: [] }), false);
  assert.equal(settles("bunq", since, { askedAt: since, running: [] }), false);
});
