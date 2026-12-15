import assert from "node:assert/strict";
import { test } from "node:test";
import { committedUntil, forecast, nextDecision, type Terms } from "../deadlines";
import { reviewSubscriptions, type Reviewable } from "../insights";
import { cancellationLetter } from "../letter";
import { isFetchableHost } from "../normalise";
import { termsWorthOffering, validateTerms } from "../../ai/validate";

/* ---------------------------------------------------------------------------
   The deadline arithmetic, tested against the ways it can be wrong.

   Every assertion here is about a statement the app makes to somebody about
   their own money, and the expensive direction is always the same: telling a
   reader they can still get out of something when they cannot. A missed warning
   costs one more term; a wrong reassurance costs one more term AND the reader's
   belief in the rest of the page.
--------------------------------------------------------------------------- */

const base: Terms = {
  amount: 20,
  cycle: "monthly",
  anchorOn: "2026-07-10",
  startedOn: "2026-01-10",
  noticeDays: 0,
  minTermMonths: null,
  cancelAtTermOnly: false,
  trialEndsOn: null,
  trialAmount: null,
  status: "active",
};

test("with no notice period, the deadline is the renewal itself", () => {
  const d = nextDecision(base, "2026-07-20")!;
  assert.equal(d.nextRenewal, "2026-08-10");
  assert.equal(d.decideBy, "2026-08-10");
  assert.equal(d.nextStoppable, true);
  assert.equal(d.costOfMissing, 20);
});

test("THE NOTICE PERIOD MOVES THE DEADLINE EARLIER, AND IT IS THE DATE SHOWN", () => {
  // The entire point of the feature: nothing the reader receives from anyone
  // states this date.
  const d = nextDecision({ ...base, noticeDays: 30 }, "2026-07-20")!;
  assert.equal(d.nextRenewal, "2026-08-10", "the charge is still coming");
  assert.equal(d.nextStoppable, false, "but notice for it closed on 11 July");

  /* THE HONEST CONSEQUENCE: the reader is pointed at the renewal they CAN still
     stop, not at the one they cannot. Showing 10 August beside a "cancel" prompt
     would be a small lie about their own money. */
  assert.equal(d.renewsOn, "2026-09-10");
  assert.equal(d.decideBy, "2026-08-11");
  assert.ok(d.daysLeft > 0, "a reachable deadline must be in the future");
});

test("a notice period longer than the cycle skips more than one renewal", () => {
  /* THE CASE THAT BREAKS THE OBVIOUS IMPLEMENTATION. Three months' notice on a
     monthly subscription: "next renewal minus notice" lands three renewals in
     the past, and reporting that as the deadline tells the reader they have
     already missed something they have not. */
  const d = nextDecision({ ...base, noticeDays: 90 }, "2026-07-20")!;
  assert.equal(d.nextRenewal, "2026-08-10");
  assert.equal(d.nextStoppable, false);
  assert.equal(d.renewsOn, "2026-11-10", "the first renewal 90 days away");
  assert.equal(d.decideBy, "2026-08-12");
  assert.ok(d.daysLeft >= 0);
});

test("a minimum term still running moves the renewal to the term end", () => {
  /* Told they can leave next month when the contract runs to January, a reader
     has been given a wrong number about their own money. The cost is a whole
     further term, not one charge. */
  const t: Terms = {
    ...base, startedOn: "2026-01-15", minTermMonths: 12,
    cancelAtTermOnly: true, noticeDays: 90,
  };
  const d = nextDecision(t, "2026-07-20")!;
  assert.equal(d.basis, "term");
  assert.equal(d.renewsOn, "2027-01-15");
  assert.equal(d.decideBy, "2026-10-17");
  assert.equal(d.costOfMissing, 240, "a further twelve monthly charges, not one");
});

test("A TERM THAT ALREADY ENDED DOES NOT RE-LOCK — this assertion was wrong before", () => {
  /* The same contract, a year later. This test previously asserted `term` and a
     €240 cost, because the model repeated the cliff every twelve months for
     ever. A reader pointed out that their phone contract's term had ended long
     ago and it had simply rolled on monthly since — which is not an edge case,
     it is what German law has required since 2022 and the commonest shape there
     is. The old answer overstated the cost of missing a date by twelvefold and
     put a countdown on screen every month for something with no cliff left. */
  const t: Terms = {
    ...base, startedOn: "2025-01-15", minTermMonths: 12,
    cancelAtTermOnly: true, noticeDays: 90,
  };
  const d = nextDecision(t, "2026-07-20")!;
  assert.equal(d.basis, "rolling");
  assert.equal(d.costOfMissing, 20, "one more charge, not a further year");
});

