import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { globalScope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   `Prices.histories()` — the batch read, against the one it replaces.

   WHY IT EXISTS. `performance.ts` § loadSeries needed the stored series for
   every traded symbol and asked for them one at a time, awaited in sequence.
   Measured against Postgres over a large database: 120 round trips, 2.86 ms
   each, 343 ms — which was 62% of `analysePerformance` and the largest single
   cost left on the overview after the claim-lookup indexes landed. On SQLite a
   statement is a function call and the loop was invisible; on Postgres each one
   is a round trip, which is the shape ADR-0004 warns about.

   WHAT IS ASSERTED IS EQUIVALENCE, NOT SPEED. A batch read is only worth having
   if it answers exactly what the loop answered, so every case here compares the
   two against each other rather than against a fixture — including the ones
   that are easy to get wrong in a rewrite: a symbol with no rows at all, and
   the ordering within each series.

   A SYMBOL NO OTHER FILE CLAIMS, for the reason `store-parity.test.ts` gives at
   length: `prices` is shared across the whole run, so a close two files both
   plant is a series whichever ran first silently wins.
--------------------------------------------------------------------------- */

const symbol = (tag: string) => `HIST${tag}${randomUUID().slice(0, 6).toUpperCase()}`;

test("THE BATCH READ RETURNS WHAT THE PER-SYMBOL READ RETURNED, series for series", async () => {
  const shared = globalScope().shared;
  const a = symbol("A");
  const b = symbol("B");

  await shared.prices.record(a, [
    { date: "2042-01-03", close: 12, adjClose: 11.5 },
    { date: "2042-01-01", close: 10, adjClose: 9.5 },
    { date: "2042-01-02", close: 11 },
  ], "EUR");
  await shared.prices.record(b, [{ date: "2042-02-01", close: 99 }], "USD");

  const one = await shared.prices.history(a);
  const two = await shared.prices.history(b);
  const batch = await shared.prices.histories([a, b]);

  assert.deepEqual(batch.get(a), one, "the batched series differs from the single read");
  assert.deepEqual(batch.get(b), two);

  /* OLDEST FIRST, WITHIN EACH SYMBOL. The rows above are inserted out of order
     on purpose: a batch query orders by symbol AND date, and dropping the
     second key would return rows in whatever order the scan produced while
     every assertion about the newest close still passed. `closeAsOf` in
     `performance.ts` binary-searches this array. */
  assert.deepEqual(
    batch.get(a)!.map((r) => r.date),
    ["2042-01-01", "2042-01-02", "2042-01-03"],
    "a batched series is not oldest-first",
  );

  /* The currency travels per series, and the two here differ deliberately:
     one query over many symbols must not let the first row's currency leak
     onto the rest. */
  assert.equal(batch.get(a)![0]!.currency, "EUR");
  assert.equal(batch.get(b)![0]!.currency, "USD");

  /* `adjClose` is nullable and the caller chooses between the two fields, so
     the batch must not substitute one for the other. */
  assert.equal(batch.get(a)![1]!.adjClose, null);
  assert.equal(batch.get(a)![0]!.adjClose, 9.5);
});

test("A SYMBOL WITH NO CLOSES IS ABSENT RATHER THAN EMPTY, and asking for none is legal", async () => {
  /* THE CASE A `Map` MAKES EASY TO GET WRONG. `loadSeries` skips a symbol with
     no rows — `if (!rows.length) continue` — so an absent key and an empty
     array mean the same thing to it today. Pinning "absent" keeps that true if
     a caller ever starts distinguishing them, and matches what one query can
     actually report: a symbol with no rows produces no rows to group. */
  const shared = globalScope().shared;
  const present = symbol("P");
  const missing = symbol("M");
  await shared.prices.record(present, [{ date: "2042-03-01", close: 5 }], "EUR");

  const batch = await shared.prices.histories([present, missing]);
  assert.equal(batch.has(missing), false, "a symbol with no closes got a key");
  assert.deepEqual(await shared.prices.history(missing), [],
    "the per-symbol read still answers with an empty array");
  assert.equal(batch.get(present)!.length, 1);

  /* AN EMPTY REQUEST MUST NOT BECOME `WHERE symbol IN ()`, which is a syntax
     error on one dialect and a match-everything on neither. `loadSeries` hits
     this whenever the reader holds nothing traded. */
  assert.equal((await shared.prices.histories([])).size, 0);
});

test("AND IT DOES IT IN ONE QUERY, which is the only reason it exists", async () => {
  /* A BATCH READ THAT LOOPS INTERNALLY IS THE BUG THIS GUARDS, and it would
     pass every assertion above. The equivalence tests cannot see the round
     trips, so this counts them — the cheapest honest proxy being the count of
     statements the driver is asked to run.

     SQLITE IS EXEMPT FROM THE COUNT AND NOT FROM THE BEHAVIOUR: there a
     statement is a synchronous function call, the loop was never the problem,
     and the driver offers no comparable hook. The parity that matters — same
     rows, same order — is asserted above on whichever adapter is configured. */
  const { adapter } = await import("@/storage");
  if (adapter !== "postgres") return;

  const pg = (await import("pg")).default as unknown as { Client: { prototype: { query: unknown } } };
  const proto = pg.Client.prototype as { query: (...args: unknown[]) => unknown };
  const original = proto.query;

  const shared = globalScope().shared;
  const syms = [symbol("Q1"), symbol("Q2"), symbol("Q3")];
  for (const s of syms) await shared.prices.record(s, [{ date: "2042-04-01", close: 7 }], "EUR");

  let selects = 0;
  proto.query = function (...args: unknown[]) {
    const first = args[0] as string | { text?: string } | undefined;
    const text = typeof first === "string" ? first : first?.text ?? "";
    if (/\bfrom\s+"?prices"?/i.test(text)) selects++;
    return original.apply(this, args as never);
  };
  try {
    const batch = await shared.prices.histories(syms);
    assert.equal(batch.size, 3, "the batch did not return every symbol asked for");
  } finally {
    proto.query = original;
  }

  assert.equal(selects, 1,
    `histories() ran ${selects} queries over prices for 3 symbols; it must run exactly one, `
    + "or it is the loop it replaced wearing a different signature");
});
