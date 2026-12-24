import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { globalScope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   `Prices.summaries()` — one statement for what a loop asked twice per symbol.

   WHY IT EXISTS. `listSecurities` in `src/lib/prices/sync.ts` builds the
   settings table's instrument list, and for every security it awaited
   `latest(symbol)` and then `closes(symbol)` — two round trips each, in
   sequence, for the whole list. On a large database that is 120 securities
   and 240 statements to draw one table: 59 ms on SQLite, where a statement is a
   function call, and the same loop at Postgres's measured 2.86 ms a round trip
   is most of a second. It is exactly the shape `./price-histories.test.ts`
   records for `histories()`, one screen along.

   WHAT IS ASSERTED IS EQUIVALENCE, NOT SPEED, for the reason that file gives:
   a batch read is only worth having if it answers precisely what the pair of
   per-symbol reads answered. So every case below compares the two against each
   other rather than against a fixture — including the two a rewrite gets wrong
   quietly: WHICH day's close comes back when a series has several, and a symbol
   with no closes at all.

   A SYMBOL NO OTHER FILE CLAIMS, because `prices` is shared across the whole
   run and a close two files both plant is a series whichever ran first wins.
--------------------------------------------------------------------------- */

const symbol = (tag: string) => `SUMM${tag}${randomUUID().slice(0, 6).toUpperCase()}`;

test("THE BATCH READ RETURNS WHAT `latestMany` AND `closes` RETURN, symbol for symbol", async () => {
  const shared = globalScope().shared;
  const a = symbol("A");
  const b = symbol("B");

  /* OUT OF ORDER ON PURPOSE. "The newest close" is an argmax, not the first row
     a scan produces, and a grouped query that takes a bare column beside its
     own `max(date)` reads whichever row the engine felt like — SQLite even
     allows it. The middle row is the largest number here so a `max(close)`
     written by mistake answers 14 instead of 12. */
  await shared.prices.record(a, [
    { date: "2043-01-03", close: 12 },
    { date: "2043-01-01", close: 10 },
    { date: "2043-01-02", close: 14 },
  ], "EUR");
  await shared.prices.record(b, [{ date: "2043-02-01", close: 99 }], "USD");

  const batch = await shared.prices.summaries([a, b]);

  for (const s of [a, b]) {
    const latest = (await shared.prices.latestMany([s])).get(s);
    const days = await shared.prices.closes(s);
    assert.deepEqual(batch.get(s), { ...latest!, days },
      `the batched summary for ${s} differs from the per-symbol pair`);
  }

  assert.deepEqual(batch.get(a), { date: "2043-01-03", close: 12, currency: "EUR", days: 3 });
  /* The currency travels per symbol: one query over many must not let the
     first row's currency leak onto the rest. */
  assert.equal(batch.get(b)!.currency, "USD");

  /* A COUNT, AND THEREFORE A NUMBER ON BOTH ADAPTERS. `count(*)` is `bigint` on
     Postgres and `pg` hands a `bigint` back as a STRING, so this field would be
     `"3"` from one adapter and `3` from the other — and it is rendered into a
     sentence, where a string looks identical. `closes()` carries the same cast
     and `store-parity.test.ts` makes the same assertion about it. */
  assert.equal(typeof batch.get(a)!.days, "number");
});

test("A SYMBOL WITH NO CLOSES IS ABSENT RATHER THAN ZEROED, and asking for none is legal", async () => {
  /* ABSENT, MATCHING `histories()`. It is what one grouped query can honestly
     report — a symbol with no rows produces no rows to group — and it is the
     distinction `listSecurities` needs: a security whose symbol has never been
     priced shows "no price history", which is a different sentence from a
     price of zero. */
  const shared = globalScope().shared;
  const present = symbol("P");
  const missing = symbol("M");
  await shared.prices.record(present, [{ date: "2043-03-01", close: 5 }], "EUR");

  const batch = await shared.prices.summaries([present, missing]);
  assert.equal(batch.has(missing), false, "a symbol with no closes got a key");
  assert.equal((await shared.prices.latestMany([missing])).size, 0,
    "the price read still answers with nothing");
  assert.equal(await shared.prices.closes(missing), 0);
  assert.equal(batch.get(present)!.days, 1);

  /* AN EMPTY REQUEST MUST NOT BECOME `WHERE symbol IN ()`, which is a syntax
     error on one dialect and a match-everything on neither. A reader who holds
     nothing traded reaches this every time the settings page is drawn. */
  assert.equal((await shared.prices.summaries([])).size, 0);
});

test("AND IT DOES IT IN ONE QUERY, which is the only reason it exists", async () => {
  /* A BATCH READ THAT LOOPS INTERNALLY WOULD PASS EVERY ASSERTION ABOVE, so
     this counts the statements the driver is asked to run. SQLite is exempt
     from the count and not from the behaviour, for the reason
     `price-histories.test.ts` gives: there a statement is a synchronous
     function call and the driver offers no comparable hook. */
  const { adapter } = await import("@/storage");
  if (adapter !== "postgres") return;

  const pg = (await import("pg")).default as unknown as { Client: { prototype: { query: unknown } } };
  const proto = pg.Client.prototype as { query: (...args: unknown[]) => unknown };
  const original = proto.query;

  const shared = globalScope().shared;
  const syms = [symbol("Q1"), symbol("Q2"), symbol("Q3")];
  for (const s of syms) await shared.prices.record(s, [{ date: "2043-04-01", close: 7 }], "EUR");

  let selects = 0;
  proto.query = function (...args: unknown[]) {
    const first = args[0] as string | { text?: string } | undefined;
    const text = typeof first === "string" ? first : first?.text ?? "";
    if (/\bfrom\s+"?prices"?/i.test(text)) selects++;
    return original.apply(this, args as never);
  };
  try {
    const batch = await shared.prices.summaries(syms);
    assert.equal(batch.size, 3, "the batch did not return every symbol asked for");
  } finally {
    proto.query = original;
  }

  assert.equal(selects, 1,
    `summaries() ran ${selects} queries over prices for 3 symbols; it must run exactly one, `
    + "or it is the loop it replaced wearing a different signature");
});