test("the minimum term is reported only while it is still running", () => {
  assert.equal(committedUntil({ ...base, startedOn: "2026-01-10", minTermMonths: 12 }, "2026-07-20"), "2027-01-10");
  assert.equal(committedUntil({ ...base, startedOn: "2020-01-10", minTermMonths: 12 }, "2026-07-20"), null);
  assert.equal(committedUntil(base, "2026-07-20"), null, "no term means no commitment date");
});

test("A TRIAL OUTRANKS THE BILLING CYCLE, and its cost is the first charge", () => {
  const d = nextDecision({ ...base, trialEndsOn: "2026-08-01", trialAmount: 0 }, "2026-07-20")!;
  assert.equal(d.basis, "trial");
  assert.equal(d.renewsOn, "2026-08-01");
  assert.equal(d.costOfMissing, 20, "the first real charge, not a further term");
  assert.equal(d.daysLeft, 12);
});

test("an ended or ignored commitment demands no decision", () => {
  assert.equal(nextDecision({ ...base, status: "ended" }, "2026-07-20"), null);
  assert.equal(nextDecision({ ...base, status: "ignored" }, "2026-07-20"), null);
});

test("no anchor means no deadline, rather than a made-up one", () => {
  // Silence is a valid output. A guessed billing date would put a confident
  // wrong deadline on the page.
  assert.equal(nextDecision({ ...base, anchorOn: null, startedOn: null }, "2026-07-20"), null);
});

/* ------------------------------- forecast -------------------------------- */

test("the forecast bills a trial at the trial price, then the real one", () => {
  /* A forecast that charges full price for a free trial overstates next month
     and makes the reader distrust the total — which is the only thing the
     forecast has going for it. */
  const months = forecast([{
    ...base, id: 1, name: "A trial", amount: 12, trialEndsOn: "2026-09-05",
    trialAmount: 0, anchorOn: "2026-07-05",
  }], 4, "2026-07-20");

  assert.equal(months[0]!.month, "2026-07");
  assert.equal(months[1]!.total, 0, "August is still inside the trial");
  assert.equal(months[2]!.total, 0, "the 5 Sep charge is the last trial one");
  assert.equal(months[3]!.total, 12, "October is billed in full");
});

test("a month with nothing due is still a month", () => {
  // Skipping empty months would make the axis read as missing data rather than
  // as a month with no commitments in it.
  const months = forecast([{ ...base, id: 1, name: "Yearly", cycle: "yearly", amount: 99, anchorOn: "2026-03-01" }], 6, "2026-07-20");
  assert.equal(months.length, 6);
  assert.deepEqual(months.map((m) => m.total), [0, 0, 0, 0, 0, 0]);
});

test("the forecast never counts an ended commitment", () => {
  const months = forecast([{ ...base, id: 1, name: "Gone", status: "ended" }], 3, "2026-07-20");
  assert.equal(months.reduce((n, m) => n + m.total, 0), 0);
});

/* ------------------------------- insights -------------------------------- */

const reviewable = (over: Partial<Reviewable> = {}): Reviewable => ({
  ...base, id: 1, name: "A service", kind: "subscription", currency: "EUR",
  categoryId: null, annualPrice: null, cancelUrl: null, priceRose: null, overdueDays: 0,
  ...over,
});

test("a deadline outranks a larger saving that is not going anywhere", () => {
  const insights = reviewSubscriptions([
    // Yearly, so missing the date buys another year — a real cliff. A MONTHLY
    // one would not qualify however soon its notice date falls; see below.
    reviewable({ id: 1, name: "Small but urgent", amount: 5, cycle: "yearly", noticeDays: 30, anchorOn: "2025-08-25" }),
    reviewable({ id: 2, name: "Large but calm", amount: 500, priceRose: { from: 400, to: 500, pct: 25, on: "2026-06-01" } }),
  ], "2026-07-20");

  assert.equal(insights[0]!.subscriptionId, 1,
    "a saving that expires must come before a bigger one that does not");
  assert.equal(insights[0]!.kind, "notice-due");
});

