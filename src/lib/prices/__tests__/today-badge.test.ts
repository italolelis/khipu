import assert from "node:assert/strict";
import { test } from "node:test";
import { marketBadge, type LivePosition } from "../yahoo-live";

/* ---------------------------------------------------------------------------
   What Today's badge may claim when securities and coins share the reading. A
   coin's last point is the time it was READ, so it must never pass for a
   trade, and a coin trading round the clock says nothing about an exchange.
--------------------------------------------------------------------------- */

const base = { key: "k", name: "n", symbol: "s", currency: "EUR", quantity: 1, cost: 0 };
const session = { start: "2026-10-02T07:00:00.000Z", end: "2026-10-02T15:30:00.000Z" };
const stock: LivePosition = { ...base, session, points: [{ t: "2026-10-02T15:29:00.000Z", price: 1, value: 1 }] };
const coin: LivePosition = { ...base, coin: true, points: [{ t: "2026-10-03T12:00:00.000Z", price: 1, value: 1 }] };
const during = Date.parse("2026-10-02T10:00:00.000Z");
const after = Date.parse("2026-10-03T12:00:00.000Z");

test("an open exchange reports its own latest trade, not the coin's read time", () => {
  const b = marketBadge("day", [stock, coin], during);
  assert.deepEqual([b.state, b.coins, b.tradedAt, b.readAt],
    ["open", "some", "2026-10-02T15:29:00.000Z", "2026-10-03T12:00:00.000Z"]);
});

test("closed exchanges beside coins give the exchange's own closing time", () => {
  const b = marketBadge("day", [stock, coin], after);
  assert.deepEqual([b.state, b.coins, b.closedAt], ["closed", "some", session.end]);
});

test("coins alone trade round the clock: never closed", () => {
  const b = marketBadge("day", [coin], after);
  assert.deepEqual([b.state, b.coins, b.tradedAt], ["open", "all", undefined]);
});

test("no coins is the exchange's answer as before, and a longer range claims neither", () => {
  assert.deepEqual([marketBadge("day", [stock], after).state, marketBadge("day", [stock], after).coins], ["closed", "none"]);
  assert.equal(marketBadge("week", [stock, coin], after).state, "settled");
});
