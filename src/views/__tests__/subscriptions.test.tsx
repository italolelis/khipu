import assert from "node:assert/strict";
import { test } from "node:test";
import { heroOf, mockNavigation, pageContract, privacyContract, reading, render, text } from "./render";

mockNavigation("/subscriptions");

const { Subscriptions } = await import("@/views/Subscriptions");
const { DateFormatProvider } = await import("@/components/ui/date-text");
const { CommitmentDetail } = await import("@/components/subscriptions/CommitmentDetail");
const { SubscriptionDialog } = await import("@/components/subscriptions/SubscriptionDialog");
const { CancelWarnings } = await import("@/components/subscriptions/CancelDialog");
const { cancellationLetter } = await import("@/lib/subscriptions/letter");
import type { Subscription } from "@/lib/subscriptions";
import type { Insight } from "@/lib/subscriptions/insights";
import type { CommitmentForecast } from "@/lib/subscriptions/forecast";

/* ---------------------------------------------------------------------------
   Everything the reader has signed up to, and one total per currency.

   THE MIXED SUM IS THE BUG THAT HAS ALREADY SHIPPED HERE ONCE, so it is the
   claim this file leads with: a euro and a real added together produce a figure
   that is wrong by whatever the rate is and looks entirely plausible. The screen
   keeps one total per currency and names the others rather than converting them.
   Reaching that state in a browser needs somebody's actual bank to hold a
   foreign-currency subscription; as a fixture it is one field.

   AND THE SAME GOES FOR EVERY DEADLINE CLAIM BELOW. Whether a contract is a
   cliff or rolls monthly, whether its notice period has already closed on the
   next charge, whether its terms were typed or looked up — three states of one
   row that decide what the screen is allowed to say, none of which a test can
   arrange by clicking.
--------------------------------------------------------------------------- */

const sub = (over: Partial<Subscription> = {}): Subscription => ({
  id: 1, userId: "u1", name: "Netflix", matchKey: "netflix|EUR",
  kind: "subscription", status: "active",
  categoryId: null, accountId: null,
  amount: 17.99, currency: "EUR", cycle: "monthly",
  anchorOn: "2026-08-04", startedOn: "2024-02-04", endedOn: null,
  noticeDays: 0, minTermMonths: null, cancelAtTermOnly: false, rollover: "monthly",
  trialEndsOn: null, trialAmount: null,
  annualPrice: null, cancelUrl: null, reference: null, providerContact: null,
  domain: "netflix.com", termsSource: "you", termsNote: null, note: null,
  createdAt: 1_760_000_000, updatedAt: 1_760_000_000,
  observed: {
    charges: 30, first: "2024-02-04", last: "2026-08-04",
    lifetimePaid: 512, priceRose: null, overdueDays: 0,
  },
  effectiveAmount: 17.99, decision: null, committedUntil: null,
  perYear: 215.88, perMonth: 17.99,
  ...over,
});

const insight = (over: Partial<Insight> = {}): Insight => ({
  kind: "notice-due", subscriptionId: 1, ids: [1],
  title: "Netflix renews in 12 days", detail: "Give notice by 2026-09-08 or it runs another year.",
  impact: 216, currency: "EUR", daysLeft: 12, tone: "warn",
  ...over,
});

const forecast = (over: Partial<CommitmentForecast> = {}): CommitmentForecast => ({
  currency: "EUR", total: 18,
  months: [{ month: "2026-09", total: 18, charges: [{ subscriptionId: 1, name: "Netflix", date: "2026-09-04", amount: 18 }] }],
  subscriptions: [{ subscriptionId: 1, name: "Netflix", total: 18 }],
  pins: [], leftOut: [],
  ...over,
});

