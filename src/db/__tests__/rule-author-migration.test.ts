import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import { applyMigrations, migrationsIn, sqliteDriver } from "@/db/migrate";

/* ---------------------------------------------------------------------------
   A RULE THAT EXISTED BEFORE 000016 IS THE READER'S, AND CONFIRMED (khipu-private#416,
   ADR-0031). Every Rule written before the model could write one was written or
   approved by the reader. If the migration's defaults were wrong, every existing
   Rule would turn up in Needs review as a model Rule awaiting confirmation, or
   rank below one. This builds the chain to the version before it, stores a Rule
   exactly as that schema allowed, migrates the rest of the way, and reads it back.
   (Foreign keys are switched off for the insert, so the row needs no
   user or category beside it: the claim is about the two new columns.)
--------------------------------------------------------------------------- */

const BEFORE = 15;

test("EXISTING RULES MIGRATE AS READER AND CONFIRMED", async () => {
  const chain = migrationsIn("migrations/sqlite");
  assert.ok(chain.some((m) => m.version === BEFORE + 1 && /rule_author/.test(m.name)),
    "the migration under test is not version 16 any more: update this test");

  const db = new Database(":memory:");
  const driver = sqliteDriver(db);
  await applyMigrations(driver, chain, { to: BEFORE });
  assert.ok(!db.prepare("PRAGMA table_info(rules)").all().some((c) => (c as { name: string }).name === "author"),
    "the column already exists before its migration");

  db.pragma("foreign_keys = OFF");
  db.prepare("INSERT INTO rules (user_id, pattern, match_field, priority) VALUES (?, ?, ?, ?)")
    .run("u-old", "lidl", "description", 50);

  await applyMigrations(driver, chain);
  const row = db.prepare("SELECT author, confirmed, pattern, priority FROM rules").get() as
    { author: string; confirmed: number; pattern: string; priority: number };
  assert.deepEqual(row, { author: "reader", confirmed: 1, pattern: "lidl", priority: 50 });
  db.close();
});
