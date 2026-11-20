import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { netWorth, portfolioHoldings } from "@/lib/selectors";
import { getFinanceData } from "@/db/queries";
import { ingest, planImport } from "../importer";
import { detectAdapter, getAdapter } from "../registry";
import { khipuPensionAdapter as adapter, TEMPLATE_CSV } from "../adapters/khipu-pension";

/* ---------------------------------------------------------------------------
   The Khipu pension CSV (khipu-private#62): a Funded pension from a file the reader fills in.

   Three claims, each with a way to be quietly wrong:
     · the account has NO balance, or the pot is counted as cash and as funds;
     · a re-upload replaces the funds rather than adding to them;
     · a fund left out of the next file shows as removed in the preview.
   The last two run through the real importer, because the adapter alone cannot
   see either of them.
--------------------------------------------------------------------------- */

const csv = (rows: string[]) =>
  Buffer.from(["plan,isin,fund,units,as_of,currency,cost_basis", ...rows].join("\n"));
const today = new Date().toISOString().slice(0, 10);
const WORLD = `Rürup plan,IE00B4L5Y983,World fund,10,${today},EUR,1000`;
const BOND = `Rürup plan,IE00B3F81409,Bond fund,5,${today},EUR,400`;

test("the template parses with the adapter and is the file that is served", async () => {
  assert.equal(readFileSync("public/templates/khipu-pension.csv", "utf8"), TEMPLATE_CSV);
  const r = await adapter.parse!(Buffer.from(TEMPLATE_CSV), "khipu-pension.csv");
  assert.equal(r.holdings.length, 1);
  assert.equal(r.accounts[0]!.kind, "pension");
  assert.equal(detectAdapter("khipu-pension.csv", TEMPLATE_CSV)?.id, adapter.id);
  assert.equal(getAdapter(adapter.id)?.template?.href, "/templates/khipu-pension.csv");
});

test("THE ACCOUNT CARRIES NO BALANCE: the funds are the whole statement", async () => {
  const r = await adapter.parse!(csv([WORLD, BOND]), "p.csv");
  assert.equal(r.accounts.length, 1);
  assert.equal(r.accounts[0]!.balance, undefined, "a balance beside the funds is the double count");
  assert.equal(adapter.capabilities.balances, false);
  assert.deepEqual(r.holdings.map((h) => [h.isin, h.shares, h.value]),
    [["IE00B4L5Y983", 10, 1000], ["IE00B3F81409", 5, 400]]);
});

test("bad rows are skipped and named; a blank cost basis is REFUSED, never stored as 0", async () => {
  const r = await adapter.parse!(csv([
    WORLD, `Rürup plan,NOTANISIN,X,1,${today},EUR,1`,
    `Rürup plan,IE00B3F81409,Bond,5,${today},EUR,`,
    `Rürup plan,IE00BK5BQT80,USD fund,5,${today},USD,1`,
  ]), "p.csv");
  assert.equal(r.holdings.length, 1, "the blank-cost row is not imported");
  assert.ok(r.warnings.some((w) => /Line 3 skipped.*not an ISIN/.test(w)));
  assert.ok(r.warnings.some((w) => /Line 4 skipped.*cost_basis is blank.*fill in/.test(w)));
  assert.ok(r.warnings.some((w) => /Line 5 skipped.*EUR/.test(w)));
  assert.ok(!r.holdings.some((h) => h.value === 0), "no fund is filed at a cost of 0");
});

test("an old as_of is flagged", async () => {
  const r = await adapter.parse!(csv(["P,IE00B4L5Y983,F,1,2020-01-01,EUR,1"]), "p.csv");
  assert.ok(r.warnings.some((w) => /days ago/.test(w)));
});

const scope = scopeFor(randomUUID());
await scope.store.users.ensure({ name: "Pension", email: "khipu-pension@example.invalid" });

test("a re-upload replaces the funds, and a removed fund is visibly shrinking", async () => {
  const first = await adapter.parse!(csv([WORLD, BOND]), "p.csv");
  await ingest(scope, adapter.id, first, { fileName: "p.csv" });
  const held = async () => (await scope.store.holdings.list()).map((h) => h.isin).sort();
  assert.deepEqual(await held(), ["IE00B3F81409", "IE00B4L5Y983"]);

  // The same file again: nothing doubles.
  await ingest(scope, adapter.id, first, { fileName: "p.csv" });
  assert.equal((await scope.store.holdings.list()).length, 2);
  assert.equal((await scope.store.accounts.list()).length, 1);

  // The bond fund is gone and the world fund grew: the dry run says so and writes nothing.
  const next = await adapter.parse!(csv([`Rürup plan,IE00B4L5Y983,World fund,12,${today},EUR,1200`]), "p.csv");
  const plan = await planImport(scope, adapter.id, next, { fileName: "p.csv" });
  const status = Object.fromEntries(plan.holdings.map((h) => [h.isin, h.status]));
  assert.deepEqual(status, { IE00B3F81409: "removed", IE00B4L5Y983: "changed" });
  assert.equal((await scope.store.holdings.list()).length, 2, "the dry run wrote");

  await ingest(scope, adapter.id, next, { fileName: "p.csv" });
  assert.deepEqual(await held(), ["IE00B4L5Y983"]);
});

test("net worth counts the pot once, under Pensions, and the Portfolio leaves it out", async () => {
  const d = await getFinanceData(scope);
  const nw = netWorth(d);
  assert.equal(nw.pensions, 1200, "funds at cost, once");
  assert.equal(nw.investments, 0);
  assert.equal(portfolioHoldings(d).length, 0, "a pension's funds are not the Portfolio");
});

test("an explicit cost of 0 is a statement and is kept; only a blank is refused", async () => {
  const r = await adapter.parse!(csv([`P,IE00B4L5Y983,F,1,${today},EUR,0`]), "p.csv");
  assert.equal(r.holdings.length, 1);
  assert.equal(r.holdings[0]!.value, 0);
});
