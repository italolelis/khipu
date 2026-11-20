import assert from "node:assert/strict";
import { test } from "node:test";
import { looksMultipliedOut, valuationFromRate } from "@/lib/ai/valuation-rate";
import { validateValuation } from "@/lib/ai/validate";

/* ---------------------------------------------------------------------------
   A per-square-metre rate, multiplied by the app rather than by the model.

   FOUND BY THE FIRST LIVE CALL, which is what live calls are for. The system
   prompt says in capitals not to compute a per-square-metre figure or multiply
   anything out, because "Arithmetic is never done by a model" is one of this
   project's non-negotiables. Every figure the model returned was an exact area
   multiplication anyway, and it narrated the multiplication in its own basis.

   WORSE, AND THE REASON THIS IS A FIX RATHER THAN A NOTE: the central estimate
   and the low end used rates the basis quotes, and the high end used a rate the
   basis never mentions. So the reader was shown a range whose upper bound could
   not be traced to the prose meant to justify it — the app's first rule failing
   on the screen built to uphold it.

   AN INSTRUCTION THE MODEL IGNORES IS NOT A CONTROL. So the shape changes: the
   model is asked for the RATE it read, the app multiplies by an area it already
   knows, and every figure on screen is then arithmetic this codebase did over a
   number the model reported. Tested against literal rates, no network.
--------------------------------------------------------------------------- */

test("A RATE AND AN AREA BECOME A VALUE, and the app does the multiplying", () => {
  const v = valuationFromRate({ ratePerSqm: 2_000, areaSqm: 50 });
  assert.equal(v?.value, 100_000);
});

test("the rate's own range becomes the value's range", () => {
  const v = valuationFromRate({
    ratePerSqm: 2_000, ratePerSqmLow: 1_500, ratePerSqmHigh: 2_500, areaSqm: 50,
  })!;
  assert.equal(v.value, 100_000);
  assert.equal(v.low, 75_000);
  assert.equal(v.high, 125_000);
});

test("NO AREA MEANS NO VALUE, because the multiplication is the whole point", () => {
  /* A property with no floor area recorded cannot be valued from a rate, and
     the honest output is nothing — not the rate presented as a price, which
     would be wrong by two orders of magnitude and look like a bargain. */
  assert.equal(valuationFromRate({ ratePerSqm: 2_000, areaSqm: null }), null);
  assert.equal(valuationFromRate({ ratePerSqm: 2_000, areaSqm: 0 }), null);
});

test("no rate means nothing, rather than a zero", () => {
  assert.equal(valuationFromRate({ ratePerSqm: null, areaSqm: 50 }), null);
});

test("A RATE THAT IS NOT A NUMBER PRODUCES NOTHING", () => {
  // `NaN` and `Infinity` reaching a screen are bugs the suite asserts against.
  for (const bad of [NaN, Infinity, -Infinity, -100, 0]) {
    assert.equal(valuationFromRate({ ratePerSqm: bad, areaSqm: 50 }), null, `rate ${bad}`);
  }
});

test("a range end that is missing stays missing rather than defaulting to the value", () => {
  /* A range whose ends equal its centre is not a range, and reporting one would
     claim a precision the source never offered. */
  const v = valuationFromRate({ ratePerSqm: 2_000, ratePerSqmLow: 1_500, areaSqm: 50 })!;
  assert.equal(v.low, 75_000);
  assert.equal(v.high, null);
});

test("A RANGE THAT EXCLUDES ITS OWN CENTRE IS DROPPED, not silently reordered", () => {
  /* The model reporting a low above its own central rate is a contradiction in
     the reply, and swapping them invents an answer it did not give. The centre
     survives because it is the figure with a source; the bound goes, and says so. */
  const v = valuationFromRate({
    ratePerSqm: 2_000, ratePerSqmLow: 2_500, ratePerSqmHigh: 3_000, areaSqm: 50,
  })!;
  assert.equal(v.value, 100_000);
  assert.equal(v.low, null);
  assert.equal(v.high, 150_000);
  assert.ok(v.dropped.some((d) => /low/i.test(d)), `dropped: ${v.dropped.join("; ")}`);
});

test("the arithmetic is rounded to whole currency, because a home is not priced in cents", () => {
  /* ROUNDED, NOT TRUNCATED, and the numbers are chosen so the two differ — the
     first version asserted `Math.round(rate * area)` against the implementation's
     own expression on inputs where floor and round agree, so it restated the code
     and could not fail. 2,000.005 x 70 is 140,000.35, which rounds DOWN. */
  const v = valuationFromRate({ ratePerSqm: 2_000.006, areaSqm: 70 })!;
  assert.equal(v.value, 140_000, "140,000.42 should round to 140,000");
  assert.ok(Number.isInteger(v.value));

  const up = valuationFromRate({ ratePerSqm: 2_000.01, areaSqm: 70 })!;
  assert.equal(up.value, 140_001, "140,000.70 should round to 140,001");
});

