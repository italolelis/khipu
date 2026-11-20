import assert from "node:assert/strict";
import { test } from "node:test";
import type { StoredStateProvision } from "@/domain/state-provisions";
import { stateIncomeFrom } from "@/lib/goals/state-income";
import { fxRatesFrom } from "@/lib/money/currency";

/* ---------------------------------------------------------------------------
   State provision in another currency (khipu-private#63, khipu-private#66): converted at the LATEST rate
   on or before the day asked, and absent (null, named) when there is none.
   Rates are units of the quote per 1 EUR, so 1.25 USD per EUR makes 1 250 USD
   worth 1 000 EUR.
--------------------------------------------------------------------------- */

const row = (over: Partial<StoredStateProvision>): StoredStateProvision => ({
  id: "s", userId: "u", name: "State", amount: 1_000, period: "year", startsOn: "2050-01-01",
  currency: "EUR", ...over,
} as StoredStateProvision);

const rates = fxRatesFrom([
  { quote: "USD", date: "2026-01-01", rate: 2 },
  { quote: "USD", date: "2026-10-01", rate: 1.25 },
]);

test("another currency is converted at the latest rate on or before the day, not an older one", () => {
  const r = stateIncomeFrom([row({ currency: "USD", amount: 1_250 })], "EUR", { rates, on: "2026-10-10" });
  assert.equal(r.items[0]!.perYearBase, 1_000);
  assert.equal(r.perYear, 1_000);
  assert.deepEqual(r.excluded, []);
});

test("a monthly amount is annualised before it is converted", () => {
  const r = stateIncomeFrom([row({ currency: "USD", amount: 125, period: "month" })], "EUR", { rates, on: "2026-10-10" });
  assert.equal(r.items[0]!.perYear, 1_500);
  assert.equal(r.items[0]!.perYearBase, 1_200);
});

test("with no rate the entitlement has no base figure, is named, and is out of the total", () => {
  const r = stateIncomeFrom(
    [row({ id: "a", currency: "BRL" }), row({ id: "b", name: "Home", amount: 500 })],
    "EUR", { rates, on: "2026-10-10" },
  );
  assert.equal(r.items.find((i) => i.id === "a")!.perYearBase, null);
  assert.equal(r.perYear, 500);
  assert.deepEqual(r.excluded.map((e) => e.id), ["a"]);
  assert.match(r.excluded[0]!.reason, /BRL/);
});

test("without a rate table another currency has no figure rather than a 1:1 one", () => {
  const r = stateIncomeFrom([row({ currency: "USD" })], "EUR");
  assert.equal(r.items[0]!.perYearBase, null);
  assert.equal(r.perYear, 0);
});