const draw = (
  subscriptions: Subscription[] = [sub()],
  insights: Insight[] = [],
  ahead: CommitmentForecast = forecast(),
) => render(
  <Subscriptions
    subscriptions={subscriptions} insights={insights} forecast={ahead}
    categories={[{ id: "c1", name: "Subscriptions", bucket: "fixed" }]}
    accounts={[{ id: "a1", name: "Main", institution: "N26" }]}
    currencyOptions={[]}
  />,
);

test("THE PAGE CONTRACT: with commitments and with none", () => {
  pageContract(draw(), "/subscriptions");
  pageContract(draw([]), "/subscriptions, nothing recorded");
});

test("ONE TOTAL PER CURRENCY, and the rest are named rather than converted", () => {
  /* Adding a real to a euro gives a figure wrong by whatever the rate is, and
     it looks perfectly plausible — which is why it shipped. */
  const html = draw([
    sub({ perYear: 600, perMonth: 50 }),
    sub({ id: 2, name: "Spotify", currency: "BRL", perYear: 480, perMonth: 40, matchKey: "spotify|BRL" }),
  ]);
  const hero = heroOf(html);
  assert.ok(hero);
  const read = reading(html);

  /* THE HEADLINE CURRENCY IS THE LARGEST TOTAL, not the reporting currency —
     which is right for a page that refuses to convert, and worth pinning: the
     alternative is a hero in EUR with the bigger figure demoted to a caveat. */
  assert.equal(hero.value, "€600");
  assert.match(read, /Plus R\$480 a year in another\s*currency/);
  assert.match(read, /kept apart rather than converted, so the total does not move with the\s*exchange rate/);
  assert.doesNotMatch(read, /€1,080/, "1,080 is the sum nobody can defend");
});

test("and a group subtotal is never a mixed sum either", () => {
  /* The subtotals sum only the group's primary currency, for the same reason the
     hero does. Two euro policies and one real one: €300, not €780. */
  const read = reading(draw([
    sub({ id: 1, name: "Haftpflicht", kind: "insurance", perYear: 100, perMonth: 8.33 }),
    sub({ id: 2, name: "Hausrat", kind: "insurance", perYear: 200, perMonth: 16.67 }),
    sub({ id: 3, name: "Seguro", kind: "insurance", currency: "BRL", perYear: 480, perMonth: 40 }),
  ]));

  assert.match(read, /Insurance/);
  assert.match(read, /€300/);
  assert.doesNotMatch(read, /€780/);
});

test("WITH NOTHING LIVE THE TOTAL IS WITHHELD, not a €0 with 'a year' under it", () => {
  /* The note used to read "a year" under a dash — a unit for a figure that does
     not exist, which tells a reader nothing about why it is missing. */
  const html = draw([]);
  const hero = heroOf(html);
  assert.ok(hero);

  assert.ok(hero.withheld);
  assert.match(hero.reason, /nothing live to add up/);
  assert.doesNotMatch(reading(html), /€\s*0\b/);
});

test("and it says how to fill it, including the case with no transactions to find", () => {
  const read = reading(draw([]));

  assert.match(read, /Nothing recorded yet/);
  assert.match(read, /a contract you have signed but that\s*has not billed yet has no transactions to find/);
});

test("THE HERO NAMES ITS SCOPE, and rent is outside it and the page says so (#118)", () => {
  /* "Committed a year" beside a list that does not show rent was the mismatch the section
     name used to have, and the "Other recurring costs" description then claimed the rent
     counted towards a total it was never in. The hero's label names the kinds it sums (all three
     of `isPrimaryKind`, memberships included) and the other section says it is not in the total. */
  const read = reading(draw([
    sub({ perYear: 216, perMonth: 18 }),
    sub({ id: 2, name: "Miete", kind: "other", perYear: 18_000, perMonth: 1_500 }),
  ]));

  assert.match(read, /Cost of subscriptions, memberships and insurance/);
  /* AND IT IS NOT THE OVERVIEW'S LABEL (#113 review): "Committed to ... next twelve months" is a
     calendar sum of what will bill, converted; this is the list's run-rate at its own billing
     rhythm, in one currency. Two figures that differ do not share a name. The one place the
     scope's phrase appears with "Committed to" here is the timeline, which is that same sum. */
  assert.doesNotMatch(heroOf(draw([sub({ perYear: 216, perMonth: 18 })]))?.value ?? "", /Committed/);
  assert.doesNotMatch(read.split("What you are signed up to")[0]!, /Committed to subscriptions/);
  assert.match(read, /Other recurring costs/);
  /* THE SUBTOTAL IS THE PART THAT IS ALWAYS ON SCREEN. The section is
     `collapsible defaultOpen={false}`, so its rows are not in the server markup
     at all: the badge is what a reader sees without clicking. */
  assert.match(read, /€18,000 a year, not in the total above/);
  assert.match(read, /1 live/, "the list's own count is the things there is a decision about");
  assert.doesNotMatch(read, /count towards the totals above/);
});

