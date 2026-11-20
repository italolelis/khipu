import assert from "node:assert/strict";
import { test } from "node:test";
import { FORBIDDEN, mockNavigation, pageContract, privacyContract, render, text } from "./render";

mockNavigation("/goals/retirement");

const { Retirement } = await import("@/views/Retirement");
import type { Provision, ProvisionItem } from "@/lib/goals";

/* ---------------------------------------------------------------------------
   The Goals section's Retirement reading, as it renders (khipu-private#60).

   WHAT IS HELD HERE IS WHAT ONLY THE MARKUP CAN SAY: the reading is chosen by the
   URL, both readings keep the page contract on an empty database and a populated
   one, the provider's date sits beside a reported figure, and the sentence that
   stops the exclusion of the projection reading as the pension having been left
   out of net worth is on the page.
--------------------------------------------------------------------------- */

/* THE TAB IS THE VIEW ITSELF (ADR-0030): no section view picks a reading any more,
   so these draw `Retirement` from the same props the route's page hands it. */
type TabProps = { currency: string; retirement: Omit<React.ComponentProps<typeof Retirement>, "currency"> };
const RetirementTab = ({ currency, retirement }: TabProps) => <Retirement currency={currency} {...retirement} />;

const item = (over: Partial<ProvisionItem> = {}): ProvisionItem => ({
  id: "p1", name: "Employer scheme", basis: "reported", provider: "private", value: 18_000,
  valueDate: "2026-03-31", marketValue: null, unpriced: [], withheld: null, ...over,
});

const provision = (items: ProvisionItem[], over: Partial<Provision> = {}): Provision => ({
  items, conflicts: [],
  total: items.reduce((s, i) => s + (i.value ?? 0), 0),
  excluded: items.filter((i) => i.value === null)
    .map((i) => ({ id: i.id, name: i.name, reason: i.withheld ?? "" })),
  ...over,
});

const draw = (p: Provision) =>
  render(<RetirementTab currency="EUR" retirement={{ provision: p, currencies: [] }} />);

test("THE RETIREMENT TAB CARRIES ITS MARKER, AND IS NOT THE GOALS ONE", () => {
  const html = draw(provision([item()]));
  assert.match(html, /data-reading="retirement"/);
  assert.doesNotMatch(html, /data-reading="goals"/);
});

test("THE PAGE CONTRACT, populated and empty alike", () => {
  pageContract(draw(provision([item()])), "/goals/retirement");
  pageContract(draw(provision([])), "/goals/retirement, nothing recorded");
});

test("a reported figure is shown with the date its provider gave", () => {
  const html = draw(provision([item()]));
  assert.match(html, /<time[^>]*datetime="2026-03-31"/i);
  assert.match(text(html), /as of/);
  assert.match(text(html), /€18,000/);
});

test("a reported figure with no date says none was given instead of showing one", () => {
  const html = text(draw(provision([item({ valueDate: null })])));
  assert.match(html, /no date given/);
});

test("THE READING SAYS THE VALUE IS ALREADY INSIDE NET WORTH", () => {
  assert.match(text(draw(provision([item()]))), /already inside your net worth/);
});

test("a Funded pension is listed beside a reported one, with no date of its own", () => {
  const html = text(draw(provision([
    item(),
    item({ id: "a1", name: "Fund wrapper", basis: "funded", provider: null, valueDate: null, value: 1_000 }),
  ])));
  assert.match(html, /Fund wrapper/);
  assert.match(html, /held as an account/);
  assert.match(html, /€19,000/);
});

test("with nothing valuable the hero withholds a reason instead of printing a total of zero", () => {
  const html = text(draw(provision([
    item({ id: "a1", name: "US wrapper", basis: "funded", provider: null, valueDate: null, value: null,
      withheld: "no exchange rate available for USD" }),
  ])));
  assert.match(html, /no pension here can be valued yet/);
  assert.doesNotMatch(html, /Provision today\s*€0\b/);
});

test("no NaN, Infinity or undefined reaches the screen", () => {
  assert.doesNotMatch(draw(provision([item()])), FORBIDDEN);
  assert.doesNotMatch(draw(provision([])), FORBIDDEN);
});

/* ---------------------------------------------------------------------------
   STATE PROVISION (khipu-private#63): income arriving, drawn apart from the pots.
--------------------------------------------------------------------------- */
const stateItem = {
  id: "s1", name: "Statutory pension", amount: 1_850, period: "month" as const,
  currency: "EUR", startsOn: "2051-06-01", perYear: 22_200, perYearBase: 22_200,
};
const withState = (p: Provision, items = [stateItem]) =>
  render(<RetirementTab currency="EUR" retirement={{
    provision: p, currencies: [],
    stateIncome: { items, perYear: items.reduce((s, i) => s + i.perYear, 0), excluded: [] },
  }} />);

test("state provision is shown as income per period, apart from the pots and never in their total", () => {
  const html = withState(provision([item()]));
  const t = text(html);
  assert.match(t, /Income from the state/);
  assert.match(t, /€1,850 per month/);
  assert.match(t, /€22,200 a year/);
  assert.match(t, /income arriving, not a balance/);
  assert.match(t, /Provision today.*€18,000 already inside/);
  assert.match(html, /<time[^>]*datetime="2051-06-01"/i);
});

