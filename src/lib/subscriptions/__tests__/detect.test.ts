import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CYCLES, CYCLE_ORDER, DETECTABLE_CYCLES, addCycle, annualise, cycleForGap,
  detectRhythm, nextChargeAfter,
} from "../cadence";
import { addMonths } from "@/lib/holding-period";
import { merchantKey, displayName, domainFrom, foreignAmount, isFetchableHost } from "../normalise";
import { BRANDS, brandDomain } from "../brands";
import { detectSubscriptions, priceChange, type ChargeRow } from "../detect";

/* ---------------------------------------------------------------------------
   THE FALSE POSITIVES ARE THE TESTS.

   Every rejection case below is a real pattern taken from a real card history,
   with the amounts and names changed. They are here because each one was
   detected as a subscription by an earlier version of this code, and a
   subscription tracker that invents subscriptions is worse than none — the
   reader cannot tell which of the fourteen rows is the invented one, so they
   stop trusting all fourteen.

   No real merchant names, amounts or dates: the shape is what carries the test.
--------------------------------------------------------------------------- */

let nextId = 1;
const charge = (
  date: string, amount: number,
  o: { name?: string; description?: string; currency?: string; category?: string | null } = {},
): ChargeRow => ({
  id: nextId++,
  date,
  amount: -Math.abs(amount),
  currency: o.currency ?? "EUR",
  description: o.description ?? o.name ?? "CHARGE",
  counterparty: o.name ?? null,
  categoryId: o.category ?? null,
  accountId: "acc",
});

/** n charges, one per month, on the same day. */
const monthly = (from: string, n: number, amount: number, name: string): ChargeRow[] =>
  Array.from({ length: n }, (_, i) => charge(addMonths(from, i), amount, { name }));

/* ------------------------------- rejections ------------------------------ */

test("a flat-fee car park charged the same amount forty times is not a subscription", () => {
  /* THE MOST DANGEROUS FALSE POSITIVE, and the one that motivated the
     regularity rule. A parking garage bills an identical flat fee, dozens of
     times, and the MEDIAN gap between visits can land on any value at all —
     in the real data it landed on five days. Amount stability alone, which is
     the obvious way to build this, calls it a subscription with high
     confidence. */
  const days = [0, 1, 3, 4, 9, 10, 12, 40, 41, 45, 47, 80, 81, 96, 130, 131, 133];
  const rows = days.map((d) => charge(isoAdd("2026-01-01", d), 9, { name: "CITY PARKING 0091" }));
  assert.deepEqual(detectSubscriptions(rows, "2026-06-01"), [],
    "an irregular flat fee was reported as a recurring subscription");
});

test("a coffee shop visited most weeks is not a weekly subscription", () => {
  // Gaps of 5–9 days, and a real cadence: this is a habit. It is rejected by
  // the charge-count requirement for short cycles plus the amount variation
  // that any real shop produces.
  const days = [0, 6, 13, 21, 26, 34, 40, 48, 55];
  const rows = days.map((d, i) => charge(isoAdd("2026-01-05", d), 4.2 + (i % 3) * 0.8, { name: "A COFFEE BAR" }));
  assert.deepEqual(detectSubscriptions(rows, "2026-04-01"), []);
});

test("three restaurant visits that happen to fall a quarter apart are rejected", () => {
  // The accidental-cadence case. Three points always define two gaps, and two
  // gaps can agree by luck. Rejected because the amounts differ enough to sit
  // in separate price clusters, leaving no cluster with enough charges.
  const rows = [
    charge("2026-01-10", 31.5, { name: "A RESTAURANT" }),
    charge("2026-04-12", 44.0, { name: "A RESTAURANT" }),
    charge("2026-07-09", 27.8, { name: "A RESTAURANT" }),
  ];
  assert.deepEqual(detectSubscriptions(rows, "2026-08-01"), []);
});

test("a gap that lands between two cycles is not rounded into either", () => {
  // 44 days is nearest to monthly and is not monthly. Snapping to the nearest
  // cycle rather than requiring the cycle's own tolerance is the bug this
  // guards: it turned every irregular habit into a subscription.
  assert.equal(cycleForGap(44), null);
  assert.equal(cycleForGap(19), null);
  assert.equal(cycleForGap(63), null);
  assert.equal(cycleForGap(5), null);
  assert.equal(cycleForGap(30), "monthly");
  assert.equal(cycleForGap(28), "monthly");
  assert.equal(cycleForGap(365), "yearly");
  assert.equal(cycleForGap(7), "weekly");
});