test("a price rise is quantified per year, not per charge", () => {
  const [insight] = reviewSubscriptions([
    reviewable({ amount: 13.99, priceRose: { from: 11.99, to: 13.99, pct: 16.7, on: "2026-02-15" } }),
  ], "2026-07-20");
  assert.equal(insight!.kind, "price-rose");
  assert.ok(Math.abs(insight!.impact - 24) < 0.01, `€2 a month is €24 a year, got ${insight!.impact}`);
});

test("EVERY AMOUNT IN A FINDING'S SENTENCE CARRIES ITS CURRENCY", () => {
  /* They were bare `toFixed(2)` — "From 11.99 to 13.99" — which names no currency
     and is the one shape of amount that privacy mode cannot recognise, so it
     stayed readable on a blurred screen. */
  const [rose] = reviewSubscriptions([
    reviewable({ amount: 13.99, currency: "USD", priceRose: { from: 11.99, to: 13.99, pct: 16.7, on: "2026-02-15" } }),
  ], "2026-07-20");
  assert.match(rose!.detail, /^From \$11\.99 to \$13\.99 on 2026-02-15\. That is \$24\.00 a year more/);
});

test("a monthly-versus-yearly saving is only claimed from a figure the reader gave", () => {
  const withPrice = reviewSubscriptions([reviewable({ amount: 10, annualPrice: 96 })], "2026-07-20");
  const saving = withPrice.find((i) => i.kind === "annual-cheaper");
  assert.ok(saving, "the arithmetic was not offered");
  assert.equal(saving.impact, 24);

  // No figure, no claim. The app ships no price catalogue on purpose.
  const without = reviewSubscriptions([reviewable({ amount: 10 })], "2026-07-20");
  assert.equal(without.find((i) => i.kind === "annual-cheaper"), undefined);
});

test("a missing notice period is reported as a gap in the DATA", () => {
  /* The distinction the whole app is built on: no warning must never be read as
     "there is no deadline". A bill with no notice period recorded says so. */
  const insights = reviewSubscriptions([
    reviewable({ kind: "insurance", noticeDays: 0, name: "A policy" }),
  ], "2026-07-20");
  const gap = insights.find((i) => i.kind === "terms-unknown");
  assert.ok(gap, "a commitment with unknown terms passed silently");
  assert.match(gap.detail, /no warning here does not mean no deadline/i);
});

/* -------------------------------- letter --------------------------------- */

test("the notice warns that the period runs from arrival, not from posting", () => {
  // The detail that turns a timely cancellation into a late one.
  const letter = cancellationLetter({
    ...base, noticeDays: 30, name: "A gym", reference: "12345",
    providerContact: "A Gym, Some Street", senderName: "A Person",
  }, "en", "2026-07-20");

  assert.match(letter.warnings.join(" "), /ARRIVES/);
  assert.ok(letter.arriveBy);
  assert.match(letter.body, /12345/, "the contract number must be quoted");
  assert.match(letter.body, /A Person/);
});

test("a German notice uses the German formulations", () => {
  const letter = cancellationLetter({
    ...base, noticeDays: 90, name: "Ein Verein", reference: "A-1",
    providerContact: null, senderName: "Eine Person",
  }, "de", "2026-07-20");
  assert.match(letter.body, /ordentlich und fristgerecht/);
  assert.match(letter.body, /nächstmöglichen/, "a fallback date request protects a wrong estimate");
  assert.match(letter.body, /schriftlich/, "written confirmation is the part everyone forgets");
});

test("a letter with nothing to go on says so instead of inventing a date", () => {
  const letter = cancellationLetter({
    ...base, anchorOn: null, startedOn: null, name: "Unknown", reference: null,
    providerContact: null, senderName: null,
  }, "en", "2026-07-20");
  assert.equal(letter.effectiveOn, null);
  assert.match(letter.warnings.join(" "), /No billing date is recorded/);
  assert.match(letter.body, /\[date\]/, "a blank is honest; a guessed date is not");
});

/* --------------------------------- logo ---------------------------------- */

