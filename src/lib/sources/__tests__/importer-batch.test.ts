import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { ingest } from "../importer";
import type { FetchResult, RawTransaction } from "../types";

/* ---------------------------------------------------------------------------
   WHAT AN IMPORT LEAVES BEHIND, FOR STATEMENTS TOO LONG FOR ONE STATEMENT (#137).

   The importer used to write one Transaction at a time, and these assertions
   were written and passed against THAT, on both adapters, before the write was
   batched. They pin the three things a batch gets quietly wrong and a row-by-row
   loop cannot: which row wins when a file repeats a key, which rows a Source's
   silence applies to when its neighbours in the batch are not silent, and the
   order the rows are numbered in.

   `store-parity.test.ts` drives the port method itself against its one-row twin.
--------------------------------------------------------------------------- */

const scope = scopeFor(randomUUID());
await scope.store.users.ensure({ name: "Batch", email: "importer-batch@example.invalid" });

/** A Source of its own per test, so no test counts another's rows. */
function statement() {
  const source = `batch-${randomUUID().slice(0, 8)}`;
  const run = (transactions: RawTransaction[]) => {
    const result: FetchResult = {
      accounts: [{ externalId: "main", name: "Batch account", kind: "brokerage", currency: "EUR", iban: null }],
      transactions, holdings: [], warnings: [],
    };
    return ingest(scope, source, result, {});
  };
  const stored = async () => {
    const account = (await scope.store.accounts.list()).find((a) => a.institution === source);
    if (!account) return [];
    return (await scope.store.transactions.list({ accountId: account.id })).sort((a, b) => a.id - b.id);
  };
  return { run, stored };
}

const row = (externalId: string, extra: Partial<RawTransaction> = {}): RawTransaction => ({
  externalId, accountExternalId: "main", date: "2026-02-03", amount: -10,
  currency: "EUR", description: `Row ${externalId}`, ...extra,
});

test("A LONG STATEMENT IS NUMBERED IN THE ORDER THE SOURCE LISTED IT, and re-imports as nothing new", async () => {
  /* `id` BREAKS THE TIE WITHIN A DAY on every list in the app, so rows written
     grouped by which fields they carry would shuffle a day's movements while
     every figure still agreed. Alternating kinds is a broker's ordinary file. */
  const { run, stored } = statement();
  const rows = Array.from({ length: 1201 }, (_, i) =>
    row(`r${i}`, i % 2 ? { movement: "trade", securityIsin: "IE00TEST0137", quantity: i, pricePerShare: 2 } : {}));

  const first = await run(rows);
  assert.deepEqual([first.inserted, first.existing], [1201, 0]);
  assert.deepEqual((await stored()).map((t) => t.externalId), rows.map((r) => r.externalId));

  const before = await stored();
  const again = await run(rows);
  assert.deepEqual([again.inserted, again.existing], [0, 1201]);
  assert.deepEqual(await stored(), before, "a re-import of the same statement changed a row");

  // Overlapping export: old rows corrected, new ones among them.
  const overlap = await run([row("new-a"), row("r7", { amount: -11 }), row("new-b"), row("r8", { amount: -12 })]);
  assert.deepEqual([overlap.inserted, overlap.existing], [2, 2]);
  const after = await stored();
  assert.deepEqual(after.slice(-2).map((t) => t.externalId), ["new-a", "new-b"]);
  assert.equal(after.find((t) => t.externalId === "r7")?.amount, -11);
  assert.equal(after.find((t) => t.externalId === "r7")?.movement, "trade", "silence cleared a recorded kind");
});

test("A KEY REPEATED WITHIN ONE STATEMENT ENDS AS THE LAST ROW LEFT IT, and is counted as one new row", async () => {
  const { run, stored } = statement();
  const summary = await run([
    row("dup", { amount: -1, movement: "trade", securityIsin: "IE00TEST0137", quantity: 4, pricePerShare: 5,
      country: "NL", originalAmount: -2, originalCurrency: "USD", taxOf: "x", counterparty: "First" }),
    row("other"),
    // Silent on the kind and stating other shares: the kind stays, the shares are not the importer's to move.
    row("dup", { amount: -3, quantity: 9, securityIsin: "IE00TEST9999", country: "PT", counterparty: "Second" }),
    row("dup", { amount: -7, description: "Last word" }),
  ]);
  assert.deepEqual([summary.inserted, summary.existing], [2, 2]);

  const rows = await stored();
  assert.deepEqual(rows.map((t) => t.externalId), ["dup", "other"]);
  const [t] = rows;
  assert.deepEqual(
    { amount: t!.amount, description: t!.description, counterparty: t!.counterparty, movement: t!.movement,
      securityId: t!.securityId, quantity: t!.quantity, pricePerShare: t!.pricePerShare, country: t!.country,
      originalAmount: t!.originalAmount, originalCurrency: t!.originalCurrency, taxOf: t!.taxOf },
    { amount: -7, description: "Last word", counterparty: null, movement: "trade",
      securityId: "IE00TEST0137", quantity: 4, pricePerShare: 5, country: null,
      originalAmount: null, originalCurrency: null, taxOf: null },
  );
});

test("A HAND-MADE CATEGORY, A HAND-SET FLAG AND ENRICHMENT SURVIVE A RE-IMPORT IN A MIXED STATEMENT", async () => {
  const { run, stored } = statement();
  const rows = [row("filed"), row("flagged"), row("enriched"), row("trade", { movement: "trade" })];
  await run(rows);
  const id = async (externalId: string) => (await stored()).find((t) => t.externalId === externalId)!.id;
  const category = await scope.store.categories.create({
    name: "Batch filed", slug: `batch-${randomUUID()}`, bucket: "variable",
  });
  await scope.store.transactions.reclassify(await id("filed"), { categoryId: category.id, manualCategory: true });
  await scope.store.transactions.reclassify(await id("flagged"), { isInternal: true, internalReason: "manual" });
  await scope.store.transactions.enrich(await id("enriched"), { securityId: "coin:TEST", quantity: 0.5, pricePerShare: 20 });

  await run(rows.map((r) => ({ ...r, amount: -99 })));
  const after = new Map((await stored()).map((t) => [t.externalId, t]));
  assert.ok([...after.values()].every((t) => t.amount === -99), "a protected row stopped refreshing its amount");
  assert.deepEqual([after.get("filed")!.categoryId, after.get("filed")!.manualCategory], [category.id, true]);
  assert.deepEqual([after.get("flagged")!.isInternal, after.get("flagged")!.internalReason], [true, "manual"]);
  const e = after.get("enriched")!;
  assert.deepEqual([e.securityId, e.quantity, e.pricePerShare], ["coin:TEST", 0.5, 20]);
});

test("A STATEMENT THAT FAILS PARTWAY LEAVES NOTHING, however far in the bad row is", async () => {
  const { run, stored } = statement();
  const rows = Array.from({ length: 700 }, (_, i) => row(`r${i}`));
  rows[650] = row("bad", { description: null as unknown as string, counterparty: "Named" });
  await assert.rejects(run(rows));
  assert.deepEqual(await stored(), [], "a failed import kept the rows before the failure");
});