test("a reader with only state provision does not get the nothing-recorded page", () => {
  const html = withState(provision([]));
  assert.match(text(html), /Statutory pension/);
  assert.doesNotMatch(html, FORBIDDEN);
  pageContract(html, "/goals/retirement, state provision only");
});

/* ---------------------------------------------------------------------------
   THE PROJECTED POT (khipu-private#65): the assumptions are drawn as the panel's own fields,
   so the figure cannot appear without them, and a refusal says why.
--------------------------------------------------------------------------- */
const drawProjecting = (p: Provision, retirementDate: string | null) =>
  render(
    <RetirementTab
      currency="EUR"
      retirement={{
        provision: p, today: "2026-06-01", currencies: [],
        assumptions: { realReturn: 3, monthlyFunding: 200, retirementDate },
      }}
    />,
  );

test("the pot is drawn with its return, funding and date, and says it is in today's money", () => {
  const html = drawProjecting(provision([item()]), "2056-06-01");
  const t = text(html);
  assert.match(html, /data-projection="projected"/);
  assert.match(t, /3% a year after inflation/);
  assert.match(t, /€200 paid in each month/);
  assert.match(t, /today's money/);
  assert.match(html, /value="2056-06-01"/);
  assert.match(t, /State provision is income, not a pot/);
  assert.doesNotMatch(html, FORBIDDEN);
  pageContract(html, "/goals/retirement, projected");
});

test("with no retirement date it refuses and says why, rather than a figure", () => {
  const html = drawProjecting(provision([item()]), null);
  assert.match(html, /data-projection="refused"/);
  assert.match(text(html), /no retirement date is set/);
});

test("a reported pension with no value date is refused by name", () => {
  const html = drawProjecting(provision([item({ valueDate: null })]), "2056-06-01");
  assert.match(text(html), /Employer scheme has a value but no date/);
});

/* THE SHORTFALL (khipu-private#66): drawn under the pot, in today's money, and withheld with a reason. */
const drawShortfall = (targetMonthlyIncome: number) =>
  render(
    <RetirementTab
      currency="EUR"
      retirement={{
        provision: provision([item()]), today: "2026-06-01", currencies: [],
        assumptions: { realReturn: 3, monthlyFunding: 200, retirementDate: "2056-06-01" },
        shortfallAssumptions: { targetMonthlyIncome, withdrawalRate: 4 },
      }}
    />,
  );

test("the shortfall says it is in today's money and shows the withdrawal rate", () => {
  const html = drawShortfall(1_000_000);
  assert.match(html, /data-shortfall="shortfall"/);
  assert.match(text(html), /A shortfall in today's money/);
  assert.match(text(html), /4% withdrawal rate/);
  assert.doesNotMatch(html, FORBIDDEN);
});

test("a target met is a surplus, and no target says what is missing", () => {
  assert.match(drawShortfall(1), /data-shortfall="surplus"/);
  const none = drawShortfall(0);
  assert.match(none, /data-shortfall="withheld"/);
  assert.match(text(none), /no target retirement income is set/);
});

test("THE SAME PLAN RECORDED TWICE IS NAMED ON THE READING, and neither is dropped", () => {
  const html = draw(provision(
    [item({ id: "r", name: "Employer scheme" }), item({ id: "f", name: "Employer scheme", basis: "funded", valueDate: null, marketValue: 5, value: 5 })],
    { conflicts: [{ plan: "employer scheme", reported: { id: "r", name: "Employer scheme" }, funded: { id: "f", name: "Employer scheme" } }] },
  ));
  assert.match(html, /The same plan is recorded twice, so it may be counted twice/);
});

/* PRIVACY MODE (khipu-private#369): the populated fixture, read with privacy on. */
test("PRIVACY: every amount is behind <Money>", (t) => privacyContract(t, "/goals/retirement", () => draw(provision([item()]))));

test("PRIVACY: a funded pension at market and at cost, and state income, blur their amounts", (t) => {
  const funded = item({ id: "f", name: "Workplace fund", basis: "funded", valueDate: null, marketValue: 21_500, value: 18_000 });
  privacyContract(t, "/goals/retirement", () => withState(provision([item(), funded])));
});

test("PRIVACY: the projected pot, its sensitivity rows and the shortfall blur their amounts", (t) => {
  privacyContract(t, "/goals/retirement", () => drawShortfall(2_500));
});

test("WITH NO PENSION THE PLAN EDITOR IS STILL THERE, AND SAYS WHY THERE IS NO PROJECTION", () => {
  const html = drawProjecting(provision([]), null);
  const t = text(html);
  assert.match(html, /Retirement date/);
  assert.match(html, /data-projection="refused"/);
  assert.match(t, /no retirement date is set/);
  assert.doesNotMatch(html, /data-projection="projected"/);
  assert.doesNotMatch(html, FORBIDDEN);
  pageContract(html, "/goals/retirement, nothing recorded, plan editor");

  const dated = text(drawProjecting(provision([]), "2056-06-01"));
  assert.match(dated, /no pension is recorded, so there is nothing to grow/);
});
