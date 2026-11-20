import assert from "node:assert/strict";
import { test } from "node:test";
import { compareSnapshots, type SnapshotFacts } from "@/db/verify";

/* ---------------------------------------------------------------------------
   Postgres against Postgres: a snapshot and its restore, with no server.

   Like verify.test.ts, every case is a way for the check to say no. The
   sequence cases matter most: SQLite has no sequences, so a restore that kept
   the rows and lost the sequence state is invisible to the rest of the suite
   and surfaces as a duplicate key on the first write, in production.
--------------------------------------------------------------------------- */

function facts(over: Partial<SnapshotFacts> = {}): SnapshotFacts {
  return {
    counts: new Map([["transactions", 10], ["schema_migrations", 1]]),
    sequences: [
      { table: "transactions", column: "id", sequence: "transactions_id_seq", nextValue: 11, maxLiveId: 10 },
    ],
    ...over,
  };
}

test("A RESTORE THAT MATCHES ITS SOURCE HAS NO PROBLEMS", () => {
  assert.deepEqual(compareSnapshots(facts(), facts()), []);
});

test("A MISSING ROW AND A MISSING TABLE ARE EACH NAMED", () => {
  const short = facts({ counts: new Map([["transactions", 9], ["schema_migrations", 1]]) });
  assert.match(
    compareSnapshots(facts(), short).join("\n"),
    /transactions: 10 in the source, 9 in the restore/,
  );
  const absent = facts({ counts: new Map([["schema_migrations", 1]]) });
  assert.match(
    compareSnapshots(facts(), absent).join("\n"),
    /transactions: 10 in the source, absent/,
  );
});

test("A SEQUENCE THAT CAME BACK LOWER IS A PROBLEM EVEN WHEN NO ROW COLLIDES", () => {
  // On an empty table nothing collides, yet the history's spent ids get re-issued.
  const reset = facts({
    sequences: [
      { table: "transactions", column: "id", sequence: "transactions_id_seq", nextValue: 1, maxLiveId: undefined },
    ],
  });
  assert.match(
    compareSnapshots(facts(), reset).join("\n"),
    /transactions_id_seq: would issue 11 in the source and 1/,
  );
});

test("A SEQUENCE AT THE LIVE MAXIMUM IS A COLLISION WAITING TO HAPPEN", () => {
  const stale = facts({
    sequences: [
      { table: "transactions", column: "id", sequence: "transactions_id_seq", nextValue: 10, maxLiveId: 10 },
    ],
  });
  assert.match(compareSnapshots(stale, stale).join("\n"), /already holds 10/);
});