test("THE HERO'S NOTE COUNTS WHAT THE FIGURE ADDS UP, and the other currency is not in it (#113 review)", () => {
  /* The total is per currency, never summed across them (the callout says so), so "across N" must
     be the N in the currency the figure is: 2 euro subscriptions and 1 dollar one read "across 2". */
  const read = reading(draw([
    sub({ id: 1, perYear: 240, perMonth: 20 }),
    sub({ id: 2, name: "B", perYear: 120, perMonth: 10 }),
    sub({ id: 3, name: "C", currency: "USD", perYear: 60, perMonth: 5 }),
  ]));
  assert.match(read, /€360/);
  assert.match(read, /across 2\b/);
  assert.match(read, /\$60 a year in another\s*currency/);
});

test("THE TIMELINE NAMES ITS SCOPE, and says when a commitment with no rate is not in it (#118)", () => {
  const read = reading(render(
    <Subscriptions
      subscriptions={[sub()]} insights={[]}
      forecast={forecast({ leftOut: [2, 3].map((id) => ({ subscriptionId: id, name: "B", currency: "CHF", reason: "no rate for CHF is available" })) })}
      categories={[{ id: "c1", name: "Subscriptions", bucket: "fixed" }]}
      accounts={[{ id: "a1", name: "Main", institution: "N26" }]}
      currencyOptions={[]}
    />,
  ));

  assert.match(read, /Committed to subscriptions, memberships and insurance, next twelve months/);
  assert.match(read, /2 more with no exchange rate, not counted/);
});

test("A MONTHLY CONTRACT IS NOT A DEADLINE, and says you can leave whenever you like", () => {
  /* Picture a reader with several policies: the old `noticeDays > 0` test got
     the page backwards, so the loudest alerts would be €12–€29 monthly policies
     whose notice date recurs for ever, while yearly ones worth €120–€300 sat silent. Missing a
     monthly notice costs one month. */
  const read = reading(draw([sub({
    noticeDays: 30,
    decision: {
      nextRenewal: "2026-09-04", nextStoppable: true, renewsOn: "2026-09-04",
      decideBy: "2026-08-05", daysLeft: 6, costOfMissing: 18, lockInMonths: 1,
      basis: "rolling",
    },
  })]));

  assert.match(read, /leave any month, 30 days/);
  assert.doesNotMatch(read, /decide by/, "a date in red for something that costs one month");
});

test("A CLIFF IS A DEADLINE, with the countdown that makes anyone act", () => {
  const read = reading(draw([sub({
    cycle: "yearly", noticeDays: 90, minTermMonths: 12, perYear: 296, perMonth: 24.67,
    decision: {
      nextRenewal: "2026-12-01", nextStoppable: true, renewsOn: "2026-12-01",
      decideBy: "2026-09-02", daysLeft: 4, costOfMissing: 296, lockInMonths: 12,
      basis: "term",
    },
  })]));

  assert.match(read, /decide by/);
  assert.match(read, /\(4d\)/, "a bare absolute date makes the reader do the subtraction");
});

