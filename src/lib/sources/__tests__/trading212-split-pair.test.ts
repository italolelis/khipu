import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { lotsFor, reconcilePositions } from "@/lib/performance";
import { ingest } from "../importer";
import { trading212Adapter } from "../adapters/trading212";
import type { RawTransaction } from "../types";

/* ---------------------------------------------------------------------------
   A split the broker booked as a SELL and a BUY must not be applied twice
   (ADR-0018).

   Trading 212 records a split as two ordinary fills on the split day — the old
   shares sold, the new ones bought, at equal cash. The price feed restates every
   earlier fill by the same split, so a stored pair is the split a second time:
   the sell is a disposal that never happened and the buy lands on top of a count
   already restated. In testing that was a reconstructed position of
   8.62 against the broker's 4.35 and a critical "do not match" signal.

   THE FIXTURES ARE INVENTED: one made-up instrument, a 5-for-1 split, round
   figures. What matters is the SHAPE the adapter and the readers key on.

   TWO PLACES TO CATCH IT, and each has its own test:
     - the adapter drops a new pair at import and says so;
     - the readers leave out a pair ALREADY STORED, but only when the feed has
       that split on that day — transactions are append-only, nothing is deleted.
--------------------------------------------------------------------------- */

const ISIN = "IE00T212SP01";
const SPLIT_DAY = "2026-03-10";

/** One filled order, the way the history endpoint states it (quantity already signed). */
const order = (id: number, side: "BUY" | "SELL", date: string, quantity: number, eur: number) => ({
  order: {
    id, status: "FILLED", side,
    instrument: { name: "Acme Holdings", isin: ISIN, ticker: "ACME_EQ" },
  },
  fill: {
    id, quantity: side === "SELL" ? -quantity : quantity, price: eur / quantity,
    filledAt: `${date}T10:00:00Z`,
    walletImpact: { currency: "EUR", netValue: side === "SELL" ? eur : -eur },
  },
});