test("two charges a month apart are not yet a monthly subscription", () => {
  const r = detectRhythm(["2026-05-01", "2026-06-01"]);
  assert.equal(r.ok, false);
  assert.equal(r.ok === false && r.rejected.reason, "too-few-for-cycle");
});

/* ------------------------------- detections ------------------------------ */

test("a monthly subscription at a steady price is found, with its next charge", () => {
  const rows = monthly("2026-01-20", 6, 25.95, "A STREAMING SERVICE");
  const [s] = detectSubscriptions(rows, "2026-06-25");
  assert.ok(s, "a plain monthly subscription was not detected");
  assert.equal(s.rhythm.cycle, "monthly");
  assert.equal(s.amount, 25.95);
  assert.equal(s.rhythm.dayOfMonth, 20);
  assert.equal(s.nextCharge, "2026-07-20", "the next charge must keep the billing day");
  assert.equal(s.confidence, "high");
  assert.equal(s.lifetimePaid, 25.95 * 6);
});

test("TWO CHARGES A YEAR APART ARE NOT PROPOSED, DELIBERATELY", () => {
  /* This test asserted the opposite first, and changing it was the hardest
     judgement in the feature.

     Two charges is ONE interval, and one interval agrees with itself: the
     regularity score is 1.0 by construction and carries no information. In
     testing that admitted a dozen restaurant meals and coffees as
     "half-yearly subscriptions" because two visits happened to fall six months
     apart — and every one of them looked as confident as the real policies.

     The cost is a genuine annual policy needing three years of history before it
     is proposed, which is exactly why adding one by hand is a first-class
     feature. A missed detection the reader can fix in a dialog beats a list they
     cannot trust. */
  const rows = [
    charge("2025-01-02", 97.34, { name: "AN INSURER" }),
    charge("2026-01-02", 97.34, { name: "AN INSURER" }),
  ];
  assert.deepEqual(detectSubscriptions(rows, "2026-06-01"), []);
});

test("an annual policy IS found from three charges, price rise included", () => {
  /* The shape of a real policy that was being missed: three renewals, the third
     dearer, and the renewal date drifting by nearly a month. The price split it
     into a plateau of two and a plateau of one, and neither had the three
     charges a yearly cycle needs — so nothing was proposed at all, for the
     single most valuable detection in the feature. */
  const rows = [
    charge("2024-01-30", 97.34, { name: "AN INSURER" }),
    charge("2025-01-02", 97.34, { name: "AN INSURER" }),
    charge("2026-01-02", 107.1, { name: "AN INSURER" }),
  ];
  const [s] = detectSubscriptions(rows, "2026-06-01");
  assert.ok(s, "an annual policy whose renewal date drifted was missed");
  assert.equal(s.rhythm.cycle, "yearly");
  assert.equal(s.amount, 107.1);
  assert.equal(s.nextCharge, "2027-01-02");
  const change = priceChange(s)!;
  assert.ok(Math.abs(change.pct - 10.03) < 0.1, `got ${change.pct}`);
  assert.notEqual(s.confidence, "high", "three charges of a yearly cycle is not high confidence");
});

test("three sequential charges at three different prices are NOT a price history", () => {
  /* The guard that makes the fallback above safe. A price that never repeats is
     not a price, and without this the same code path that rescues a real policy
     turns any three ascending restaurant bills into a quarterly subscription. */
  const rows = [
    charge("2026-01-10", 31.5, { name: "A RESTAURANT" }),
    charge("2026-04-12", 44.0, { name: "A RESTAURANT" }),
    charge("2026-07-09", 27.8, { name: "A RESTAURANT" }),
  ];
  assert.deepEqual(detectSubscriptions(rows, "2026-08-01"), []);
});

test("prices that alternate rather than step are not a price history", () => {
  /* A shop where the bill is sometimes one amount and sometimes another. The
     clusters interleave in time, which is what distinguishes them from
     plateaus — the same test the whole file turns on. This one produced a
     "weekly subscription" from a coffee habit. */
  const amounts = [4.2, 5.0, 5.8, 4.2, 5.0, 5.8, 4.2, 5.0, 5.8];
  const rows = amounts.map((a, i) => charge(isoAdd("2026-01-05", i * 7), a, { name: "A COFFEE BAR" }));
  assert.deepEqual(detectSubscriptions(rows, "2026-04-01"), []);
});

