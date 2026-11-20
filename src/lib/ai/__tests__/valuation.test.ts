import assert from "node:assert/strict";
import { test } from "node:test";
import { bareHost, validateValuation, valuationWorthOffering, type CheckedValuation } from "../validate";

/* ---------------------------------------------------------------------------
   Checking a researched valuation before anyone is shown it.

   THE FAILURE THIS GUARDS AGAINST IS A CONFIDENT NUMBER. A model asked what a
   specific flat is worth will produce something shaped exactly like an answer
   whether or not it found anything, and that number goes straight into a
   reader's idea of what they are worth. So every check here nulls a field and
   SAYS WHY rather than silently correcting it — a corrected figure is
   indistinguishable from a found one, which is the whole problem.

   AND A FIGURE WITH NO BASIS IS NOT OFFERED AT ALL. Everywhere else in this app
   a dropped field leaves the rest standing. A valuation is one claim about
   somebody's largest asset, so the claim and its evidence stand or fall
   together.
--------------------------------------------------------------------------- */

const TODAY = "2026-08-01";
const ok = (over: Partial<CheckedValuation> = {}): CheckedValuation => ({
  value: 540_000, low: 510_000, high: 570_000, asOf: "2026-07-15",
  confidence: "medium", basis: "Berlin Gutachterausschuss index for Pankow, Q2 2026.",
  url: "https://example.com/report", dropped: [], ...over,
});

test("a good answer survives intact", () => {
  const v = validateValuation(ok(), TODAY);
  assert.deepEqual(v.dropped, []);
  assert.equal(v.value, 540_000);
  assert.equal(v.url, "https://example.com/report");
  assert.ok(valuationWorthOffering(v));
});

test("a non-finite or non-positive value is refused, with a reason", () => {
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const v = validateValuation(ok({ value: bad }), TODAY);
    assert.equal(v.value, null, `${bad} was kept`);
    assert.equal(v.dropped.length, 1, `${bad} was dropped without saying why`);
    assert.ok(!valuationWorthOffering(v), `${bad} was still offered`);
  }
});

test("a value too large to be one property is refused", () => {
  const v = validateValuation(ok({ value: 5_000_000_000 }), TODAY);
  assert.equal(v.value, null);
  assert.match(v.dropped[0]!, /too large/);
});

test("an estimate outside its own range loses the bound, not the figure", () => {
  /* `recordValuation` throws on this. Throwing here would lose an answer that is
     mostly good over one bad bound, so the bound goes and the reader is told. */
  const below = validateValuation(ok({ value: 400_000, low: 500_000 }), TODAY);
  assert.equal(below.low, null);
  assert.equal(below.value, 400_000, "the figure survives");
  assert.match(below.dropped[0]!, /outside its own range/);

  const above = validateValuation(ok({ value: 900_000, high: 600_000 }), TODAY);
  assert.equal(above.high, null);
  assert.equal(above.value, 900_000);
});

test("a future as-of date is refused", () => {
  /* A valuation dated ahead is a forecast wearing a valuation's clothes, and the
     date is what every later comparison sorts on. */
  const v = validateValuation(ok({ asOf: "2027-01-01" }), TODAY);
  assert.equal(v.asOf, null);
  assert.match(v.dropped[0]!, /has not happened yet/);

  assert.equal(validateValuation(ok({ asOf: TODAY }), TODAY).asOf, TODAY, "today is not the future");
  assert.equal(validateValuation(ok({ asOf: "15 July 2026" }), TODAY).asOf, null, "and it must be a date");
});

test("a basis under eight characters is not a basis", () => {
  const v = validateValuation(ok({ basis: "Zillow" }), TODAY);
  assert.match(v.dropped[0]!, /no basis/);
  assert.ok(!valuationWorthOffering(v), "and nothing is offered without one");
});

test("a non-https URL is refused", () => {
  for (const bad of ["http://example.com/x", "javascript:alert(1)", "not a url", "ftp://example.com"]) {
    const v = validateValuation(ok({ url: bad }), TODAY);
    assert.equal(v.url, null, `${bad} was kept`);
    assert.match(v.dropped[0]!, /https/);
  }
});

test("a dropped URL does not take the valuation with it", () => {
  /* The figure and its basis are the claim. A missing link makes it harder to
     check, not untrue. */
  const v = validateValuation(ok({ url: "http://example.com/x" }), TODAY);
  assert.ok(valuationWorthOffering(v));
  assert.equal(v.value, 540_000);
});

test("nothing found is a valid answer and is not offered", () => {
  const v = validateValuation(ok({ value: null, basis: "Nothing specific to this street was found." }), TODAY);
  assert.deepEqual(v.dropped, [], "null is not an error, so nothing is reported as dropped");
  assert.ok(!valuationWorthOffering(v));
});

test("bareHost gives the host and only the host", () => {
  /* THE COMPENSATING RULE FOR HAVING NO PROVIDER DOMAIN. A subscription has a
     recorded domain a link can be proved against; a flat has none, so the
     defence is that the reader SEES where they are being sent. A friendly label
     invites a click; a host invites a judgement. */
  assert.equal(bareHost("https://www.immobilienscout24.de/expose/1"), "www.immobilienscout24.de");
  assert.equal(bareHost("https://EXAMPLE.com/A"), "example.com", "lower-cased");
  assert.equal(bareHost("http://example.com"), null, "http is not usable");
  assert.equal(bareHost("nonsense"), null);
});
