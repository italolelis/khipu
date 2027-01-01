import assert from "node:assert/strict";
import { test } from "node:test";
import { render, text } from "@/views/__tests__/render";
import { OwnedBars, type Owned } from "@/components/charts/OwnedBars";

/* ---------------------------------------------------------------------------
   Two bars of one length: what is owned, and whose it is. The cases here are the ones a
   healthy household never shows: an overdrawn account, and owing more than is owned.
--------------------------------------------------------------------------- */

const owned = (over: Partial<Owned> = {}): Owned => ({ cash: 100, investments: 300, property: 600, pension: 0, owed: 400, ...over });
const draw = (over: Partial<Owned> = {}) => render(<OwnedBars owned={owned(over)} currency="EUR" />);
/** The width of each bar, in order, as a percentage of the longer one. */
const widths = (html: string) => [...html.matchAll(/style="width:([\d.]+)%"/g)].map((m) => Number(m[1])).slice(0, 2);

test("BOTH BARS ARE ONE LENGTH, and what is theirs is the total less what is owed", () => {
  const read = text(draw());
  assert.match(read, /What you own €1,000/);
  assert.match(read, /Yours €600/);
  assert.match(read, /Owed €400/);
});

test("AN OVERDRAWN ACCOUNT IS OWED, so the ink half is still the net worth it is labelled with", () => {
  const read = text(draw({ cash: -50 }));
  assert.match(read, /What you own €900/);
  assert.match(read, /Owed €450/);
  assert.match(read, /Yours €450/);
});

test("OWING MORE THAN IS OWNED SAYS SO, and draws no part as theirs", () => {
  const html = draw({ property: 0, owed: 1_000 });
  assert.match(text(html), /Owed beyond what you own €600/);
  assert.doesNotMatch(text(html), /Yours/);
  assert.equal(widths(html)[0], 40, "what is owned is drawn on the scale of what is owed");
  assert.doesNotMatch(html, /data-part="yours"/);
});

test("NO DEBT IS NO SECOND BAR, and nothing at all is no chart", () => {
  assert.doesNotMatch(text(draw({ owed: 0 })), /Owed/);
  assert.equal(render(<OwnedBars owned={{ cash: 0, investments: 0, property: 0, pension: 0, owed: 0 }} currency="EUR" />), "");
});
