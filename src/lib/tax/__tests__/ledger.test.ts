import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTaxLedger, lotsHeldAt, type LedgerTrade } from "@/lib/tax/ledger";

/* ---------------------------------------------------------------------------
   THE TAX LEDGER, PURE: a basis that could not be converted. A Reward's value at
   receipt is its cost; when no exchange rate exists for its day the cost is
   unknown, and it must say THAT, not be read as a unit that arrived for nothing
   and be paired with another account's departure (which would hand it a cost
   it never had). Invented figures.
--------------------------------------------------------------------------- */

const FIFO = { order: "FIFO", scope: "ACCOUNT", authority: "§0 Test" } as const;

const trade = (over: Partial<LedgerTrade>): LedgerTrade => ({
  accountId: "a", securityId: "coin:XTC", date: "2025-03-01", quantity: 1, amount: -100, movement: "trade", ...over,
});

test("A BASIS WITH NO EXCHANGE RATE WITHHOLDS, NAMING THE RATE, AND IS NEVER PAIRED AS A MOVE", () => {
  const ledger = buildTaxLedger([
    trade({ accountId: "b", date: "2025-01-10", quantity: 2, amount: -200 }),
    /* Two units leave B on the day the reward arrives in A: the shape of a move. */
    trade({ accountId: "b", date: "2025-03-01", quantity: -2, amount: 0, movement: "transfer" }),
    trade({ accountId: "a", date: "2025-03-01", quantity: 2, amount: 0, movement: null,
      basis: null, basisGap: "no exchange rate for USD on 2025-03-01" }),
  ], FIFO);
  assert.deepEqual(ledger.moves, [], "a reward is not the other leg of a move");
  const a = lotsHeldAt(ledger, 2025).find((l) => l.accountId === "a")!;
  assert.equal(a.unitCost, null);
  assert.equal(a.unknownCost, "no exchange rate for USD on 2025-03-01");
  assert.deepEqual(ledger.unpairedArrivals, []);
});