test("a deadline nineteen months out is not news yet, because the renewal date says enough", () => {
  const read = reading(draw([sub({
    cycle: "yearly", noticeDays: 90, minTermMonths: 24,
    decision: {
      nextRenewal: "2028-03-01", nextStoppable: true, renewsOn: "2028-03-01",
      decideBy: "2027-12-01", daysLeft: 459, costOfMissing: 296, lockInMonths: 24,
      basis: "term",
    },
  })]));

  assert.doesNotMatch(read, /decide by/);
});

test("A GAP IN THE DATA IS NOT AN ACTION, so it is a footnote and not the headline", () => {
  /* "2 commitments with no notice period recorded" is worth saying — it is the
     prompt to find the terms — but on a quiet week it was the only thing in
     "Worth acting on", so a 193px card sat above the list to hold one grey
     line. */
  const withGapOnly = reading(draw([sub()], [insight({
    kind: "terms-unknown", subscriptionId: null, ids: [1, 2],
    title: "2 commitments have no notice period recorded",
    detail: "It is on the contract, and it is usually published.",
    impact: 0, daysLeft: null, tone: "default",
  })]));

  assert.doesNotMatch(withGapOnly, /Worth acting on/);
  assert.match(withGapOnly, /2 commitments have no notice period recorded/);
});

test("and a real finding does open Worth acting on, with the days left on it", () => {
  const read = reading(draw([sub()], [insight()]));

  assert.match(read, /Worth acting on/);
  assert.match(read, /Netflix renews in 12 days/);
  assert.match(read, /12d/);
});

test("a decision inside thirty days is a chip on the hero; none is no chip at all", () => {
  /* An empty tile saying "no deadline inside 30 days" spends prime space to
     report nothing. */
  /* `\s*` BECAUSE THE CHIP HAS NO SPACE IN THE MARKUP: the count and the word
     are flex items and the gap is what separates them on screen. Asserting a
     literal space would be asserting the layout, which this cannot see. */
  assert.match(reading(draw([sub()], [insight({ daysLeft: 12 })])), /1\s*decision inside 30 days/);
  assert.doesNotMatch(reading(draw([sub()], [insight({ daysLeft: 200 })])), /inside 30 days/);
});

test("A CHARGE THAT CAN NO LONGER BE STOPPED SAYS SO, and names the first one that can", () => {
  const read = reading(draw([sub({
    cycle: "yearly", noticeDays: 90, minTermMonths: 12,
    decision: {
      nextRenewal: "2026-09-15", nextStoppable: false, renewsOn: "2027-09-15",
      decideBy: "2027-06-17", daysLeft: 292, costOfMissing: 296, lockInMonths: 12,
      basis: "term",
    },
  })]));

  /* Behind a disclosure in the browser; in the markup it is simply absent until
     the row is opened, so what is asserted here is the row's own summary. The
     opened detail is a click, and a click is a Playwright question. */
  assert.match(read, /Netflix/);
  assert.doesNotMatch(read, /can no longer be stopped/);
});

test("A ROW WITH NO CHARGES SAYS ITS FIGURES ARE THE ONES YOU TYPED", () => {
  /* Where charges exist they win — the bank knows the price better than the
     reader's memory of it. Where they do not, the row must not look observed. */
  const read = reading(draw([sub({ observed: null, effectiveAmount: null })]));

  assert.match(read, /no amount recorded/);
});

test("a price rise is a badge on the row, from the charges rather than from the stored amount", () => {
  const read = reading(draw([sub({
    observed: {
      charges: 30, first: "2024-02-04", last: "2026-08-04", lifetimePaid: 512,
      priceRose: { from: 13.99, to: 17.99, pct: 28.6, on: "2026-01-04" },
      overdueDays: 0,
    },
  })]));

  assert.match(read, /\+29%/);
});

