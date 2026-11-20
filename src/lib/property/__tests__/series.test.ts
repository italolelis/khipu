import assert from "node:assert/strict";
import { test } from "node:test";
import { detectSubscriptions, type ChargeRow } from "@/lib/subscriptions/detect";
import { detectInstalmentSeries, impliedRate, isRamp } from "../series";

/* ---------------------------------------------------------------------------
   Instalments owed to a seller, found in a payment history.

   THE TICKET SAID THIS NEEDED A SECOND DETECTOR, AND IT DID NOT. The premise was
   that an index-linked series never repeats an amount, so `detectSubscriptions`
   rejects it by construction. The first test here is the measurement that
   disproved it, kept as a test rather than written up and thrown away — because
   the next person to read the two files side by side will have the same idea,
   and a paragraph asserting "we checked" is worth much less than a test that
   fails if the claim stops being true.

   What is actually added on top is small and is what the rest of the file tests:
   a falling series is a bill rather than a plan, a balloon is not part of the
   ramp, and the implied rate is arithmetic the reader can check.
--------------------------------------------------------------------------- */

let nextId = 1;
const row = (date: string, amount: number, who = "EXEMPLO EMPREENDIMENTOS SPE LTDA"): ChargeRow => ({
  id: nextId++, date, amount: -Math.abs(round2(amount)), currency: "BRL",
  description: `Pagamento de boleto efetuado - ${who}`, counterparty: who,
  categoryId: null, accountId: "acct-1",
});

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Monthly charges on the 12th, growing by `pct` a month. */
function ramp(months: number, from: number, pct: number, who?: string): ChargeRow[] {
  return Array.from({ length: months }, (_, i) => {
    const m = String((i % 12) + 1).padStart(2, "0");
    return row(`${2025 + Math.floor(i / 12)}-${m}-12`, from * Math.pow(1 + pct / 100, i), who);
  });
}

const ASOF = "2026-07-01";

/** Six invented payments of the shape a real plan has: a skipped month, a balloon on an instalment day. */
const REAL = (): ChargeRow[] => [
  row("2026-01-12", 1_850.40), row("2026-02-12", 1_856.95), row("2026-04-10", 1_871.20),
  row("2026-05-12", 9_400.00), row("2026-05-12", 1_883.64), row("2026-06-12", 1_899.06),
];

test("THE SUBSCRIPTION DETECTOR ALREADY SEES AN INDEXED SERIES", () => {
  /* THE MEASUREMENT THAT RE-SCOPED THIS TICKET. The ticket asserted the opposite
     in as many words: "an index-linked series never repeats an amount, so that
     precondition can never hold". It does hold. The reference series is found at high
     confidence, and constructed ramps up to 65% total drift are found too.

     This is a test rather than a note because it is the load-bearing fact under
     the decision NOT to write a second rhythm engine. If it ever stops being
     true, that decision needs revisiting, and this is what will say so. */
  const found = detectSubscriptions(REAL(), ASOF);
  assert.equal(found.length, 1, "the reference series is one candidate");
  assert.equal(found[0]!.rhythm.cycle, "monthly");
  assert.equal(found[0]!.confidence, "high");

  for (const [months, pct] of [[12, 2], [24, 1.5], [18, 3]] as Array<[number, number]>) {
    const drift = Math.pow(1 + pct / 100, months - 1);
    assert.equal(
      detectSubscriptions(ramp(months, 2_000, pct), "2027-06-01").length, 1,
      `a ${Math.round((drift - 1) * 100)}% ramp over ${months} months was not found`,
    );
  }
});

test("the reference series becomes an instalment plan, with the balloon taken out of it", () => {
  const [plan] = detectInstalmentSeries(REAL(), ASOF);
  assert.ok(plan, "proposed");
  assert.equal(plan!.cycle, "monthly");
  assert.equal(plan!.charges.length, 5, "five instalments");
  assert.deepEqual(
    plan!.excluded.map((c) => c.amount), [9_400.00],
    "and the balloon is named rather than folded into the ramp",
  );
  assert.equal(plan!.latestAmount, 1_899.06);
  assert.equal(plan!.currency, "BRL");
  assert.ok(plan!.indexed, "the amount moves, so the figure is a contract one");
  assert.ok(
    plan!.impliedRatePct > 0 && plan!.impliedRatePct < 1,
    `a fraction of a per cent a month: ${plan!.impliedRatePct}`,
  );
});

