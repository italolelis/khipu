import assert from "node:assert/strict";
import { test } from "node:test";
import {
  columnState, setAll, setColumn, summarise,
} from "@/components/account/token-permissions";

/* The Access grid's bulk controls. A token was made permission by permission,
   thirty boxes for a reader who wanted all of them; these pin what the column
   and "Select all" controls tick, and that they never send `khipu.read`. */

const RESOURCES = ["transactions", "rules", "goals"] as const;

test("a column reads all, some or none of its boxes", () => {
  assert.equal(columnState(new Set(), RESOURCES, "read"), "none");
  assert.equal(columnState(new Set(["khipu.rules.read"]), RESOURCES, "read"), "some");
  assert.equal(columnState(setColumn(new Set(), RESOURCES, "read", true), RESOURCES, "read"), "all");
  // A write does not count towards the read column.
  assert.equal(columnState(new Set(["khipu.rules.write"]), RESOURCES, "read"), "none");
});

test("ticking a column leaves the other column alone", () => {
  const chosen = setColumn(new Set(["khipu.rules.read"]), RESOURCES, "write", true);
  assert.deepEqual([...chosen].sort(), [
    "khipu.goals.write", "khipu.rules.read", "khipu.rules.write", "khipu.transactions.write",
  ]);
  assert.deepEqual([...setColumn(chosen, RESOURCES, "write", false)], ["khipu.rules.read"]);
});

test("select all ticks every box explicitly, never the khipu.read shorthand", () => {
  const all = setAll(RESOURCES, true);
  assert.equal(all.size, RESOURCES.length * 2);
  assert.ok(!all.has("khipu.read"), "khipu.read would widen the token when a resource is added");
  assert.equal(setAll(RESOURCES, false).size, 0);
});

test("a token holding every read and write says so", () => {
  assert.equal(summarise([...setAll(RESOURCES, true)], RESOURCES), "Reads and writes everything");
  assert.equal(
    summarise(["khipu.read", ...setColumn(new Set(), RESOURCES, "write", true)], RESOURCES),
    "Reads and writes everything",
  );
});

test("a token ticked in full before a resource was added falls back to its count", () => {
  const before = [...setAll(RESOURCES, true)];
  assert.equal(summarise(before, [...RESOURCES, "budgets"]), "6 permissions");
});

test("the existing summaries are unchanged", () => {
  assert.equal(summarise(["khipu.read"], RESOURCES), "Reads everything");
  assert.equal(
    summarise(["khipu.read", "khipu.rules.write"], RESOURCES), "Reads everything, writes rules",
  );
  assert.equal(summarise(["khipu.rules.read"], RESOURCES), "1 permission");
});
