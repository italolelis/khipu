import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { adapter } from "@/storage";
import { globalScope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   `Prices.latestMany()` and `Prices.lastDates()`: one statement each for what
   valuing and fetching asked once per holding (#136).

   ON BOTH ADAPTERS, because the two spell it differently: `unnest` and a
   lateral top-one on Postgres, `json_each` on SQLite.

   A SYMBOL NO OTHER FILE CLAIMS, because `prices` is shared across the run.
--------------------------------------------------------------------------- */

const symbol = (tag: string) => `LATM${tag}${randomUUID().slice(0, 6).toUpperCase()}`;

test("EACH PRICED SYMBOL ANSWERS WITH ITS NEWEST CLOSE, AND AN UNPRICED ONE IS ABSENT", async () => {
  const shared = globalScope().shared;
  const [a, b, missing] = [symbol("A"), symbol("B"), symbol("M")];
  /* Out of order, and the middle day is the largest close, so a `max(close)`
     or a first-row read answers wrongly. */
  await shared.prices.record(a, [
    { date: "2044-01-03", close: 12 },
    { date: "2044-01-01", close: 10 },
    { date: "2044-01-02", close: 14 },
  ], "EUR");
  await shared.prices.record(b, [{ date: "2044-02-01", close: 99 }], "USD");

  // `a` twice: two holdings of one listing is an ordinary request.
  const latest = await shared.prices.latestMany([a, missing, b, a]);
  assert.deepEqual([...latest.keys()].sort(), [a, b].sort());
  assert.deepEqual(latest.get(a), { date: "2044-01-03", close: 12, currency: "EUR" });
  assert.deepEqual(latest.get(b), { date: "2044-02-01", close: 99, currency: "USD" });

  const dates = await shared.prices.lastDates([a, missing, b, a]);
  assert.deepEqual(dates, new Map([[a, "2044-01-03"], [b, "2044-02-01"]]));
});

test("NOTHING ASKED FOR, AND MORE SYMBOLS THAN SQLITE BINDS, ARE BOTH ORDINARY", async () => {
  const shared = globalScope().shared;
  assert.equal((await shared.prices.latestMany([])).size, 0);
  assert.equal((await shared.prices.lastDates([])).size, 0);

  /* 32,766 is SQLite's bound-parameter limit, and Postgres's is 65,535: the
     list must travel as ONE parameter. */
  const present = symbol("L");
  await shared.prices.record(present, [{ date: "2044-03-01", close: 5 }], "EUR");
  const many = [...Array.from({ length: 70_000 }, (_, i) => `LATMNONE${i}`), present];
  assert.deepEqual([...(await shared.prices.latestMany(many)).keys()], [present]);
  assert.deepEqual([...(await shared.prices.lastDates(many)).keys()], [present]);
});

test("AND EACH IS ONE QUERY, which is the only reason they exist", async () => {
  // SQLite's driver offers no comparable hook; see `price-histories.test.ts`.
  if (adapter !== "postgres") return;

  const pg = (await import("pg")).default as unknown as { Client: { prototype: { query: unknown } } };
  const proto = pg.Client.prototype as { query: (...args: unknown[]) => unknown };
  const original = proto.query;

  const shared = globalScope().shared;
  const syms = [symbol("Q1"), symbol("Q2"), symbol("Q3")];
  for (const s of syms) await shared.prices.record(s, [{ date: "2044-04-01", close: 7 }], "EUR");

  let selects = 0;
  proto.query = function (...args: unknown[]) {
    const first = args[0] as string | { text?: string } | undefined;
    const text = typeof first === "string" ? first : first?.text ?? "";
    if (/\bfrom\s+"?prices"?/i.test(text)) selects++;
    return original.apply(this, args as never);
  };
  try {
    assert.equal((await shared.prices.latestMany(syms)).size, 3);
    assert.equal((await shared.prices.lastDates(syms)).size, 3);
  } finally {
    proto.query = original;
  }
  assert.equal(selects, 2, "one statement per batch read, whatever the number of symbols");
});