test("a series whose charges stopped is marked ended, not proposed as live", () => {
  /* A long history holds every subscription the reader has ever had, and most
     of them are cancelled. "You pay for this" about something cancelled years
     ago is the loudest possible wrong answer. */
  const rows = monthly("2023-01-10", 6, 9.99, "A FORMER SERVICE");
  const [s] = detectSubscriptions(rows, "2026-06-01");
  assert.ok(s);
  assert.equal(s.status, "ended");
  assert.ok(s.overdueDays > 900);

  const live = detectSubscriptions(monthly("2026-01-10", 6, 9.99, "A SERVICE"), "2026-06-20");
  assert.equal(live[0]!.status, "active");
});

test("one missing charge is still active — a debit can be late", () => {
  // The boundary either side of "ended": one skipped charge is a late payment,
  // two is a cancellation.
  const rows = monthly("2026-01-10", 5, 20, "A SERVICE");
  assert.equal(detectSubscriptions(rows, "2026-06-20")[0]!.status, "active");
  assert.equal(detectSubscriptions(rows, "2026-08-01")[0]!.status, "ended");
});

test("an aggregator's own name never becomes a subscription", () => {
  /* Found in testing: a batch of unrelated purchases routed through one
     payment processor became a single confident monthly subscription with a
     large price rise — three wrong statements in one row. The processor is not
     the merchant, so the merchant is read from the description instead. */
  const rows = [
    charge("2026-01-07", 9.99, { name: "PayPal (Europe) S.a r.l. et Cie, S.C.A.", description: "1000000000001/PP.0000.PP/. A Host Company, Ihr Einkauf bei A Host Company" }),
    charge("2026-02-07", 9.99, { name: "PayPal (Europe) S.a r.l. et Cie, S.C.A.", description: "1000000000002/PP.0000.PP/. A Host Company, Ihr Einkauf bei A Host Company" }),
    charge("2026-03-07", 9.99, { name: "PayPal (Europe) S.a r.l. et Cie, S.C.A.", description: "1000000000003/PP.0000.PP/. A Host Company, Ihr Einkauf bei A Host Company" }),
    // Unrelated, same processor, wildly different amounts — must not join in.
    charge("2026-01-19", 118.40, { name: "PayPal (Europe) S.a r.l. et Cie, S.C.A.", description: "1000000000010/. Someone Else, Ihr Einkauf bei Someone Else" }),
    charge("2026-02-23", 31.75, { name: "PayPal (Europe) S.a r.l. et Cie, S.C.A.", description: "1000000000011/. Someone Else, Ihr Einkauf bei Someone Else" }),
  ];
  const found = detectSubscriptions(rows, "2026-03-20");
  assert.equal(found.length, 1);
  assert.match(found[0]!.name, /Host Company/,
    "the payment processor was named as the subscription instead of the merchant");
  assert.equal(found[0]!.rhythm.charges, 3);
});

test("a missed month is a skip, not an irregularity", () => {
  // A failed payment, a pause, or a month nobody imported. Rejecting these
  // would drop exactly the subscriptions worth a second look.
  const rows = [...monthly("2026-01-10", 3, 12, "A SERVICE"), ...monthly("2026-05-10", 3, 12, "A SERVICE")];
  const [s] = detectSubscriptions(rows, "2026-07-01");
  assert.ok(s, "a series with one missing charge was rejected outright");
  assert.equal(s.rhythm.cycle, "monthly");
  assert.equal(s.rhythm.skips, 1);
});

