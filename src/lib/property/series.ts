import { CYCLES, addDays, today } from "@/lib/subscriptions/cadence";
import { detectSubscriptions, type ChargeRow, type Candidate } from "@/lib/subscriptions/detect";

/* ---------------------------------------------------------------------------
   Instalments owed to a seller, found in a payment history.

   THIS IS A THIN LAYER OVER `detectSubscriptions`, AND THE TICKET SAID IT COULD
   NOT BE. The claim was that an index-linked series never repeats an amount, so
   the subscription detector's (merchant, price) grain rejects it by
   construction, and a second detector with a (counterparty, rhythm) grain was
   needed.

   MEASURED, AND IT IS NOT TRUE. The reader's real series — six payments to a
   Brazilian developer, rising every month, with a skipped month and a balloon
   in the middle — is found by `detectSubscriptions` at high confidence. Ramps
   were then constructed up to 65% total drift over eighteen months, and it found
   every one. The price clustering tolerates a ramp far better than the ticket
   assumed, so a second rhythm engine would have been a second definition of
   "monthly" in one codebase, justified by a premise that does not hold.

   THE REAL REASON THE SERIES WAS INVISIBLE IS THE SOURCE, NOT THE GRAIN. Those
   charges are categorised in the `invest` bucket, and `eligibleCharges` excludes
   that bucket on purpose — an instalment that buys an asset is not spending, and
   that exclusion is right. So the rows never reached the detector in production.
   This file reads them from the property scan instead, which has no bucket
   filter, and hands them to the detector that already existed.

   WHAT IS ACTUALLY ADDED HERE, and it is small on purpose:

     A FALLING SERIES IS A VARYING BILL. Electricity, water, a usage invoice.
     Rising or level is a plan; falling is a bill, and calling a bill an
     instalment would put somebody's utilities in their property's purchase
     price.

     AN OFF-LEVEL CHARGE IS NOT PART OF THE RAMP. A developer takes the monthly
     instalment and, in the same week, a handover top-up five times the size. The
     subscription detector folds it into the series and reports a plan whose
     figures nobody can reconcile. It is split out and NAMED — `top-up` and
     `handover` are instalment kinds in their own right, and the reader needs to
     see it to record it.

     THE IMPLIED RATE, computed here in TypeScript. It is what the reader checks
     against their contract, so it comes from arithmetic that can be read.
--------------------------------------------------------------------------- */

export type SeriesCharge = { id: number; date: string; amount: number };

/** A run of payments that looks like money owed to a seller. */
export type InstalmentProposal = {
  /** Stable across re-runs: what a dismissal is recorded against. */
  key: string;
  name: string;
  currency: string;
  cycle: string;
  /** How the cycle reads in a sentence: "a month". */
  every: string;
  /** Members, oldest first, as positive magnitudes. */
  charges: SeriesCharge[];
  first: string;
  last: string;
  /** The most recent instalment — what the next one is indexed up from. */
  latestAmount: number;
  /** Growth per period, per cent. Zero on a level plan. */
  impliedRatePct: number;
  /** True when the amount moves, which is what makes the figure a contract one. */
  indexed: boolean;
  /** Charges to the same counterparty that are not part of the ramp. */
  excluded: SeriesCharge[];
  /** Predicted from the rhythm, never observed. */
  nextDue: string;
};

/**
 * How far off the running level a charge may be and still belong.
 *
 * Wide on purpose. An indexed series climbs a long way over years, and the job
 * is to exclude a payment of a DIFFERENT KIND, not to police indexation.
 * Measured against the median so one balloon cannot drag the level it is judged
 * against.
 */
const OFF_LEVEL = { low: 0.4, high: 2.5 };

/**
 * How far a charge may fall below its predecessor and still count as level.
 *
 * NOT ZERO: a construction index can post a small negative month, and a rounding
 * difference between two exports is not a fall. Small, though — a series that
 * genuinely drops is a bill, not a plan.
 */
const FALL_TOLERANCE = 0.005;

