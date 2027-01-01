import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { mergedPeriods } from "@/db/rollup";
import { scopeFor, type Scope } from "@/lib/scope";
import { mapBinance } from "../binance/map";
import { ingest } from "../importer";
import type { FetchResult } from "../types";

/* ---------------------------------------------------------------------------
   A Binance fill through the real importer, into the month's figures.

   The mapper test pins what a row says; this pins what it does. A fill without
   `movement` read as income when it sold and as everyday spending when it
   bought, and only the month's rollup can show that.

   The second test is the reader who synced before the fix: the same rows are
   delivered again, and `movement` is one of the facts an import owns, so a
   re-sync corrects them. Invented figures throughout.
--------------------------------------------------------------------------- */

const time = Date.parse("2025-03-10T00:00:00Z");
const fill = (id: number, isBuyer: boolean, qty: string, quoteQty: string) => ({
  id, symbol: "BTCEUR", baseAsset: "BTC", quoteAsset: "EUR", qty, quoteQty, isBuyer,
  commission: "0", commissionAsset: "EUR", time,
});

/** A buy of 3,000 and a sale of 5,000 in one month: net sales of 2,000. */
const synced = (): FetchResult => mapBinance({
  balances: [], trades: [fill(1, true, "0.3", "3000"), fill(2, false, "0.3", "5000")],
  prices: {}, closes: {}, fx: {}, reportingCurrency: "EUR", asOf: "2025-03-31",
});

async function reader(): Promise<Scope> {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `binance-trades-${scope.userId}@example.invalid` });
  return scope;
}

async function march(scope: Scope) {
  const p = (await mergedPeriods(scope)).find((x) => x.id === "2025-03");
  return {
    income: p?.netIncome ?? 0,
    everyday: (p?.lines ?? []).filter((l) => l.bucket === "variable").reduce((a, l) => a + l.amount, 0),
  };
}

const movements = async (scope: Scope) =>
  (await scope.store.transactions.list()).map((t) => t.movement);

test("A BINANCE SALE IS NOT INCOME AND A BINANCE BUY IS NOT SPENDING", async () => {
  const scope = await reader();
  await ingest(scope, "binance", synced());
  assert.deepEqual(await march(scope), { income: 0, everyday: 0 });
});

test("A RE-SYNC REFRESHES movement ON FILLS ALREADY STORED WITHOUT IT", async () => {
  const scope = await reader();
  const now = synced();
  /* What the older mapping delivered: the same ids, no movement. */
  await ingest(scope, "binance", { ...now, transactions: now.transactions.map((t) => ({ ...t, movement: undefined })) });
  assert.deepEqual(await movements(scope), [null, null]);
  assert.deepEqual(await march(scope), { income: 5000, everyday: 3000 });

  const again = await ingest(scope, "binance", now);

  assert.deepEqual([again.inserted, again.existing], [0, 2]);
  assert.deepEqual(await movements(scope), ["trade", "trade"]);
  assert.deepEqual(await march(scope), { income: 0, everyday: 0 });
});
