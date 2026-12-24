import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { globalScope, scopeFor } from "@/lib/scope";
import { listSecurities } from "@/lib/prices/sync";

/* ---------------------------------------------------------------------------
   The settings table's instrument list, and WHICH listing each price came from.

   THE ROW SAID ONE SYMBOL AND PRICED ANOTHER. `listSecurities` rendered
   `override ?? sec.symbol` in the symbol column — the correction, which is the
   whole point of the column being editable — and then read the last close and
   the day count for `sec.symbol`, the global default. So an instrument somebody
   had corrected by hand reported the price history of the listing they had just
   rejected: "no price history" for an instrument being priced daily, or, worse
   and quieter, a London line's pence beside a symbol quoting euros on Xetra.

   IT COULD NOT BE SEEN FROM THE SCREEN. `src/lib/prices/sync.ts` § symbolsFor
   records the same failure one layer down — "the override was written by
   setSymbol, rendered by listSecurities, and then ignored by every consumer
   that actually values a holding" — and this is the last copy of it. Every
   other reader goes through `resolvedSymbols`; this table did its own merge for
   display and not for the read.

   khipu-private#188 IS WHY IT SURFACED NOW. Batching those two reads into one
   `prices.summaries()` call meant naming the symbol set up front, and the set
   has to be the EFFECTIVE symbols — at which point the disagreement has nowhere
   left to hide.

   A USER AND A SYMBOL NO OTHER FILE TOUCHES: `securities` and `prices` are
   global to the shared test database, so a fixed name is a row whichever
   sibling ran last owns.
--------------------------------------------------------------------------- */

const tag = randomUUID().slice(0, 6).toUpperCase();
const SECURITY = `isin:LS${tag}`;
const DEFAULT_SYMBOL = `LSDEF${tag}`;   // the global best-effort resolution
const CORRECTED = `LSFIX${tag}`;        // what this reader says it should be

const scope = scopeFor(randomUUID());
const shared = globalScope().shared;

await scope.store.users.ensure({ name: "Listings", email: `listings-${tag}@example.invalid` });

test("A CORRECTED LISTING IS PRICED ON THE LISTING IT WAS CORRECTED TO", async () => {
  await shared.securities.upsert({
    id: SECURITY, name: `Test fund ${tag}`, isin: `LS${tag}`, assetClass: null,
  });
  /* THE READER'S OWN, through the label their sync would file: the table lists
     only a reader's own instruments, never the whole shared catalogue (ADR-0041). */
  await scope.store.securityLabels.record({ securityId: SECURITY, name: `Test fund ${tag}`, assetClass: null });
  /* THE SYMBOL IS WRITTEN BY `resolve` AND NEVER BY `upsert` — the port refuses
     to let an import touch a listing a human may have corrected. */
  await shared.securities.resolve(SECURITY, {
    symbol: DEFAULT_SYMBOL, currency: "GBp", exchange: "LSE",
    provider: "test", resolvedAt: "2044-01-01",
  });
  /* Both listings carry closes, and they disagree on purpose. If the row read
     the default it would still show a price — a plausible one — which is
     exactly why the old shape survived: the failure looks like data. */
  await shared.prices.record(DEFAULT_SYMBOL, [
    { date: "2044-01-01", close: 900 },
    { date: "2044-01-02", close: 901 },
  ], "GBp");
  await shared.prices.record(CORRECTED, [{ date: "2044-01-02", close: 9.01 }], "EUR");

  const before = (await listSecurities(scope)).find((s) => s.id === SECURITY)!;
  assert.equal(before.symbol, DEFAULT_SYMBOL, "the global resolution is the default");
  assert.equal(before.manualSymbol, false);
  assert.equal(before.lastPrice, 901, "an uncorrected row reads the global listing");
  assert.equal(before.priceDays, 2);

  await scope.store.securityOverrides.set(SECURITY, CORRECTED, "2044-01-03", "yahoo");

  const after = (await listSecurities(scope)).find((s) => s.id === SECURITY)!;
  assert.equal(after.symbol, CORRECTED, "the corrected symbol is what the table prints");
  assert.equal(after.manualSymbol, true);
  assert.equal(after.lastPrice, 9.01,
    "the row printed the corrected symbol and the price of the listing it replaced");
  assert.equal(after.priceDays, 1,
    "the day count came from the rejected listing, so a corrected row looked well covered");
});

test("A SECURITY WITH NO SYMBOL AT ALL IS ABSENT A PRICE, NOT PRICED AT ZERO", async () => {
  /* `summaries` omits a symbol it holds no closes for, and the mapping must not
     turn that into a number. `priceDays` IS zero — that is a count of nothing,
     which `AGENTS.md` § "A FIGURE THAT IS NOT THERE" is explicit is a figure —
     while a close nobody has is undefined and the table says "no price". */
  const unresolved = `isin:LSNONE${tag}`;
  await shared.securities.upsert({
    id: unresolved, name: `Unresolved ${tag}`, isin: `LSNONE${tag}`, assetClass: null,
  });
  await scope.store.securityLabels.record({ securityId: unresolved, name: `Unresolved ${tag}`, assetClass: null });

  const row = (await listSecurities(scope)).find((s) => s.id === unresolved)!;
  assert.equal(row.symbol, null);
  assert.equal(row.lastPrice, undefined);
  assert.equal(row.lastPriceDate, undefined);
  assert.equal(row.priceDays, 0);
});