test("a falling series is a varying bill, not a plan", () => {
  /* Calling a utility bill an instalment plan would put somebody's electricity
     into their property's purchase price. */
  const falling = ramp(6, 2_000, 0).map((r, i) => ({ ...r, amount: -(2_000 - i * 60) }));
  assert.deepEqual(detectInstalmentSeries(falling, ASOF), []);
});

test("a level series is still a plan, and says it is not indexed", () => {
  /* A non-indexed instalment plan is a real thing — the reader has a German
     developer taking a fixed amount monthly. It is proposed, but "contract
     figure" is not said about it, because saying it everywhere would drain the
     phrase of meaning on the rows where it matters. */
  const [plan] = detectInstalmentSeries(ramp(6, 447, 0), ASOF);
  assert.ok(plan, "proposed");
  assert.equal(plan!.impliedRatePct, 0);
  assert.equal(plan!.indexed, false);
});

test("removing the balloon can drop a series below the bar, and then it is not proposed", () => {
  /* MUTATION TARGET. The charge count is re-checked AFTER the off-level split,
     because taking one out can leave too few to establish a rhythm — and the
     rhythm was measured on the set that included it. */
  const rows = [
    row("2026-01-12", 2_000), row("2026-02-12", 2_010), row("2026-03-12", 2_020),
    row("2026-04-12", 40_000),
  ];
  const found = detectInstalmentSeries(rows, ASOF);
  assert.equal(found.length, 1, "three still clears monthly's minimum of three");

  const thinner = [row("2026-01-12", 2_000), row("2026-02-12", 2_010), row("2026-03-12", 90_000)];
  assert.deepEqual(
    detectInstalmentSeries(thinner, ASOF), [],
    "two does not, once the balloon is out",
  );
});

test("the implied rate compounds", () => {
  assert.equal(round2(impliedRate([100, 110, 121])), 10, "not 10.5, which averaging the rises gives");
  assert.equal(impliedRate([100]), 0, "one charge is no periods");
  assert.equal(impliedRate([]), 0);
  assert.equal(impliedRate([0, 50]), 0, "no dividing by a zero first amount");
  assert.equal(detectInstalmentSeries(ramp(6, 2_000, 1.5), ASOF)[0]!.impliedRatePct, 1.5);
});

test("isRamp tolerates index wobble but not a real fall", () => {
  assert.equal(isRamp([100, 100, 100]), true, "level is non-decreasing");
  assert.equal(isRamp([100, 99.8, 101]), true, "a fractional dip is rounding");
  assert.equal(isRamp([100, 90, 120]), false, "ten per cent down is a different kind of bill");
  assert.equal(isRamp([100]), true);
});

test("a rising run sorts above a larger level one", () => {
  /* Driven against a real database this proposes many runs and one is the
     developer. Nothing can know which payee that is, so the ordering has to do
     the work: an amount that moves is the signal, because a level run already
     has a home in the subscription list and an indexed one has none. Asserted
     with the level run DELIBERATELY LARGER, or sorting by amount alone would
     pass this and the point would be untested. */
  const rows = [...ramp(5, 400, 1.2), ...ramp(5, 9_000, 0, "Beispiel Grundbesitz GmbH")];
  const found = detectInstalmentSeries(rows, ASOF);
  assert.equal(found.length, 2);
  assert.match(found[0]!.name, /Empreendimento/i, "the rising one, though it is the smaller");
  assert.equal(found[0]!.indexed, true);
  assert.equal(found[1]!.indexed, false);
});

test("two rising runs sort largest first", () => {
  const rows = [...ramp(5, 2_000, 1.2), ...ramp(5, 400, 1.2, "Beispiel Grundbesitz GmbH")];
  const found = detectInstalmentSeries(rows, ASOF);
  assert.ok(found[0]!.latestAmount > found[1]!.latestAmount);
});

test("money coming in is never an instalment", () => {
  const refunds = ramp(6, 2_000, 1.5).map((r) => ({ ...r, amount: Math.abs(r.amount) }));
  assert.deepEqual(detectInstalmentSeries(refunds, ASOF), []);
});

test("the next one is predicted from the rhythm", () => {
  const [plan] = detectInstalmentSeries(REAL(), ASOF);
  assert.equal(plan!.last, "2026-06-12");
  assert.equal(plan!.nextDue, "2026-07-12", "a month on from the last, not from today");
  assert.equal(plan!.every, "a month", "and it reads as a sentence");
});
