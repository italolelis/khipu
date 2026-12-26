import assert from "node:assert/strict";
import { test } from "node:test";
import { costKindOptions } from "@/lib/property";
import { COST_KINDS, costKind, purposeOf } from "@/lib/property/kinds";

/* ---------------------------------------------------------------------------
   Cost kinds are core: one list, one purpose each, the same in every country.

   What survived of `property-packs.test.ts` when the jurisdiction packs left
   (#177). The packs only ever renamed a line or priced one; what a cost IS —
   whether it reaches the cost base — was always core, and these tests are the
   half of that file that held it.
--------------------------------------------------------------------------- */

test("the cost dropdown is the full list of kinds, each with a name", () => {
  /* With the kinds living on the packs, an unresearched country got an empty
     list and the reader typed the kind by hand — so `kind` drifted into
     "stamp-duty", "stamp duty", "SDLT", and nothing could group or total across
     properties again. */
  const options = costKindOptions();
  assert.equal(options.length, COST_KINDS.length);
  assert.ok(options.every((o) => o.label.length > 0));
  assert.equal(options.find((o) => o.key === "transfer-tax")?.label, "Transfer tax");
});

test("A SERVICE CHARGE IS A RUNNING COST, so it never reaches the cost base", () => {
  /* The failure khipu-private#18 named: `other` is filed as ACQUISITION, so recording a
     monthly condomínio or Hausgeld under it would inflate what the property cost
     a little more every month, for as long as it is owned. */
  assert.equal(purposeOf("service-charge"), "running");
  assert.equal(purposeOf("property-tax"), "running", "still separate, and still public");
  // The trap this guards, stated: the fallback is acquisition on purpose.
  assert.equal(purposeOf("other"), "acquisition");
});

test("whether a cost is capitalised is core", () => {
  /* Registering a lender's charge buys no asset in any legal system. */
  assert.equal(purposeOf("loan-security"), "financing");
  assert.equal(purposeOf("loan-fee"), "financing");
  assert.equal(purposeOf("transfer-tax"), "acquisition");
  assert.equal(purposeOf("notary"), "acquisition");
  for (const o of costKindOptions()) assert.equal(o.purpose, purposeOf(o.key), o.key);
});

test("an unrecognised kind is treated as acquisition, which is the safer wrong answer", () => {
  /* Of the two ways to be wrong: calling a financing cost an acquisition cost
     overstates the asset, while the reverse would drop a real cost out of it
     entirely. Neither is good; one is recoverable by looking at the property. */
  assert.equal(purposeOf("something-nobody-defined"), "acquisition");
  assert.equal(costKind("something-nobody-defined"), undefined);
});
