/* ---------------------------------------------------------------------------
   Is this a rhythm, or is it a habit?

   That is the only question this file answers, and getting it wrong in the
   generous direction is what makes a subscription tracker untrustworthy. Told
   you pay for something you do not, a reader stops believing the whole list —
   so the bar for "recurring" is set by what FAILS it.

   Measured against real card history, the things that look periodic and are
   not: a parking garage charging the same flat €9 forty-two times, a coffee
   shop visited most weeks, a lunch place at a round price. Each produced a
   plausible median gap. Three rules kill all of them:

   1. THE GAP MUST LAND ON A CALENDAR CYCLE — one of `DETECTABLE_CYCLES`, and
      nothing else. Real billing runs on a calendar because invoicing systems
      do. A median gap of 5, 15, 19 or 44 days is a habit, however consistent it
      looks. Longer cycles than yearly EXIST and are supported, but cannot be
      inferred; the reason is on `DETECTABLE_CYCLES`.

   2. MOST GAPS, NOT THE MEDIAN GAP. The median is a single number and a
      scatter of visits can hit any value by luck. Requiring that most of the
      intervals land where the cycle predicts is what a habit cannot fake:
      parking gaps are 1, 2, 44, 3 and only their midpoint looks like a week.

   3. SHORT CYCLES NEED MORE EVIDENCE. Three charges a month apart is a
      subscription. Three charges a week apart is a fortnight of lunches. So
      the required number of charges rises as the cycle shortens.

   A SKIPPED CHARGE IS STILL THE SAME RHYTHM. A gap of two months in a monthly
   series means one charge is missing — a failed payment, a pause, or a month
   nobody imported. Treating that as irregular would reject exactly the
   subscriptions worth looking at, so whole multiples of the cycle count as
   consistent and are reported separately as skips.
--------------------------------------------------------------------------- */

/* `addMonths` used to live here as well as in `property/schedule.ts` — the same
   algorithm and the same comment about the 31st of January, twice. It is in
   `holding-period.ts` now, which is where this app defines what a day is. */
import { addMonths } from "@/lib/holding-period";

export type Cycle =
  | "weekly" | "fortnightly" | "monthly" | "quarterly" | "half-yearly" | "yearly"
  | "two-yearly" | "three-yearly";

export type CycleSpec = {
  /** Nominal length. Months are 30.44 days because that is the year over 12. */
  days: number;
  /**
   * How far a charge may land from where the cycle predicts, in days.
   *
   * Monthly is ±5 rather than ±1 for two reasons that both show up in real
   * data: month lengths differ by three days, and a direct debit due on a
   * Sunday posts on the Monday. Yearly is ±25 because an annual renewal is
   * frequently "the first working week of the month" rather than a date.
   */
  tolerance: number;
  /** Charges needed before this cycle may be claimed at all. See rule 3. */
  minCharges: number;
  /** Billings a year — the multiplier for annualising a charge. */
  perYear: number;
  label: string;
  /** Adjective for a per-charge amount: "€9.99 monthly". */
  adverb: string;
};

export const CYCLES: Record<Cycle, CycleSpec> = {
  /* Weekly and fortnightly are anchored to a WEEKDAY, so real billing on those
     cycles is exact — a tolerance wide enough to be generous is wide enough to
     swallow habits. At ±2 a five-day gap counted as weekly, which is how a car
     park visited every few days acquired a cycle. ±1 covers a settlement
     slipping a day and nothing else. */
  weekly: { days: 7, tolerance: 1, minCharges: 6, perYear: 52, label: "Weekly", adverb: "a week" },
  fortnightly: { days: 14, tolerance: 2, minCharges: 5, perYear: 26, label: "Fortnightly", adverb: "a fortnight" },
  monthly: { days: 30.44, tolerance: 5, minCharges: 3, perYear: 12, label: "Monthly", adverb: "a month" },
  quarterly: { days: 91.31, tolerance: 10, minCharges: 3, perYear: 4, label: "Quarterly", adverb: "a quarter" },
  /* THREE CHARGES, NOT TWO, and the tolerance is wide.

     Two charges is one interval, and one interval always agrees with itself —
     regularity is 1.0 by construction and means nothing. Against real data that
     admitted a dozen restaurant meals and coffees as "half-yearly
     subscriptions" purely because two visits happened to fall six months apart.
     Requiring three intervals of evidence removed every one of them.

     The cost is that an annual policy needs three years of history before it is
     proposed, which is why adding one by hand is a first-class feature rather
     than a fallback.

     The tolerance is then wide because annual renewals MOVE: a real policy was
     missed at ±25 days because its renewal shifted from late January to the 2nd
     of the month, a gap of 338 days. Anything from 330 to 400 is a year. */
  "half-yearly": { days: 182.62, tolerance: 20, minCharges: 3, perYear: 2, label: "Half-yearly", adverb: "six months" },
  yearly: { days: 365.25, tolerance: 35, minCharges: 3, perYear: 1, label: "Yearly", adverb: "a year" },
  /* MULTI-YEAR BILLING IS REAL — domain renewals, some policies, a German TÜV —
     and it is the cycle a reader is least likely to remember, which is exactly
     why it is worth recording. See `DETECTABLE_CYCLES` for why these are
     entered by hand and never inferred. */
  "two-yearly": { days: 730.5, tolerance: 60, minCharges: 3, perYear: 0.5, label: "Every 2 years", adverb: "two years" },
  "three-yearly": { days: 1095.75, tolerance: 90, minCharges: 3, perYear: 1 / 3, label: "Every 3 years", adverb: "three years" },
};