test("THE LOGO HOST IS VALIDATED, because the server is the one fetching it", () => {
  /* The domain is user input and this is a server-side fetch, which makes it a
     request-forgery vector: a "domain" of localhost or a link-local address
     would have the instance fetch things only it can reach. */
  assert.equal(isFetchableHost("example.org"), true);
  assert.equal(isFetchableHost("sub.example.co.uk"), true);

  assert.equal(isFetchableHost("localhost"), false);
  assert.equal(isFetchableHost("169.254.169.254"), false, "cloud metadata endpoint");
  assert.equal(isFetchableHost("127.0.0.1"), false);
  assert.equal(isFetchableHost("router.internal"), false);
  assert.equal(isFetchableHost("nodots"), false);
  assert.equal(isFetchableHost("example.com:8080"), false, "a port is not part of a host");
  assert.equal(isFetchableHost("../etc/passwd"), false);
  assert.equal(isFetchableHost(""), false);
});

/* --------------------------- researched terms ---------------------------- */

test("A MODEL CANNOT PUT A CANCELLATION LINK ON A DOMAIN IT CHOSE", () => {
  /* THE ONE CHECK HERE THAT IS SECURITY RATHER THAN QUALITY. Asked for "the page
     where you cancel", a model can return a plausible URL on any host. The app
     would render it as a link labelled "Their cancellation page", beside the
     provider's real logo, on a finance dashboard — inviting the reader to go and
     enter their account credentials. That is a phishing page the app built
     itself, so a link survives only on the provider's own domain. */
  const base = {
    provider: "A Provider", noticeDays: 30, minTermMonths: null,
    cancelAtTermOnly: null, confidence: "high" as const,
    basis: "Read from their published terms page.", dropped: [],
  };

  const good = validateTerms({ ...base, cancelUrl: "https://example.com/account/cancel" }, "example.com");
  assert.equal(good.cancelUrl, "https://example.com/account/cancel");

  const subdomain = validateTerms({ ...base, cancelUrl: "https://help.example.com/cancel" }, "example.com");
  assert.equal(subdomain.cancelUrl, "https://help.example.com/cancel", "a subdomain is still them");

  for (const evil of [
    "https://example.com.attacker.test/cancel",
    "https://exampl3.com/cancel",
    "https://attacker.test/example.com/cancel",
    "http://example.com/cancel",
  ]) {
    const r = validateTerms({ ...base, cancelUrl: evil }, "example.com");
    assert.equal(r.cancelUrl, null, `${evil} was offered as the provider's own page`);
    assert.ok(r.dropped.length, "a dropped link must be reported, not silently removed");
  }

  // Nothing to check against means nothing is offered.
  const noDomain = validateTerms({ ...base, cancelUrl: "https://example.com/cancel" }, null);
  assert.equal(noDomain.cancelUrl, null);
});

test("an implausible notice period is dropped rather than turned into a date", () => {
  const t = validateTerms({
    provider: "A Provider", noticeDays: 4000, minTermMonths: 999,
    cancelAtTermOnly: null, cancelUrl: null, confidence: "medium",
    basis: "Something vague.", dropped: [],
  }, null);
  assert.equal(t.noticeDays, null);
  assert.equal(t.minTermMonths, null);
  assert.equal(t.dropped.length, 2);
  assert.equal(termsWorthOffering(t), false, "nothing survived, so nothing should be offered");
});

test("cancel-at-term-only is dropped when there is no term for it to apply to", () => {
  // It is the flag that MOVES the deadline. Applied against no term it would
  // change the arithmetic on the basis of nothing.
  const t = validateTerms({
    provider: "A Provider", noticeDays: 30, minTermMonths: null,
    cancelAtTermOnly: true, cancelUrl: null, confidence: "high",
    basis: "Their terms page.", dropped: [],
  }, null);
  assert.equal(t.cancelAtTermOnly, null);
  assert.match(t.dropped.join(" "), /minimum term/);
});

/* ------------------------- terms that roll over -------------------------- */

const contract = (over: Partial<Terms> = {}): Terms => ({
  ...base, amount: 34.17, cycle: "monthly", startedOn: "2023-09-12",
  anchorOn: "2026-08-12", minTermMonths: 24, cancelAtTermOnly: true, noticeDays: 30,
  ...over,
});

test("INSIDE the minimum term, the term end is a real cliff", () => {
  // Two years of contract is what missing this costs, and that is worth a
  // countdown.
  const d = nextDecision(contract({ startedOn: "2025-09-12" }), "2026-07-27")!;
  assert.equal(d.basis, "term");
  assert.equal(d.renewsOn, "2027-09-12");
  assert.equal(d.decideBy, "2027-08-13");
  assert.equal(Math.round(d.costOfMissing), 820, "a further 24 months, not one");
});