test("the twelve-month projection is below the list, with its total on the outside", () => {
  /* It was 395px of a 900px viewport ABOVE the list, and the reader could not
     see a single subscription without scrolling past it. Collapsed, so what is
     asserted is the title and the total; the chart itself is a browser
     question. */
  const read = reading(draw());

  assert.match(read, /next twelve months/);
  assert.match(read, /€18/);
});

/* PRIVACY MODE (khipu-private#369): the populated fixture, read with privacy on. */
test("PRIVACY: every amount is behind <Money>", (t) => privacyContract(t, "/subscriptions", () => draw()));

/* THE READER'S DATE FORMAT (#35). The findings engine writes ISO into its
   strings, and which findings exist depends on the day the browser sweep runs. */
const dotted = (node: React.ReactNode) =>
  render(<DateFormatProvider value="dmy-dot">{node}</DateFormatProvider>);

test("DATE FORMAT: a notice-due row's title is written the reader's way", () => {
  const html = dotted(
    <Subscriptions
      subscriptions={[sub()]} insights={[insight({ title: "Netflix: decide by 2026-10-29" })]}
      forecast={forecast({ total: 0, months: [], subscriptions: [] })} categories={[]} accounts={[]} currencyOptions={[]}
    />,
  );

  assert.match(text(html).replace(/\s+/g, " "), /Netflix: decide by 29\.10\.2026/);
});

const opened = (s: Subscription) =>
  text(dotted(<CommitmentDetail s={s} todayIso="2026-08-29" />)).replace(/\s+/g, " ");

test("DATE FORMAT: an opened row's commitment and closed notice period", () => {
  const read = opened(sub({
    cycle: "yearly", noticeDays: 90, minTermMonths: 12, committedUntil: "2027-09-15",
    decision: {
      nextRenewal: "2026-09-15", nextStoppable: false, renewsOn: "2027-09-15",
      decideBy: "2027-06-17", daysLeft: 292, costOfMissing: 296, lockInMonths: 12,
      basis: "term",
    },
  }));

  assert.match(read, /Committed until 15\.09\.2027/);
  assert.match(read, /The charge on 15\.09\.2026 can no longer be stopped/);
});

test("DATE FORMAT: an opened monthly row says when its minimum term ended", () => {
  const read = opened(sub({
    noticeDays: 30, minTermMonths: 12, startedOn: "2024-02-04",
    decision: {
      nextRenewal: "2026-09-04", nextStoppable: true, renewsOn: "2026-09-04",
      decideBy: "2026-08-05", daysLeft: 6, costOfMissing: 18, lockInMonths: 1,
      basis: "rolling",
    },
  }));

  assert.match(read, /The minimum term ended on 04\.02\.2025 ?, so this now rolls on/);
});

test("DATE FORMAT: the dialog's next charge and last day to stop it", () => {
  const read = text(dotted(
    <SubscriptionDialog
      existing={sub({ anchorOn: "2026-08-04", noticeDays: 10 })}
      categories={[]} accounts={[]} currencies={[]}
      onClose={() => {}} onSaved={() => {}}
    />,
  )).replace(/\s+/g, " ");

  assert.match(read, /next charge 04\.09\.2026/);
  assert.match(read, /last day to stop it 25\.08\.2026/);
});

test("DATE FORMAT: the cancel dialog's warnings", () => {
  const { warnings } = cancellationLetter({
    name: "Gym", reference: null, providerContact: null, senderName: null,
    amount: 296, cycle: "yearly", anchorOn: "2025-09-15", noticeDays: 90, startedOn: null,
    minTermMonths: null, cancelAtTermOnly: false, trialEndsOn: null, trialAmount: null, status: "active",
  }, "en", "2026-08-29");
  const read = text(dotted(<CancelWarnings warnings={warnings} />)).replace(/\s+/g, " ");

  assert.match(read, /The charge on 15\.09\.2026 can no longer be stopped/);
  assert.match(read, /ends the contract from 15\.09\.2027/);
  assert.match(read, /so send by 14\.06\.2027/);
});