/** Every cycle, in the order a picker should offer them. */
export const CYCLE_ORDER: Cycle[] = [
  "weekly", "fortnightly", "monthly", "quarterly", "half-yearly", "yearly",
  "two-yearly", "three-yearly",
];

/**
 * The cycles detection is allowed to infer. Deliberately not all of them.
 *
 * THREE CHARGES IS THE EVIDENCE BAR, and for a two-year cycle that means four to
 * six years of history; for three-yearly, six to nine. Almost nobody has that,
 * so including them could not find real ones — but it could manufacture fake
 * ones, because "three charges to the same merchant spread over six years" is
 * the single most common shape in a long history. Every restaurant visited three
 * times qualifies, and a couple of them will land near a two-year rhythm by luck.
 *
 * So the long cycles are supported everywhere a reader can TELL us about them —
 * the picker, the forecast, the deadline arithmetic — and never guessed. Which is
 * the same rule as the notice period: what only the contract knows, the contract
 * has to supply.
 */
export const DETECTABLE_CYCLES: Cycle[] = [
  "weekly", "fortnightly", "monthly", "quarterly", "half-yearly", "yearly",
];

/**
 * How much of the evidence has to agree before a rhythm is claimed.
 *
 * At 0.7 a monthly series may miss one interval in three and still count,
 * which covers a genuinely late charge. Below about 0.6 the parking garages
 * come back.
 */
export const MIN_REGULARITY = 0.7;

/** Gaps up to this many cycles long still count as the same rhythm. */
const MAX_SKIP = 3;

/* ------------------------------- dates ---------------------------------- */

/* Everything here is YYYY-MM-DD and stays in UTC. `new Date("2026-03-01")`
   parses as midnight UTC but `new Date(2026, 2, 1)` is midnight LOCAL, and
   mixing the two puts a charge on the wrong day for anyone west of Greenwich —
   which then shifts a gap by one and moves a day-of-month by one. */

export const dayMs = 86_400_000;

export function toUtc(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y!, (m ?? 1) - 1, d ?? 1);
}

export function fromUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export const daysBetween = (a: string, b: string) => Math.round((toUtc(b) - toUtc(a)) / dayMs);

export const today = () => new Date().toISOString().slice(0, 10);

export function addDays(iso: string, days: number): string {
  return fromUtc(toUtc(iso) + days * dayMs);
}

/** One cycle forward, on the calendar rather than in days where it matters. */
export function addCycle(iso: string, cycle: Cycle, times = 1): string {
  switch (cycle) {
    case "weekly": return addDays(iso, 7 * times);
    case "fortnightly": return addDays(iso, 14 * times);
    case "monthly": return addMonths(iso, times);
    case "quarterly": return addMonths(iso, 3 * times);
    case "half-yearly": return addMonths(iso, 6 * times);
    case "yearly": return addMonths(iso, 12 * times);
    case "two-yearly": return addMonths(iso, 24 * times);
    case "three-yearly": return addMonths(iso, 36 * times);
  }
}

/* ------------------------------- rhythm --------------------------------- */

export type Rhythm = {
  cycle: Cycle;
  /** Fraction of gaps that landed where the cycle predicts, skips included. */
  regularity: number;
  /** Gaps that were a whole multiple of the cycle — charges that went missing. */
  skips: number;
  /** The most common day of the month, when one charge in a month is the rule. */
  dayOfMonth: number | null;
  /** As observed, for display: "about every 30 days". */
  medianGapDays: number;
  charges: number;
};

/** Why a set of dates was rejected, so the UI can say something better than no. */
export type RhythmRejection =
  | { reason: "too-few"; charges: number }
  | { reason: "no-cycle"; medianGapDays: number }
  | { reason: "irregular"; cycle: Cycle; regularity: number }
  | { reason: "too-few-for-cycle"; cycle: Cycle; charges: number; needed: number };

export type RhythmResult =
  | { ok: true; rhythm: Rhythm }
  | { ok: false; rejected: RhythmRejection };

