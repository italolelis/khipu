import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { saveProfile } from "@/lib/profile";
import { ingest } from "@/lib/sources/importer";
import type { RawAccount, RawTransaction } from "@/lib/sources/types";
import { computeSignals } from "@/lib/signals";
import { taxYearEndSignals } from "@/lib/tax/year-end-read";

/* ---------------------------------------------------------------------------
   TAX YEAR-END FINDINGS, as the store delivers them (#50).
   `tax/__tests__/year-end.test.ts` hands the rules literals and stands either
   side of every date; this file proves the WIRING: that the ledger, the
   accounts' paying-agent declarations, the residence and the lots are read
   through the store and reach the report on the side of it that carries no
   money. The three things that would go wrong silently are a finding for a
   country with no forms, a finding ranked into "on the table", and a finding
   about somebody else's accounts, so each is asserted.

   `taxYearEndSignals` takes its date, so the test never waits for December.
   Rows are dated in the current year because the open year is the clock's; the
   date asked about is 1 December of it. Invented securities and amounts.
--------------------------------------------------------------------------- */

const YEAR = new Date().getUTCFullYear();
const ASOF = `${YEAR}-12-01`;
const isin = () => `US${randomUUID().replace(/-/g, "").slice(0, 9).toUpperCase()}7`;

const account = (externalId: string, name: string): RawAccount =>
  ({ externalId, name, kind: "brokerage", currency: "EUR" });

const trade = (id: string, acct: string, date: string, of: string, quantity: number, amount: number): RawTransaction => ({
  externalId: id, accountExternalId: acct, date, amount, currency: "EUR", description: `${quantity > 0 ? "BUY" : "SELL"} ${of}`,
  securityIsin: of, quantity, pricePerShare: Math.abs(amount / quantity), movement: "trade",
});

async function reader(residence: string | null) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `ye-${scope.userId}@example.invalid` });
  if (residence) await saveProfile(scope, { residence });
  return scope;
}

/** A loss at a German bank (a Source that deducts for DE) and a gain at a foreign broker. */
async function lossAndGain(scope: Awaited<ReturnType<typeof reader>>) {
  const a = isin(), c = isin();
  await ingest(scope, "traderepublic", {
    accounts: [account("a", "Bank A")], holdings: [], warnings: [],
    transactions: [
      trade("a1", "a", `${YEAR - 1}-03-01`, a, 10, -1000),
      trade("a2", "a", `${YEAR}-04-01`, a, -10, 400),
    ],
  });
  await ingest(scope, "degiro", {
    accounts: [account("c", "Broker C")], holdings: [], warnings: [],
    transactions: [
      trade("c1", "c", `${YEAR - 1}-03-01`, c, 10, -500),
      trade("c2", "c", `${YEAR}-04-01`, c, -10, 900),
    ],
  });
}

test("a German reader's loss and gains reach the findings, dated, and as attention rather than money", async () => {
  const scope = await reader("DE");
  await lossAndGain(scope);
  const found = await taxYearEndSignals(scope, ASOF);
  const loss = found.find((s) => s.id.startsWith("tax-loss-certificate-"));
  assert.ok(loss, "the loss certificate finding is raised");
  assert.equal(loss.domain, "tax");
  assert.match(loss.detail, new RegExp(`${YEAR}-12-15`));
  assert.match(loss.detail, /€600/);
  assert.equal(loss.annualValue, undefined);
  assert.ok(loss.basedOn.includes("§43a Abs. 3 Satz 4-5 EStG"));
  assert.equal(loss.href, `/tax/${YEAR}`);

  /* And the day after its date it is gone. */
  assert.deepEqual((await taxYearEndSignals(scope, `${YEAR}-12-16`)).filter((s) => s.id.startsWith("tax-loss")), []);
});

test("the findings reach computeSignals' attention list and never the headline total", async () => {
  /* computeSignals reads the real clock, so what is asserted is the side of the
     report, whichever findings the date happens to allow. */
  const scope = await reader("DE");
  await lossAndGain(scope);
  const report = await computeSignals(scope);
  assert.equal(report.worthMoney.filter((s) => s.domain === "tax" && s.id.startsWith("tax-")).length, 0);
  for (const s of report.worthAttention.filter((x) => x.id.startsWith("tax-loss") || x.id.startsWith("tax-crypto") || x.id === "tax-allowance-split")) {
    assert.equal(s.annualValue, undefined);
  }
});

test("a coin lot's one-year mark is read from the lots through the store", async () => {
  const scope = await reader("DE");
  await ingest(scope, "degiro", {
    accounts: [account("w", "Wallet")], holdings: [], warnings: [],
    transactions: [trade("w1", "w", `${YEAR - 1}-12-20`, "coin:BTC", 0.5, -10_000)],
  });
  const found = (await taxYearEndSignals(scope, ASOF)).filter((s) => s.id.startsWith("tax-crypto-one-year-"));
  assert.equal(found.length, 1);
  assert.match(found[0]!.title, new RegExp(`${YEAR}-12-21`));
  assert.match(found[0]!.detail, /0\.5 BTC/);
  assert.deepEqual(await taxYearEndSignals(scope, `${YEAR}-12-21`), []);
});

test("A COIN IN TWO WALLETS: the lots left are the pack's per-wallet ones, not the portfolio's", async () => {
  /* Wallet B bought on 10 December, wallet A on 20 December, and A sold its own.
     Matched per wallet (the BMF letter's order, #49), B's lot is what is left and
     its mark is 11 December. One queue across wallets would have sold B's older
     lot and announced A's mark on the 21st, for a lot that is gone. */
  const scope = await reader("DE");
  await ingest(scope, "degiro", {
    accounts: [account("wa", "Wallet A"), account("wb", "Wallet B")], holdings: [], warnings: [],
    transactions: [
      trade("b1", "wb", `${YEAR - 1}-12-10`, "coin:BTC", 0.5, -10_000),
      trade("a1", "wa", `${YEAR - 1}-12-20`, "coin:BTC", 0.5, -10_000),
      trade("a2", "wa", `${YEAR}-06-01`, "coin:BTC", -0.5, 12_000),
    ],
  });
  const found = (await taxYearEndSignals(scope, ASOF)).filter((s) => s.id.startsWith("tax-crypto-one-year-"));
  assert.equal(found.length, 1);
  assert.match(found[0]!.title, new RegExp(`${YEAR}-12-11`));
  assert.match(found[0]!.detail, new RegExp(`acquired ${YEAR - 1}-12-10 `));
});

test("A RESIDENCE WITHOUT FORMS PRODUCES NO TAX FINDINGS, and neither does none at all", async () => {
  for (const residence of ["GB", null]) {
    const scope = await reader(residence);
    await lossAndGain(scope);
    assert.deepEqual(await taxYearEndSignals(scope, ASOF), [], `residence ${residence}`);
  }
});

test("a year marked as a change of residence produces none", async () => {
  const scope = await reader("DE");
  await lossAndGain(scope);
  await scope.store.tax.setResidence({ year: YEAR, country: "DE", changedResidence: true });
  assert.deepEqual(await taxYearEndSignals(scope, ASOF), []);
});

test("another reader's accounts raise nothing", async () => {
  const mine = await reader("DE");
  await lossAndGain(mine);
  const other = await reader("DE");
  assert.deepEqual(await taxYearEndSignals(other, ASOF), []);
});
