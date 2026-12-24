import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor, type Scope } from "@/lib/scope";
import { analysePerformance } from "@/lib/performance";

/* ---------------------------------------------------------------------------
   What the value curve admits it cannot see.

   The warning this covers is the honest half of a performance chart: returns
   are reconstructed from trades, so a position the trade history cannot rebuild
   is genuinely absent from every figure on the screen, and a curve labelled
   "your portfolio" that quietly covers eighty per cent of it is a more
   convincing lie than no curve at all.

   WHICH MAKES A FALSE ALARM EXPENSIVE IN THE SAME CURRENCY. The rule read
   "an account with holdings and no trades", and that stopped being the same
   question the moment a coin existed: the crypto import deliberately attaches a
   purchase to the BANK transaction that already represents it — one debit, one
   transaction — while the position itself sits on a custody account. So the
   trade and the holding are on different accounts by design, the coin is in the
   curve, and the screen said it was in none of it.

   The question the curve actually asks is per SECURITY, because that is what
   `shares` is keyed on: can the trades rebuild the quantity that is held? Found
   by driving the crypto pricing ticket against the real database, which is the
   only place the two accounts differ.
--------------------------------------------------------------------------- */

/* A FRESH USER ID PER TEST, RATHER THAN A DELETE LOOP BEFORE EACH ONE. khipu-private#149
   moved this file off `scope.db`, and the `DELETE FROM … WHERE user_id = ?`
   fixture it carried had no port equivalent worth inventing — `property-
   claiming.test.ts` settled the same question first: an id nothing has used
   yet needs no reset, and the counter below is cheaper than a delete either
   adapter would have to answer for a test only. */
let users = 0;
async function freshScope(): Promise<{ scope: Scope; userId: string }> {
  const id = `00000000-0000-4000-8002-${String(++users).padStart(12, "0")}`;
  const scope = scopeFor(id);
  await scope.store.users.ensure({ email: `curve-${users}@example.invalid` });
  return { scope, userId: id };
}

async function account(scope: Scope, sourceKey: string, kind: string): Promise<string> {
  return (await scope.store.accounts.create({
    sourceKey, name: sourceKey, kind, currency: "EUR",
  })).id;
}

/** A purchase the curve can read: a security, a signed quantity, an amount. */
async function trade(
  scope: Scope, accountId: string, securityId: string, qty: number,
): Promise<void> {
  await scope.store.transactions.create({
    accountId, date: "2025-10-09", amount: -800, currency: "EUR",
    description: `Bought ${securityId}`, externalId: `${accountId}-${securityId}`,
    securityId, quantity: qty, pricePerShare: 800 / qty,
  });
}

/* Matched on the claim rather than on the whole sentence, and the mutation
   sweep is what proves the match is not vacuous: revert the rule and the first
   test below must go red. A helper that silently finds nothing is how a test
   for an absent warning passes for the wrong reason. */
const uncoveredWarning = async (scope: ReturnType<typeof scopeFor>) =>
  (await analysePerformance(scope))?.warnings.find((w) => w.includes("absent from the curve"));

test("A POSITION WHOSE TRADES SIT ON ANOTHER ACCOUNT IS NOT ABSENT FROM THE CURVE", async () => {
  /* Exactly the shape the crypto import leaves behind, and the reason it leaves
     it: the euros are already in the bank feed, so the export enriches that
     debit rather than writing a second one. Holding on custody, trade on the
     bank. The curve keys shares by SECURITY, so it has the coin — and telling
     the reader their coin is excluded from every return figure is a wrong
     statement about a number that is right. */
  const { scope } = await freshScope();
  const bank = await account(scope, "bank", "checking");
  const custody = await account(scope, "custody", "custody");
  await trade(scope, bank, "coin:BTC", 0.5);
  await scope.store.holdings.replace([custody], [{
    accountId: custody, name: "BTC", isin: null,
    assetClass: "crypto", symbolHint: "BTC", value: 800, costBasis: 800, shares: 0.5,
  }]);

  assert.equal((await uncoveredWarning(scope)), undefined);
});

test("A POSITION NO TRADE REBUILDS IS STILL DECLARED MISSING", async () => {
  /* The alarm this rule exists for, and it must survive the fix above. A broker
     CSV that gives today's positions and no history contributes to the
     portfolio total and to nothing on this chart. */
  const { scope } = await freshScope();
  const bank = await account(scope, "bank", "checking");
  const broker = await account(scope, "broker-no-history", "brokerage");
  await trade(scope, bank, "coin:BTC", 0.5);
  await scope.store.holdings.replace([broker], [{
    accountId: broker, name: "A fund", isin: "IE00B4L5Y983",
    value: 5000, costBasis: 5000, shares: 40,
  }]);

  const w = (await uncoveredWarning(scope));
  assert.ok(w, "a position with no trade history was not declared missing");
  assert.match(w, /broker-no-history/, "the account was named by its id rather than its name");
});

test("A POSITION WITH NO SHARE COUNT IS STILL DECLARED MISSING", async () => {
  /* `holdings.shares` is nullable and importers leave it null — a broker that
     gives a valuation and no quantity. There is then nothing to compare against
     the trade history, and "cannot compare" must not become "covered": the
     position is in the portfolio total and in none of the return figures, which
     is exactly the case the warning exists for. Comparing quantities is only
     available where a quantity exists; where it does not, whether the account
     supplied any trades at all is the honest question. */
  const { scope } = await freshScope();
  const broker = await account(scope, "broker-no-quantities", "brokerage");
  const bank = await account(scope, "bank", "checking");
  await trade(scope, bank, "coin:BTC", 0.5);
  await scope.store.holdings.replace([broker], [{
    accountId: broker, name: "An old fund", isin: "IE00B4L5Y983",
    value: 5000, costBasis: 5000, shares: null,
  }]);

  assert.match((await uncoveredWarning(scope)) ?? "", /broker-no-quantities/);
});

test("A POSITION HELD IN GREATER SIZE THAN THE TRADES REBUILD IS DECLARED MISSING", async () => {
  /* The case an account-level rule cannot see at all: the same instrument at
     two brokers, one of which supplied trades. The curve reconstructs one
     broker's shares and values only those, so the chart is short by the other
     holding — and the account-level test passes, because both accounts have
     trades somewhere. */
  const { scope } = await freshScope();
  const a = await account(scope, "broker-with-history", "brokerage");
  const b = await account(scope, "broker-positions-only", "brokerage");
  await trade(scope, a, "IE00B4L5Y983", 40);
  for (const [acct, shares] of [[a, 40], [b, 60]] as const) {
    await scope.store.holdings.replace([acct], [{
      accountId: acct, name: "A fund", isin: "IE00B4L5Y983",
      value: shares * 100, costBasis: shares * 100, shares,
    }]);
  }

  /* PARTLY PRESENT, NOT ABSENT: 40 of the 100 shares are rebuilt, so the curve
     holds that part. The warning that says "absent" is for what no trade rebuilds. */
  const warnings = (await analysePerformance(scope))!.warnings;
  assert.match(warnings.find((w) => w.includes("partly present")) ?? "", /broker-positions-only/);
  assert.equal(await uncoveredWarning(scope), undefined);
});