test("PAST the minimum term it rolls, and a rolling window is not a deadline", () => {
  /* The case the reader pointed at: a phone contract whose 24-month term ended
     long ago. It now has a notice date every single month, for ever, and none of
     them is a decision about to be lost. Treating those as deadlines put a
     countdown and a timeline pin on screen every month for something that can be
     left whenever they like. */
  const d = nextDecision(contract(), "2026-07-27")!;
  assert.equal(d.basis, "rolling");
  assert.equal(d.nextRenewal, "2026-09-12", "still bills monthly");
  assert.equal(d.costOfMissing, 34.17, "one more month — NOT another two years");
});

test("MONTHLY BILLING RAISES NO DEADLINE, INSIDE ITS TERM OR OUT OF IT", () => {
  /* The correction that reordered the whole page. Against a real list, keying
     alerts on "has a notice period" put four monthly policies worth €14 to €34
     at the top — each with a notice date that comes round again every month for
     ever — while four YEARLY policies worth €106 to €296 stayed silent.

     Being inside a minimum term does not change it either, as long as the
     contract rolls to monthly afterwards: missing the term-end notice drops you
     into a monthly arrangement and costs one month. The 2022 law removed that
     cliff, and the app should stop implying it is still there. */
  const review = (over: Partial<Terms>, asOf: string) => reviewSubscriptions([{
    ...contract(over), id: 1, name: "A phone contract", kind: "membership",
    currency: "EUR", categoryId: null, annualPrice: null, cancelUrl: null,
    priceRose: null, overdueDays: 0,
  }], asOf);

  assert.equal(review({}, "2026-07-27").find((i) => i.kind === "notice-due"), undefined,
    "a contract you can leave any month was reported as a deadline");
  assert.equal(review({ startedOn: "2025-09-12" }, "2026-08-01").find((i) => i.kind === "notice-due"), undefined,
    "inside a term that rolls to monthly, there is still no cliff");

  // A contract that genuinely re-locks for another 24 months is a real cliff.
  const relocks = review({ startedOn: "2024-09-12", rollover: "term" }, "2026-08-01");
  assert.ok(relocks.some((i) => i.kind === "notice-due"), "a contract that re-locks was not flagged");
});

test("A YEARLY RENEWAL IS A DEADLINE EVEN WITH NO NOTICE PERIOD RECORDED", () => {
  /* Previously an alert required `noticeDays > 0`, so an annual subscription
     with no recorded notice — the commonest kind — renewed for another year in
     silence. The renewal date IS the deadline when there is no notice period,
     and a year of something you did not want is worth one line. */
  const insights = reviewSubscriptions([
    reviewable({ name: "A yearly service", amount: 89.9, cycle: "yearly",
      noticeDays: 0, anchorOn: "2025-09-10" }),
  ], "2026-08-01");
  const due = insights.find((i) => i.kind === "notice-due");
  assert.ok(due, "an annual renewal inside the horizon was not raised");
  assert.match(due.detail, /no notice period is recorded/);
  assert.match(due.detail, /commits you for another year/);
});

test("a contract that genuinely renews for another term still repeats its cliff", () => {
  // Rarer, and still real outside Germany. The old behaviour, kept behind the
  // rollover setting rather than assumed for everyone.
  const d = nextDecision(contract({ rollover: "term" }), "2026-07-27")!;
  assert.equal(d.basis, "term");
  assert.equal(d.renewsOn, "2027-09-12", "the next 24-month boundary");
  assert.equal(Math.round(d.costOfMissing), 820);
});

test("a contract that simply ends demands no decision once its term is up", () => {
  assert.equal(nextDecision(contract({ rollover: "none" }), "2026-07-27"), null);
});

test("terms no contract has are no deadline, not a crash", () => {
  const monster = { ...base, noticeDays: 1_000_000_000 };
  assert.equal(nextDecision(monster, "2026-07-20"), null);
  assert.equal(nextDecision({ ...monster, trialEndsOn: "2026-08-01" }, "2026-07-20"), null);
  assert.equal(committedUntil({ ...base, minTermMonths: 1_000_000_000 }, "2026-07-20"), null);
  assert.equal(
    nextDecision({ ...base, minTermMonths: 1_000_000_000, cancelAtTermOnly: true }, "2026-07-20"), null,
  );
});