const median = (ns: number[]): number => {
  const s = [...ns].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

/**
 * Snap an observed gap to the cycle it is closest to, or nothing.
 *
 * Deliberately NOT "nearest cycle" — a 44-day gap is nearest to monthly and is
 * not monthly. It has to be within that cycle's own tolerance, which is what
 * makes 15, 19, 44 and 63 days return null instead of being rounded into a
 * category they do not belong to.
 */
export function cycleForGap(gapDays: number): Cycle | null {
  for (const cycle of DETECTABLE_CYCLES) {
    const spec = CYCLES[cycle];
    if (Math.abs(gapDays - spec.days) <= spec.tolerance) return cycle;
  }
  return null;
}

/**
 * The rhythm behind a set of charge dates, or the reason there isn't one.
 *
 * Dates must be sorted ascending and hold one entry per charge. Two rows on
 * the same day are collapsed first: a merchant that bills as several lines
 * produces gaps of zero, which drags the median to nothing and makes anything
 * look weekly. (The same trap is documented for dividends in lib/dividends.)
 */
export function detectRhythm(dates: string[]): RhythmResult {
  const unique = [...new Set(dates)].sort();
  if (unique.length < 2) return { ok: false, rejected: { reason: "too-few", charges: unique.length } };

  const gaps: number[] = [];
  for (let i = 1; i < unique.length; i++) gaps.push(daysBetween(unique[i - 1]!, unique[i]!));

  const medianGapDays = median(gaps);
  const cycle = cycleForGap(medianGapDays);
  if (!cycle) return { ok: false, rejected: { reason: "no-cycle", medianGapDays } };

  const spec = CYCLES[cycle];
  if (unique.length < spec.minCharges) {
    return {
      ok: false,
      rejected: { reason: "too-few-for-cycle", cycle, charges: unique.length, needed: spec.minCharges },
    };
  }

  /* A gap is consistent if it is one cycle, or a whole small number of cycles
     with a charge missing in between. Tolerance grows with the multiple
     because the drift accumulates: two monthly periods can be 59 or 62 days. */
  let consistent = 0;
  let skips = 0;
  for (const gap of gaps) {
    for (let k = 1; k <= MAX_SKIP; k++) {
      if (Math.abs(gap - spec.days * k) <= spec.tolerance * k) {
        consistent++;
        if (k > 1) skips += k - 1;
        break;
      }
    }
  }
  const regularity = consistent / gaps.length;
  if (regularity < MIN_REGULARITY) {
    return { ok: false, rejected: { reason: "irregular", cycle, regularity } };
  }

  return {
    ok: true,
    rhythm: { cycle, regularity, skips, dayOfMonth: modeDayOfMonth(unique, cycle), medianGapDays, charges: unique.length },
  };
}

/**
 * The day of the month the charge lands on, for cycles measured in months.
 *
 * The MODE rather than the mean or the first value: a debit due on the 2nd
 * posts on the 3rd or 4th when the 2nd is a weekend, so the average of 2, 2, 4,
 * 2 is 2.5 and predicts a date that never happens. Returns null when no single
 * day accounts for at least half the charges, which is the honest answer for a
 * merchant that bills whenever it feels like it — prediction then falls back to
 * counting days from the last charge.
 */
function modeDayOfMonth(dates: string[], cycle: Cycle): number | null {
  if (cycle === "weekly" || cycle === "fortnightly") return null;
  const counts = new Map<number, number>();
  for (const d of dates) {
    const day = Number(d.slice(8, 10));
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  let best = 0;
  let bestCount = 0;
  for (const [day, n] of counts) if (n > bestCount) { best = day; bestCount = n; }
  return bestCount / dates.length >= 0.5 ? best : null;
}

/**
 * The first charge due strictly after `from`.
 *
 * Walks forward from the last known charge rather than adding a multiple,
 * because a monthly cycle anchored to the 31st does not advance in fixed
 * steps — and because a subscription dormant for five months should return
 * next month's date, not one from last year.
 *
 * Bounded, so a bad `lastCharge` cannot spin: 400 iterations is over seven
 * years of weekly billing, and anything needing more is a data error rather
 * than a prediction.
 */
export function nextChargeAfter(
  lastCharge: string, cycle: Cycle, from: string, dayOfMonth: number | null = null,
): string {
  let next = lastCharge;
  for (let i = 0; i < 400 && next <= from; i++) next = addCycle(next, cycle);

  /* Re-anchor to the usual billing day. Stepping from a charge that posted
     late — the 4th when the 2nd was a Saturday — would otherwise carry that
     one-off shift forward through every future date. */
  if (dayOfMonth !== null) {
    const [y, m] = next.split("-").map(Number);
    const lastDay = new Date(Date.UTC(y!, m!, 0)).getUTCDate();
    const anchored = `${next.slice(0, 8)}${String(Math.min(dayOfMonth, lastDay)).padStart(2, "0")}`;
    if (anchored > from) return anchored;
  }
  return next;
}

/** What a per-charge amount costs in a year. */
export const annualise = (amount: number, cycle: Cycle) => amount * CYCLES[cycle].perYear;

/** What a per-charge amount costs in an average month. */
export const monthlyise = (amount: number, cycle: Cycle) => (amount * CYCLES[cycle].perYear) / 12;