test("a subscription billed on the 31st bills on the 28th in February", () => {
  // setUTCMonth overflows Jan 31 + 1 month into March 3rd, which then drifts
  // every subsequent prediction.
  assert.equal(addMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(addMonths("2024-01-31", 1), "2024-02-29", "a leap year has a 29th");
  assert.equal(nextChargeAfter("2026-01-31", "monthly", "2026-02-01", 31), "2026-02-28");
});

/* --------------------- one merchant, several subscriptions --------------- */

test("TWO CONCURRENT SUBSCRIPTIONS UNDER ONE MERCHANT STAY TWO", () => {
  /* An app store bills several subscriptions under one descriptor. Grouping by
     merchant alone mixes the amounts, the gaps halve, and the result is one
     "subscription" at a price that is neither of them. */
  const rows = [
    ...monthly("2026-01-05", 6, 9.99, "AN APP STORE"),
    ...monthly("2026-01-20", 6, 25.95, "AN APP STORE"),
  ];
  const found = detectSubscriptions(rows, "2026-06-25");
  assert.equal(found.length, 2, "two live subscriptions were collapsed into one");
  assert.deepEqual(found.map((s) => s.amount).sort((a, b) => a - b), [9.99, 25.95]);
  for (const s of found) assert.equal(s.rhythm.cycle, "monthly");
});

test("A PRICE RISE UNDER ONE MERCHANT STAYS ONE SUBSCRIPTION", () => {
  // Same shape as the test above — two amount clusters, one merchant — and the
  // opposite answer, decided only by whether they overlap in time.
  const rows = [
    ...monthly("2025-08-15", 6, 11.99, "A STREAMING SERVICE"),
    ...monthly("2026-02-15", 5, 13.99, "A STREAMING SERVICE"),
  ];
  const found = detectSubscriptions(rows, "2026-06-20");
  assert.equal(found.length, 1, "a price rise was reported as two subscriptions");
  const s = found[0]!;
  assert.equal(s.amount, 13.99, "the current price is the latest plateau, not the average");
  assert.equal(s.priceHistory.length, 2);

  const change = priceChange(s)!;
  assert.equal(change.from, 11.99);
  assert.equal(change.to, 13.99);
  assert.ok(Math.abs(change.pct - 16.68) < 0.1, `got ${change.pct}`);
  assert.equal(change.on, "2026-02-15");
  assert.equal(s.lifetimePaid.toFixed(2), (11.99 * 6 + 13.99 * 5).toFixed(2));
});

test("an old one-off purchase is not absorbed into a live subscription", () => {
  /* THE BUG THAT "MERGE WHEN THE RANGES DO NOT OVERLAP" PRODUCES. A purchase
     from years ago under the same descriptor does not overlap the live
     subscription either, so it was merged — and its dates dragged the
     regularity below the threshold until the real subscription was rejected
     entirely. A merge must not make the rhythm worse. */
  const rows = [
    charge("2023-01-11", 69.99, { name: "AN APP STORE" }),
    charge("2023-01-12", 5.99, { name: "AN APP STORE" }),
    charge("2024-05-19", 0.49, { name: "AN APP STORE" }),
    ...monthly("2026-02-20", 6, 25.95, "AN APP STORE"),
  ];
  const found = detectSubscriptions(rows, "2026-07-25");
  assert.equal(found.length, 1, "the live subscription was lost among the one-offs");
  assert.equal(found[0]!.amount, 25.95);
  assert.equal(found[0]!.priceHistory.length, 1, "one-off purchases became a price history");
  assert.equal(found[0]!.lifetimePaid.toFixed(2), (25.95 * 6).toFixed(2),
    "an unrelated purchase was counted as money paid to this subscription");
});

test("one odd month is not reported as a price change and back again", () => {
  // A pro-rata charge or a one-month add-on. Three plateaus where the middle
  // has a single charge is not two price changes.
  const rows = [
    ...monthly("2026-01-08", 4, 15, "A SERVICE"),
    charge("2026-05-08", 22.5, { name: "A SERVICE" }),
    ...monthly("2026-06-08", 2, 15, "A SERVICE"),
  ];
  const [s] = detectSubscriptions(rows, "2026-07-10");
  assert.ok(s);
  assert.equal(s.amount, 15);
  assert.equal(priceChange(s), null, "a single odd charge was reported as a price change");
});

/* ------------------------- foreign-currency billing --------------------- */

test("A SUBSCRIPTION BILLED ABROAD IS FOUND, AND ITS FX DRIFT IS NOT A PRICE RISE", () => {
  /* Found in testing: a service billed at a fixed foreign amount whose euro
     cost ranged over a factor of two purely from the exchange rate. On the
     euro amount it is not a subscription at all — every charge lands in its
     own price cluster. On the billed amount it is exact. */
  const fx = [0.026, 0.028, 0.028, 0.026, 0.012, 0.011];
  const rows = fx.map((rate, i) => charge(addMonths("2026-01-26", i), 50 * rate, {
    name: "A VIDEO SERVICE",
    description: `A VIDEO SERVICE\n50.00 TRY, 1 TRY = ${rate.toFixed(5)} EUR`,
  }));

  const [s] = detectSubscriptions(rows, "2026-06-28");
  assert.ok(s, "a foreign-billed subscription was not detected at all");
  assert.equal(s.rhythm.cycle, "monthly");
  assert.deepEqual(s.billedIn, { currency: "TRY", amount: 50 });
  assert.equal(s.priceHistory.length, 1, "exchange-rate movement was recorded as a price history");
  assert.equal(priceChange(s), null, "the reader would be told a price rose when only the euro moved");
});

test("the foreign leg is read off the row, or not claimed at all", () => {
  assert.deepEqual(foreignAmount("SHOP\n20.95 GBP, 1 GBP = 1.16420 EUR"), { amount: 20.95, currency: "GBP" });
  assert.deepEqual(foreignAmount("SHOP\n504.00 PLN, 1 PLN = 0.23704 EUR"), { amount: 504, currency: "PLN" });
  assert.equal(foreignAmount("SHOP LONDON, GB"), null);
  // The currency must be the SAME on both sides, or the line is not a rate.
  assert.equal(foreignAmount("SHOP\n20.95 GBP, 1 USD = 1.1 EUR"), null);
});

/* ------------------------------ normalising ----------------------------- */

test("the same merchant under different descriptors groups together", () => {
  const key = merchantKey("A SHOP");
  assert.equal(merchantKey("A SHOP BERLIN, DE"), merchantKey("A SHOP BERLIN"));
  assert.equal(merchantKey("A Shop GmbH"), key);
  assert.equal(merchantKey("A SHOP · SOMEONE"), key, "the cardholder suffix must not split a group");
  assert.equal(merchantKey("A SHOP 0091827364"), key, "a terminal id must not split a group");
  assert.equal(merchantKey("A Shop GmbH & Co. KG"), key);
});

test("a payment processor prefix is stripped so the merchant is what groups", () => {
  // Without this every charge routed through one aggregator collapses into a
  // single enormous fake subscription.
  assert.equal(merchantKey("GOOGLE *A SERVICE"), merchantKey("A SERVICE"));
  assert.equal(merchantKey("PAYPAL *A SERVICE"), merchantKey("A SERVICE"));
  assert.equal(merchantKey("SP A SERVICE"), merchantKey("A SERVICE"));
  // And it must not eat the start of a name that merely begins with those
  // letters — the separator is required.
  assert.equal(merchantKey("SPAR MARKET"), "spar market");
});

test("stripping never produces an empty key", () => {
  // A merchant whose entire name is a legal form. An empty key would silently
  // merge it with every other empty one.
  assert.equal(merchantKey("GmbH"), "gmbh");
  assert.equal(merchantKey("0000000"), "0000000");
});

test("the display name is the commonest form, unshouted", () => {
  assert.equal(displayName(["A SHOP BERLIN", "A SHOP BERLIN", "A SHOP"]), "A Shop Berlin");
  assert.equal(displayName(["Netflix", "Netflix"]), "Netflix", "a mixed-case name is left alone");
  assert.equal(displayName(["A SHOP · SOMEONE"]), "A Shop", "the cardholder is not part of the name");
});

test("a domain is taken only when the bank printed one", () => {
  assert.equal(domainFrom("APPLE.COM/BILL CORK"), "apple.com");
  assert.equal(domainFrom("NANDOS.CO.UK LONDON"), "nandos.co.uk");
  // NOTHING IS GUESSED. A wrong logo is a confident lie in the most prominent
  // place on the row, so a merchant with no printed domain gets none.
  assert.equal(domainFrom("OF"), null);
  assert.equal(domainFrom("A STREAMING SERVICE"), null);
});

/* ----------------------------- housekeeping ----------------------------- */

test("no detection ever returns a non-finite figure", () => {
  // NaN and Infinity reaching a screen where a value belongs is a bug the
  // whole app has a rule against.
  const rows = [...monthly("2026-01-01", 4, 0, "A FREE TIER"), ...monthly("2026-01-15", 3, 9.99, "A SERVICE")];
  for (const s of detectSubscriptions(rows, "2026-05-01")) {
    for (const n of [s.amount, s.lifetimePaid, s.rhythm.regularity, s.overdueDays]) {
      assert.ok(Number.isFinite(n), `${s.name} produced ${n}`);
    }
  }
});

/** Add days to an ISO date, for building fixtures. */
function isoAdd(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

/* -------------------------------- brands --------------------------------- */

test("a well-known service gets its logo from its name alone", () => {
  /* "Youtube Premium" typed by hand carried no domain and rendered as a grey
     letter Y. A curated list is the right answer here and was the WRONG answer
     for currencies — there the runtime already ships ISO 4217, and any copy
     would be a worse version of something authoritative. There is no registry of
     consumer subscriptions, so the choice is a list or nothing. */
  assert.equal(brandDomain("Youtube Premium"), "youtube.com");
  assert.equal(brandDomain("Netflix"), "netflix.com");
  assert.equal(brandDomain("Spotify Family"), "spotify.com");
  assert.equal(brandDomain("apple one"), "apple.com");
  // Longest key first, so a more specific brand beats a prefix of it.
  assert.equal(brandDomain("Prime Video"), "primevideo.com");
});

test("a brand must START the name, not merely appear in it", () => {
  // Otherwise a bar called "Netflix and Chill" wears Netflix's logo — a small
  // confident lie in the most prominent place on the row.
  assert.equal(brandDomain("Netflix and Chill Bar"), "netflix.com");
  assert.equal(brandDomain("The Netflix Cafe"), null);
  assert.equal(brandDomain("Spotifyx Media"), null, "a word boundary is required");
  assert.equal(brandDomain("Applebees"), null);
  assert.equal(brandDomain("Of"), null, "an unrecognised name gets a letter mark");
  assert.equal(brandDomain(""), null);
});

test("every brand host is a plausible fetchable domain", () => {
  /* The list feeds a server-side fetch, so a typo in it would be a request to
     something unintended. Cheap to assert across the whole table. */
  for (const [key, host] of Object.entries(BRANDS)) {
    assert.ok(isFetchableHost(host), `${key} -> ${host} is not a fetchable host`);
    assert.equal(host, host.toLowerCase(), `${key} -> ${host} must be lowercase`);
  }
});

/* --------------------------- multi-year billing -------------------------- */

test("two- and three-yearly cycles annualise and step correctly", () => {
  // Domain renewals, some policies, a German TÜV. The cycle a reader is least
  // likely to remember, which is exactly why recording it is worth something.
  assert.equal(CYCLES["two-yearly"].perYear, 0.5);
  assert.equal(annualise(120, "two-yearly"), 60);
  assert.ok(Math.abs(annualise(120, "three-yearly") - 40) < 1e-9);

  assert.equal(addCycle("2026-03-15", "two-yearly"), "2028-03-15");
  assert.equal(addCycle("2026-03-15", "three-yearly"), "2029-03-15");
  // Leap day, which is where a naive day-count implementation drifts.
  assert.equal(addCycle("2024-02-29", "two-yearly"), "2026-02-28");
});

test("MULTI-YEAR CYCLES ARE NEVER INFERRED, only entered", () => {
  /* Three charges is the evidence bar, so a two-year cycle would need four to
     six years of history. Almost nobody has that — but "three charges to one
     merchant spread over six years" is the commonest shape in a long history,
     and a couple of those will land near a two-year rhythm by luck. Including
     them could not find real ones and would manufacture fake ones. */
  assert.equal(cycleForGap(730), null, "a two-year gap must not be claimed as a cycle");
  assert.equal(cycleForGap(1095), null);
  assert.ok(!DETECTABLE_CYCLES.includes("two-yearly"));
  assert.ok(!DETECTABLE_CYCLES.includes("three-yearly"));

  // And end to end: three charges two years apart are not a subscription.
  const rows = [
    charge("2020-06-01", 89, { name: "A DOMAIN REGISTRAR" }),
    charge("2022-06-01", 89, { name: "A DOMAIN REGISTRAR" }),
    charge("2024-06-01", 89, { name: "A DOMAIN REGISTRAR" }),
  ];
  assert.deepEqual(detectSubscriptions(rows, "2026-01-01"), []);
});

test("every cycle the picker offers can be stepped and annualised", () => {
  /* The guard against adding a cycle and missing a call site. There were THREE
     copies of "step one cycle forward" — this file, the deadline engine and the
     add dialog — and the dialog's had a `default:` that would have silently
     treated a two-yearly subscription as monthly, with no type error to catch
     it. They are one function now; this asserts the table stays complete. */
  for (const cycle of CYCLE_ORDER) {
    const spec = CYCLES[cycle];
    assert.ok(spec, `${cycle} has no spec`);
    assert.ok(spec.perYear > 0, `${cycle} has no annualisation factor`);
    const next = addCycle("2026-01-15", cycle);
    assert.match(next, /^\d{4}-\d{2}-\d{2}$/, `${cycle} did not step to a date`);
    assert.ok(next > "2026-01-15", `${cycle} stepped backwards`);
  }
});
