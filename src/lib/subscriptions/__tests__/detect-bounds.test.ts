import assert from "node:assert/strict";
import { test } from "node:test";
import { addMonths } from "@/lib/holding-period";
import { detectSubscriptions, type ChargeRow } from "../detect";

/* ---------------------------------------------------------------------------
   DETECTION RUNS ON THE REQUEST THREAD, OVER ROWS THE READER (OR A STATEMENT THEY
   UPLOADED) CONTROLS, SO ITS COST HAS TO BE BOUNDED BY SOMETHING OTHER THAN THE
   UPLOAD LIMIT.

   One merchant with tens of thousands of charges copied its whole group on every
   row, and one with hundreds of distinct price plateaus re-ran the rhythm test over
   a merged set for every seed, pass and plateau. Each test below feeds one of those
   shapes and asserts a generous wall-clock bound, then asserts a real subscription
   sitting inside the same merchant is still found. Invented merchants and amounts.
--------------------------------------------------------------------------- */

const BOUND_MS = 2500;

let nextId = 1;
const charge = (date: string, amount: number, name: string): ChargeRow => ({
  id: nextId++, date, amount: -Math.abs(amount), currency: "EUR",
  description: name, counterparty: name, categoryId: null, accountId: "acc",
});

const within = <T>(what: string, run: () => T): T => {
  const start = performance.now();
  const out = run();
  const ms = performance.now() - start;
  assert.ok(ms < BOUND_MS, `${what} took ${Math.round(ms)} ms, over the ${BOUND_MS} ms bound`);
  return out;
};

test("tens of thousands of charges under one merchant are grouped in linear time", () => {
  const rows = Array.from({ length: 60_000 }, (_, i) => charge(addMonths("2000-01-01", i % 300), 1 + (i % 977) * 0.01, "SHOP"));
  within("detectSubscriptions over one very large merchant group", () => detectSubscriptions(rows, "2026-07-01"));
});

test("a thousand price plateaus under one merchant do not multiply the rhythm test", () => {
  const rows: ChargeRow[] = [];
  /* Each plateau is a regular monthly series on its own day of the month, so every one is a
     seed and none can absorb another (the union is irregular): the worst case for the merge. */
  for (let plateau = 0; plateau < 1_000; plateau++) {
    const day = String(1 + (plateau % 28)).padStart(2, "0");
    for (let m = 0; m < 6; m++) rows.push(charge(addMonths(`2025-01-${day}`, m), 10 + plateau * 3, "MARKETPLACE"));
  }
  within("detectSubscriptions over 1000 plateaus", () => detectSubscriptions(rows, "2026-07-01"));
});

test("a real subscription inside a busy merchant is still found", () => {
  const rows: ChargeRow[] = [];
  for (let i = 0; i < 1_500; i++) rows.push(charge(addMonths("2020-01-03", i % 70), 3 + (i * 7) % 400 / 10, "MARKETPLACE"));
  for (let m = 0; m < 12; m++) rows.push(charge(addMonths("2025-07-10", m), 8.99, "MARKETPLACE"));
  const found = within("detectSubscriptions over a busy merchant", () => detectSubscriptions(rows, "2026-07-01"));
  assert.ok(found.some((c) => Math.abs(c.amount - 8.99) < 1e-9 && c.rhythm.cycle === "monthly"),
    `the monthly 8.99 charge was lost: ${found.map((c) => `${c.amount}/${c.rhythm.cycle}`).join(", ")}`);
});

test("many rhythmic plateaus, each with many charges, are bounded too", () => {
  const rows: ChargeRow[] = [];
  for (let plateau = 0; plateau < 300; plateau++) {
    const day = String(1 + (plateau % 28)).padStart(2, "0");
    for (let m = 0; m < 200; m++) rows.push(charge(addMonths(`2005-01-${day}`, m), 10 + plateau * 3, "MARKETPLACE"));
  }
  within("detectSubscriptions over 300 plateaus of 200 charges", () => detectSubscriptions(rows, "2026-07-01"));
});
