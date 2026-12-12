import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { globalScope, scopeFor } from "@/lib/scope";
import { listSecurities, readerHolds, readerSecurities, syncSecurities } from "@/lib/prices/sync";
import { providerIdFor } from "@/lib/prices/routing";
import { investmentFacts } from "@/lib/tax/investment-facts";
import { getJurisdiction } from "@/lib/tax/registry";
import { ingest } from "@/lib/sources/importer";
import { getSecurities } from "@/services/prices";
import { sessionContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   One reader's import cannot rewrite a shared Security for another reader.

   `securities` is one row per instrument, shared so a price is fetched once
   (ADR-0041). It used to take the NAME and the ASSET CLASS of whichever reader
   synced last: the upsert set `name = excluded.name` and coalesced the class
   incoming-over-stored. So reader B importing an ISIN reader A holds, under a
   name and a class of B's choosing, relabelled A's instrument, flipped A's tax
   treatment between fund, share and coin, and — because `assetClass` routes
   pricing — could send A's position to the crypto exchange. Nothing on A's
   screen said another reader had been involved.

   TWO SCOPES, EACH A FRESH USER, AND AN ISIN NO OTHER FILE TOUCHES: the
   `securities` table is global to the shared test database, so a fixed id is a
   row whichever sibling ran last owns.
--------------------------------------------------------------------------- */

const tag = randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
/** Twelve characters, two letters first: the shape `syncSecurities` reads as an ISIN. */
const isinFor = (n: number) => `XS${tag}${String(n).padStart(2, "0")}`;

/** A reader holding one position, imported under the name and class they give it. */
async function reader(holding: { isin: string; name: string; assetClass: string | null }) {
  const id = randomUUID();
  const scope = scopeFor(id);
  await scope.store.users.ensure({ email: `shared-sec-${id}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "Depot", institution: "test", kind: "brokerage", currency: "EUR",
  });
  await scope.store.holdings.replace([account.id], [{
    accountId: account.id, name: holding.name, isin: holding.isin,
    assetClass: holding.assetClass, value: 1000, shares: 10, costBasis: 1000,
  }]);
  return scope;
}

test("ANOTHER READER'S IMPORT LEAVES THIS READER'S NAME AND CLASS AS THEY IMPORTED THEM", async () => {
  const isin = isinFor(1);
  const a = await reader({ isin, name: "World Equity ETF", assetClass: "etf" });
  await syncSecurities(a);

  /* B files the same ISIN under a name and a class of B's choosing. `crypto`
     is the class that matters: it is the one that reroutes pricing. */
  const b = await reader({ isin, name: "Relabelled by somebody else", assetClass: "crypto" });
  await syncSecurities(b);

  const mine = (await listSecurities(a)).find((s) => s.id === isin);
  assert.ok(mine, "A's own instrument is in A's list");
  assert.equal(mine.name, "World Equity ETF", "B's import renamed A's instrument");
  assert.equal(mine.readerClass, "etf", "B's import reclassified A's instrument");

  /* And B sees what B imported: the label is per reader, not first-come. */
  const theirs = (await listSecurities(b)).find((s) => s.id === isin);
  assert.equal(theirs?.name, "Relabelled by somebody else");
  assert.equal(theirs?.readerClass, "crypto");
});

test("PRICING ROUTES THE SAME WAY AFTER ANOTHER READER'S IMPORT", async () => {
  const isin = isinFor(2);
  const a = await reader({ isin, name: "Bond fund", assetClass: "bond" });
  await syncSecurities(a);
  const before = await globalScope().shared.securities.find(isin);
  assert.equal(providerIdFor(before!), undefined, "a bond goes to the securities provider");

  const b = await reader({ isin, name: "Bond fund", assetClass: "crypto" });
  await syncSecurities(b);
  const after = await globalScope().shared.securities.find(isin);
  assert.equal(after?.assetClass, "bond", "the shared row's class moved under another reader's import");
  assert.equal(providerIdFor(after!), undefined,
    "another reader's import rerouted this instrument to the crypto exchange");
});

test("A READER'S OWN CLASS NEVER ROUTES PRICING, even read straight off their securities", async () => {
  /* `ReaderSecurity.assetClass` used to be the READER'S class and a sibling field held the shared
     one, so `providerIdFor(readerSecurity)` routed on whichever the author remembered. The reader's
     class is `readerClass` now, and `assetClass` is the row that routes. */
  const isin = isinFor(6);
  const a = await reader({ isin, name: "Bond fund", assetClass: "bond" });
  await syncSecurities(a);
  const b = await reader({ isin, name: "Bond fund", assetClass: "crypto" });
  await syncSecurities(b);

  const sec = (await readerSecurities(b)).find((s) => s.id === isin);
  assert.equal(sec?.readerClass, "crypto", "B's own class is what B filed");
  assert.equal(providerIdFor(sec!), undefined, "B's coin label sent a bond to the crypto exchange");
});

test("PASSING THE READER'S SIDE DOWN SKIPS ITS THREE READS", async () => {
  const isin = isinFor(7);
  const a = await reader({ isin, name: "Fund", assetClass: "etf" });
  await syncSecurities(a);
  const holds = await readerHolds(a);

  /* A scope whose three reader-side reads are counted. Proxies, because the store hands out its
     repositories itself and replacing a method on one object would count nothing. */
  let reads = 0;
  const counting = (repo: object, method: string) => new Proxy(repo, {
    get: (t, k, r) => {
      const v = Reflect.get(t, k, r);
      return k === method && typeof v === "function" ? (...args: unknown[]) => { reads++; return v.apply(t, args); } : v;
    },
  });
  const counted = {
    ...a,
    store: new Proxy(a.store, {
      get: (t, k, r) => {
        const v = Reflect.get(t, k, r);
        if (k === "holdings") return counting(v, "list");
        if (k === "securityLabels") return counting(v, "list");
        if (k === "reports") return counting(v, "tradedSecurities");
        return v;
      },
    }),
  };

  await readerSecurities(counted, holds);
  assert.equal(reads, 0, "the reader's side was read again");
  await readerSecurities(counted);
  assert.equal(reads, 3, `without it, the three reads happen (saw ${reads})`);
});

test("ANOTHER READER WHO FILED THE ISIN FIRST, AS A COIN, DOES NOT MOVE THIS READER'S FUND ONTO THE CRYPTO LEDGER", async () => {
  /* THE ORDER IS THE POINT. First-known-wins on the shared row stops a LATER
     import; it cannot stop one that came first. So the tax read must take the
     reader's own class, and decide `coin` from nothing shared. */
  const isin = isinFor(3);
  const b = await reader({ isin, name: "Bitcoin, allegedly", assetClass: "crypto" });
  await syncSecurities(b);
  const a = await reader({ isin, name: "Equity ETF", assetClass: "etf" });
  await syncSecurities(a);

  const de = getJurisdiction("DE");
  const facts = await investmentFacts(a, { code: de.code, currency: de.currency, forms: de.forms! });
  const mine = facts.securities.get(isin);
  assert.ok(mine, "A's fund is among A's tax facts");
  assert.equal(mine.coin, false, "another reader's class put A's fund on the crypto ledger");
  assert.equal(mine.assetClass, "etf");
  assert.equal(mine.name, "Equity ETF");
});

test("A POSITION REBUILT FROM TRADES IS NOT NAMED OR CLASSED BY ANOTHER READER'S IMPORT", async () => {
  /* The importer names a position it rebuilds from trades by whoever knows a
     name. It asked the SHARED row too, so a reader whose file carries trades
     and no holdings took another reader's name and class for their own
     position — and then filed that class as their own. */
  const isin = isinFor(4);
  const b = await reader({ isin, name: "Somebody else's label", assetClass: "crypto" });
  await syncSecurities(b);

  const id = randomUUID();
  const a = scopeFor(id);
  await a.store.users.ensure({ email: `shared-sec-${id}@example.invalid` });
  await ingest(a, "traderepublic", {
    accounts: [{ externalId: "depot", name: "Depot", kind: "brokerage", currency: "EUR", iban: null }],
    transactions: [{
      externalId: `buy-${tag}`, accountExternalId: "depot", date: "2024-03-15", amount: -1000,
      currency: "EUR", description: `BUY ${isin}`, counterparty: isin, counterpartyIban: null,
      securityIsin: isin, quantity: 10, pricePerShare: 100,
    }],
    holdings: [],
    warnings: [],
  });

  const held = (await a.store.holdings.list()).find((h) => h.isin === isin);
  assert.ok(held, "the trade rebuilt a position");
  assert.notEqual(held.name, "Somebody else's label", "another reader named this reader's position");
  assert.notEqual(held.assetClass, "crypto", "another reader classed this reader's position");
});

test("A READER WHOSE IMPORT DISAGREES WITH HOW THE INSTRUMENT IS PRICED IS TOLD, NOT OVERRULED", async () => {
  /* Two readers, two classes, one listing. Resolving it silently either way
     hides that the inputs disagree; the reader whose class did not route the
     price is the one who can tell which is right. */
  const isin = isinFor(5);
  const a = await reader({ isin, name: "Gold ETC", assetClass: "etf" });
  await syncSecurities(a);
  const b = await reader({ isin, name: "Gold ETC", assetClass: "commodity" });
  await syncSecurities(b);

  const { securities } = await getSecurities(sessionContext(b), undefined);
  const row = securities.find((s) => s.id === isin);
  assert.deepEqual(row?.classConflict, { mine: "commodity", routed: "etf" },
    "B's import and the routed class disagree, and B's settings said nothing");

  const agrees = (await getSecurities(sessionContext(a), undefined)).securities.find((s) => s.id === isin);
  assert.equal(agrees?.classConflict, null, "the reader whose class routes it has nothing to reconcile");
});
