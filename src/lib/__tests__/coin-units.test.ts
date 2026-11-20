import assert from "node:assert/strict";
import { test } from "node:test";
import { coinUnits, COIN_DUST } from "@/lib/format";

/* ---------------------------------------------------------------------------
   A quantity of coin, written so it is still the quantity.

   THE FAILURE IS A ZERO THAT IS NOT A ZERO. Every other quantity in this app is
   a share count, and shares are whole or nearly so — the positions table rounds
   at four decimals and has never lost anything. A coin is not that: a typical
   holding is 0.00456422 BTC, which four decimals turns into 0.0046 and a
   smaller one turns into 0. A position rendered as nothing, on the one screen
   whose job is to say what is held, is the plainest version of the wrong number
   this app exists to avoid.

   AND THE OPPOSITE, WHICH IS ONLY UGLY. Eight decimals on five million SHIB is
   a column of noise. So the precision follows the magnitude rather than being
   one constant that has to be wrong at one end.

   Below the smallest unit worth naming the app says so rather than rounding.
   "<0.00000001" is a true statement about a holding; "0" is a false one.
--------------------------------------------------------------------------- */

test("A FRACTION OF A COIN SURVIVES INTACT", () => {
  // A real position, to the digit the export gave.
  assert.equal(coinUnits(0.00456422), "0.00456422");
});

test("A HOLDING SMALLER THAN THE DISPLAY CAN SHOW SAYS SO RATHER THAN READING AS ZERO", () => {
  assert.equal(coinUnits(COIN_DUST / 2), "<0.00000001");
  // The boundary itself is representable, so it is shown rather than hedged.
  assert.equal(coinUnits(COIN_DUST), "0.00000001");
});

test("THE INEQUALITY TURNS ROUND BELOW ZERO", () => {
  /* −5e-9 is GREATER than −1e-8, so "−<0.00000001" states the opposite of the
     truth about it. The first draft of this wrote exactly that. */
  assert.equal(coinUnits(-COIN_DUST / 2), ">−0.00000001");
  assert.equal(coinUnits(-COIN_DUST), "-0.00000001");
});

test("NOTHING HELD IS ZERO, and that is the only zero", () => {
  assert.equal(coinUnits(0), "0");
});

test("a large quantity is not a column of noise", () => {
  /* Meme coins trade in millions of units. Eight decimals on five million of
     them is twelve characters of nothing, and the digits that matter are the
     ones on the left. */
  assert.equal(coinUnits(5_000_000), "5,000,000");
  assert.equal(coinUnits(1234.5678), "1,234.57");
});

test("trailing zeros are not precision", () => {
  assert.equal(coinUnits(0.5), "0.5");
  assert.equal(coinUnits(2), "2");
});

test("NO QUANTITY THAT IS NOT ZERO EVER RENDERS AS ZERO", () => {
  /* The property behind every case above, swept rather than sampled — this is
     the one thing the view cannot be allowed to do, at any magnitude. */
  for (let e = 0; e <= 24; e++) {
    for (const m of [1, 3.7, 9.99]) {
      const n = m / 10 ** e;
      const out = coinUnits(n);
      assert.notEqual(out, "0", `${n} rendered as zero`);
      assert.ok(!/^0(\.0+)?$/.test(out), `${n} rendered as ${out}, which reads as zero`);
    }
  }
});

test("a quantity is never rendered with a currency symbol", () => {
  // A coin count is not money. Reading BTC as euros is a different number by
  // five orders of magnitude and looks entirely ordinary.
  assert.ok(!/[€$£]/.test(coinUnits(1.5)));
});
