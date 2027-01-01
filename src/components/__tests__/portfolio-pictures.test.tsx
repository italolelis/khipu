import assert from "node:assert/strict";
import { test } from "node:test";
import { mockNavigation, render, text } from "@/views/__tests__/render";
import type { ValueCurve as Curve } from "@/lib/value-curve";

mockNavigation("/portfolio");

const { ValueCurve } = await import("@/components/portfolio/ValueCurve");
const { shortNames } = await import("@/components/portfolio/Allocation");

/* ---------------------------------------------------------------------------
   The line under the portfolio's figure, and what it says when the two disagree. The line is
   rebuilt from trades and the figure is what the brokers hold, so they are different sums;
   a chart that ends elsewhere and does not say why makes one of them look wrong.
--------------------------------------------------------------------------- */

const curve = (over: Partial<Curve> = {}): Curve => ({
  total: 1_000, leavesOut: [],
  points: [{ date: "2026-01-01", value: 500, invested: 480 }, { date: "2026-02-01", value: 1_000, invested: 800 }],
  ...over,
});
const draw = (c: Curve | null) => text(render(<ValueCurve curve={c} currency="EUR" />));

test("A LINE THAT ENDS ON THE FIGURE SAYS NOTHING MORE, and names both lines with their amounts", () => {
  const read = draw(curve());
  assert.match(read, /Worth €1,000/);
  assert.match(read, /Paid in €800/);
  assert.doesNotMatch(read, /rebuilt from trades/);
});

test("ONE THAT ENDS SHORT SAYS WHERE AND WHAT IT LEAVES OUT, by name", () => {
  const read = draw(curve({ total: 1_500, leavesOut: ["Depot", "Pension fund", "Old broker"] }));
  assert.match(read, /ends at €1,000/);
  assert.match(read, /at Depot, Pension fund and Old broker/);
});

test("HALF A PERCENT IS ROUNDING and is not reported as a disagreement", () => {
  assert.doesNotMatch(draw(curve({ total: 1_004 })), /rebuilt from trades/);
});

test("PAID IN IS WITHHELD WITH ITS REASON, and the value line stands", () => {
  const read = draw(curve({ withheld: "One trade is in a currency with no rate." }));
  assert.match(read, /Worth/);
  assert.doesNotMatch(read, /Paid in/);
  assert.match(read, /One trade is in a currency with no rate/);
});

test("NO TRADES IS SAID, not drawn as an empty chart", () => {
  assert.match(draw(null), /rebuilt from trades, and none have been imported/);
});

test("A FUND'S SHORT NAME DROPS THE WRAPPER WORDS, and two share classes keep what tells them apart", () => {
  assert.deepEqual(shortNames(["Vanguard FTSE All-World UCITS ETF (Acc)", "iShares Core MSCI World UCITS ETF"]),
    ["Vanguard FTSE All-World", "iShares Core MSCI World"]);
  assert.deepEqual(shortNames(["Vanguard FTSE All-World UCITS ETF (Acc)", "Vanguard FTSE All-World UCITS ETF (Dist)"]),
    ["Vanguard FTSE All-World (Acc)", "Vanguard FTSE All-World (Dist)"]);
});