/** The adapter against a stubbed API, with its rate-limit sleeps collapsed to nothing. */
async function fetchWith(orders: unknown[]) {
  const realFetch = globalThis.fetch, realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: () => void) => { fn(); return 0; }) as unknown as typeof setTimeout;
  globalThis.fetch = (async (url: string | URL | Request) => {
    const path = String(url);
    const body = path.includes("/equity/positions") ? []
      : path.includes("/equity/account/cash") ? { free: 0 }
      : path.includes("/history/dividends") ? { items: [] }
      : path.includes("/history/orders") ? { items: orders }
      : (() => { throw new Error(`unexpected request ${path}`); })();
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  try {
    return await trading212Adapter.fetch!({ apiKey: "invented-key" }, {});
  } finally {
    globalThis.fetch = realFetch;
    globalThis.setTimeout = realTimeout;
  }
}

test("THE ADAPTER DROPS A SELL/BUY PAIR THAT IS A SPLIT, keeps every other fill, and names it", async () => {
  const result = await fetchWith([
    order(1, "BUY", "2026-01-05", 4, 400),
    order(2, "SELL", SPLIT_DAY, 4, 440),
    order(3, "BUY", SPLIT_DAY, 20, 440),
    // After the split, in the new share count: an ordinary purchase.
    order(4, "BUY", "2026-04-01", 2, 88),
  ]);

  assert.deepEqual(
    result.transactions.map((t) => t.externalId).sort(), ["order-1", "order-4"],
    "the split pair reached the ledger, where it reads as a disposal and a purchase",
  );
  const warning = result.warnings.find((w) => w.includes("split pair"));
  assert.ok(warning?.includes("Acme Holdings 5:1 on 2026-03-10"), `the warning names nothing: ${warning}`);
});

test("A SAME-DAY ROUND TRIP THAT IS NOT A SPLIT STAYS TWO TRADES", async () => {
  const result = await fetchWith([
    // Equal quantities at equal cash: a wash trade, not a ratio of at least 2.
    order(10, "SELL", SPLIT_DAY, 4, 400), order(11, "BUY", SPLIT_DAY, 4, 400),
    // A whole-number ratio but different cash: a real sale and a real, larger purchase.
    order(12, "SELL", "2026-03-11", 4, 400), order(13, "BUY", "2026-03-11", 20, 1_000),
    // Equal cash but a ratio that is not whole.
    order(14, "SELL", "2026-03-12", 4, 400), order(15, "BUY", "2026-03-12", 10, 400),
  ]);
  assert.equal(result.transactions.length, 6, "a real trade was taken for a split");
  assert.ok(!result.warnings.some((w) => w.includes("split pair")));
});

/* ----- pairs ALREADY STORED: the readers ----------------------------------- */

const SOURCE = "traderepublic";   // a derived source, so the importer rebuilds positions from rows
const scope = scopeFor(randomUUID());
await scope.store.users.ensure({ name: "T212 split", email: "t212-split@example.invalid" });

after(async () => {
  for (const account of await scope.store.accounts.list()) await scope.store.accounts.remove(account.id);
});

const ACCOUNTS = [
  { externalId: "depot", name: "Test depot", kind: "brokerage" as const, currency: "EUR", iban: null },
];

const fill = (
  id: string, date: string, quantity: number, eur: number, isin: string,
): RawTransaction => ({
  externalId: id, accountExternalId: "depot", date,
  amount: quantity > 0 ? -eur : eur, currency: "EUR",
  description: `${quantity > 0 ? "BUY" : "SELL"} ${isin}`, counterparty: isin, counterpartyIban: null,
  securityIsin: isin, quantity, pricePerShare: eur / Math.abs(quantity), movement: "trade",
});

/** A security with a resolved symbol, and the split the feed knows about (or none). */
async function security(isin: string, split?: { date: string; ratio: number }) {
  const symbol = `T212SP-${randomUUID()}`;
  await scope.shared.securities.upsert({ id: isin, isin, name: "Acme Holdings", assetClass: null });
  await scope.shared.securities.resolve(isin, {
    symbol, currency: null, exchange: null, provider: "test", resolvedAt: "2026-01-01",
  });
  if (split) await scope.shared.priceSplits.record(symbol, [split]);
}

const history = (isin: string) => [
  fill(`${isin}-1`, "2026-01-05", 4, 400, isin),
  fill(`${isin}-2`, SPLIT_DAY, -4, 440, isin),
  fill(`${isin}-3`, SPLIT_DAY, 20, 440, isin),
];

test("A STORED PAIR THE FEED ALSO KNOWS IS LEFT OUT: no disposal, no double restatement", async () => {
  const isin = "IE00T212SP02";
  await security(isin, { date: SPLIT_DAY, ratio: 5 });
  await ingest(scope, SOURCE, { accounts: ACCOUNTS, transactions: history(isin), holdings: [], warnings: [] });

  const ledger = (await lotsFor(scope)).get(isin)!;
  assert.deepEqual(ledger.disposals, [], "the pair's SELL leg was read as a disposal");
  assert.equal(
    ledger.lots.reduce((s, l) => s + l.quantity, 0), 20,
    "4 shares before a 5:1 split are 20; the pair added its own 20 (or took 4) on top",
  );

  // The depot rebuilt from the same stored rows (the importer's derived path).
  const held = (await scope.store.holdings.list()).find((h) => h.isin === isin);
  assert.equal(held?.shares, 20, "the rebuilt position counted the pair on top of the restatement");

  // `reconcilePositions` lists MISMATCHES only: the pair summed in would read 36 against 20.
  const reconciled = (await reconcilePositions(scope)).find((r) => r.isin === isin);
  assert.equal(reconciled, undefined, "the reconciliation summed the pair's legs");
});

test("THE SAME PAIR WITH NO SPLIT IN THE FEED IS REAL TRADING AND STAYS", async () => {
  /* The shape alone is not enough to rewrite history that is already stored: a
     sale and a larger purchase at equal cash on one day could be exactly that. */
  const isin = "IE00T212SP03";
  await security(isin);
  await ingest(scope, SOURCE, { accounts: ACCOUNTS, transactions: history(isin), holdings: [], warnings: [] });

  const ledger = (await lotsFor(scope)).get(isin)!;
  assert.equal(ledger.disposals.length, 1, "a pair the feed does not corroborate was dropped");
  const held = (await scope.store.holdings.list()).find((h) => h.isin === isin);
  assert.equal(held?.shares, 20, "4 − 4 + 20, with no split to restate");
});

test("A FEED SPLIT WITH ANOTHER RATIO DOES NOT CORROBORATE THE PAIR", async () => {
  const isin = "IE00T212SP04";
  await security(isin, { date: SPLIT_DAY, ratio: 2 });
  await ingest(scope, SOURCE, { accounts: ACCOUNTS, transactions: history(isin), holdings: [], warnings: [] });

  const ledger = (await lotsFor(scope)).get(isin)!;
  assert.equal(ledger.disposals.length, 1, "a 5:1 pair was taken for a 2:1 split");
});