const median = (ns: number[]): number => {
  const s = [...ns].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Non-decreasing, allowing for index wobble. */
export function isRamp(amounts: number[]): boolean {
  for (let i = 1; i < amounts.length; i++) {
    if (amounts[i]! < amounts[i - 1]! * (1 - FALL_TOLERANCE)) return false;
  }
  return true;
}

/**
 * Growth per period, first to last.
 *
 * The geometric mean, because indexation compounds: 100 → 110 → 121 is 10% a
 * period, and averaging the two absolute rises gives 10.5, which is wrong and is
 * the easy thing to write.
 */
export function impliedRate(amounts: number[]): number {
  const first = amounts[0], last = amounts.at(-1);
  const periods = amounts.length - 1;
  if (periods < 1 || first === undefined || last === undefined || first <= 0) return 0;
  return (Math.pow(last / first, 1 / periods) - 1) * 100;
}

/** Split a candidate's charges into the ramp and everything off its level. */
function splitOffLevel(rows: ChargeRow[], candidate: Candidate) {
  const mine = rows.filter((r) => candidate.transactionIds.includes(r.id))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const level = median(mine.map((r) => Math.abs(r.amount)));

  const charges: SeriesCharge[] = [];
  const excluded: SeriesCharge[] = [];
  for (const r of mine) {
    const amount = round2(Math.abs(r.amount));
    const ratio = level > 0 ? amount / level : 1;
    (ratio < OFF_LEVEL.low || ratio > OFF_LEVEL.high ? excluded : charges)
      .push({ id: r.id, date: r.date, amount });
  }
  return { charges, excluded };
}

/**
 * Every run of charges that looks like an instalment plan.
 *
 * `asOf` is a parameter rather than a call to the clock, so a test asserts on a
 * fixed date. The cost detector next door takes none because it needs none;
 * whether a series is still running is genuinely a question about now.
 */
export function detectInstalmentSeries(rows: ChargeRow[], asOf = today()): InstalmentProposal[] {
  /* MONEY OUT ONLY, AND GUARDED HERE RATHER THAN LEFT TO THE CALLER.
     `detectSubscriptions` does not check the sign — production filters it in
     SQL before the rows ever arrive — so handing it refunds produces a tidy
     "plan" made entirely of money coming back. A pure function that is only
     correct when its caller remembers something is a trap for the second
     caller. */
  const outflows = rows.filter((r) => r.amount < 0);

  const out: InstalmentProposal[] = [];

  for (const candidate of detectSubscriptions(outflows, asOf)) {
    const { charges, excluded } = splitOffLevel(outflows, candidate);
    /* Two charges is one interval, and one interval agrees with itself. The
       cadence table already refuses that; this refuses it again after the
       balloon has been taken out, because removing one can drop a series below
       the bar it originally cleared. */
    if (charges.length < CYCLES[candidate.rhythm.cycle].minCharges) continue;

    const amounts = charges.map((c) => c.amount);
    if (!isRamp(amounts)) continue;

    const ratePct = round2(impliedRate(amounts));
    const last = charges.at(-1)!;
    out.push({
      key: `series:${candidate.key}`,
      name: candidate.name,
      currency: candidate.currency,
      cycle: candidate.rhythm.cycle,
      every: CYCLES[candidate.rhythm.cycle].adverb,
      charges,
      first: charges[0]!.date,
      last: last.date,
      latestAmount: last.amount,
      impliedRatePct: ratePct,
      /* A plan whose figure never moves is a fixed one, and saying "contract
         figure" about it would drain the phrase of meaning where it matters. */
      indexed: ratePct > 0,
      excluded,
      nextDue: addDays(last.date, Math.round(CYCLES[candidate.rhythm.cycle].days)),
    });
  }

  /* RISING FIRST, THEN LARGEST. Driven against the real database this proposes
     twenty runs, of which one is the developer the reader is looking for; the
     rest are a phone bill, two insurers and a bank fee. Nothing here can know
     which payee is a property developer — that is the reader's knowledge, not
     the app's — so the noise cannot be filtered away honestly, and an amount
     threshold would just be a guess wearing a number.

     What CAN be done is put the likely one first. An amount that moves is the
     signal this whole feature exists for: a level run already has a home in the
     subscription list, and an indexed one has none. So indexed runs sort above
     level ones, and within each, the largest first. */
  return out.sort((a, b) =>
    Number(b.indexed) - Number(a.indexed)
    || b.latestAmount - a.latestAmount
    || a.key.localeCompare(b.key));
}