test("EVERY FIGURE IT RETURNS TRACES TO THE RATE IT WAS GIVEN", () => {
  /* The property the whole fix exists for. Divide any figure back by the area and
     the rate must be one the model actually reported — which is precisely what
     the old shape could not promise, because the model chose the money and the
     rates only ever appeared in prose. */
  const rates = { ratePerSqm: 2_000, ratePerSqmLow: 1_700, ratePerSqmHigh: 2_600 };
  const area = 70;
  const v = valuationFromRate({ ...rates, areaSqm: area })!;
  assert.equal(Math.round(v.value / area), rates.ratePerSqm);
  assert.equal(Math.round(v.low! / area), rates.ratePerSqmLow);
  assert.equal(Math.round(v.high! / area), rates.ratePerSqmHigh);
  assert.deepEqual(v.dropped, []);
});

test("THE SHAPE OF THE REPLY THAT PROMPTED THIS HAS ITS CONTRADICTION CAUGHT", () => {
  /* The live call quoted a central rate ABOVE the top of the range it cited in
     the same sentence. Under the old shape that inconsistency was invisible: the
     model returned a high figure derived from a fourth rate it never mentioned,
     and nothing could tell. Here the centre survives — it has a source — the
     impossible bound is refused, and the refusal is reported.

     Which is the point. The fix does not make the model coherent; it makes an
     incoherent reply visible instead of letting it invent its way out. */
  const v = valuationFromRate({
    ratePerSqm: 2_800, ratePerSqmLow: 1_700, ratePerSqmHigh: 2_600, areaSqm: 70,
  })!;
  assert.equal(v.value, 196_000);
  assert.equal(v.low, 119_000);
  assert.equal(v.high, null, "an upper bound below the centre was accepted");
  assert.ok(v.dropped.some((d) => /high/i.test(d)));
});

test("A TOTAL PUT IN THE RATE FIELD IS REFUSED, not multiplied by the area", () => {
  /* `MAX_VALUE` in the validator stopped being the effective guard the moment the
     value became a multiplication: a total reported as a rate comes back under a
     billion and looks entirely plausible. Residential rates are four figures. */
  assert.equal(valuationFromRate({ ratePerSqm: 250_000, areaSqm: 70 }), null);
  // And a real rate at the top of a plausible range still works.
  assert.ok(valuationFromRate({ ratePerSqm: 20_000, areaSqm: 70 })?.value);
});

test("A VALUE THE MODEL MULTIPLIED OUT ITSELF IS DETECTED", () => {
  /* THE PATH BACK TO THE ORIGINAL DEFECT. The floor area is in the prompt and has
     to be — "a 70 m² flat in a mid-sized German city" is how a model finds a comparable at all — so
     nothing stops it multiplying into `value` except the instruction telling it
     not to, and this file exists because that instruction did not work. A stated
     total essentially never divides by this property's area to a round rate; a
     multiplication always does. */
  assert.equal(looksMultipliedOut(140_000, 70), 2_000);
  assert.equal(looksMultipliedOut(196_000, 70), 2_800);
  // A total that is genuinely somebody else's asking price does not divide out.
  assert.equal(looksMultipliedOut(197_450, 70), null);
  // And with nothing to divide by there is nothing to detect.
  assert.equal(looksMultipliedOut(140_000, null), null);
  assert.equal(looksMultipliedOut(null, 70), null);
});

test("THE VALIDATOR KEEPS THE REASONS IT WAS HANDED", () => {
  /* `validateValuation` started its `dropped` list empty, which threw away
     anything the caller had already refused — and the rate multiplication is a
     caller that refuses things. A validator that discards the reasons it was
     given turns a reported gap into a silent one, which is the failure mode this
     whole area exists to avoid. */
  const out = validateValuation(
    {
      value: 100_000, low: null, high: null, asOf: "2026-01-01",
      confidence: "medium", basis: "a source that says something",
      url: null, dropped: ["the high end was refused upstream"],
    },
    "2026-08-03",
  );
  assert.ok(
    out.dropped.some((d) => /refused upstream/.test(d)),
    `the caller's refusal was discarded: ${JSON.stringify(out.dropped)}`,
  );
});
