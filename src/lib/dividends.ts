import { memo } from "@/lib/cache";
import { loadFxRates } from "@/lib/money/currency";
import { toBase } from "@/lib/prices/sync";
import type { Scope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   Dividend tracking and forward calendar.

   Built entirely from your own payment history. No external data source is
   involved, which matters: a dividend calendar bought from an API tells you
   what an instrument declared; this one tells you what actually landed in your
   account, net of withholding, at your actual position size.

   Forecasting is deliberately conservative. A projection is only offered where
   a payer has enough history to establish a rhythm, and the confidence is
   stated rather than implied. Two payments is a guess; four is a pattern.
--------------------------------------------------------------------------- */

export type Payment = { date: string; amount: number; payer: string };

export type Cadence = "monthly" | "quarterly" | "semiannual" | "annual" | "irregular";

export type Payer = {
  name: string;
  /** What reversals and re-bookings leave, per day: what rhythm, median and the forecast read. */
  payments: Payment[];
  /**
   * Every payer-day, SIGNED, reversals included. The payment list reads this, so
   * its rows add up to `total`; listing `payments` alone summed to the
   * un-reversed gross while the totals beside it were net.
   */
  days: Payment[];
  total: number;
  count: number;
  /** Median of recent payments. Median, not mean — see the note in the code. */
  recentAverage: number;
  cadence: Cadence;
  /** Median gap between payments, in days. */
  medianGapDays: number;
  /** Absent when every payment was reversed. */
  lastPaid?: string;
  /** Payments far above the median — usually a settled backlog, not run-rate. */
  outliers: Payment[];
  /** False when the underlying position has been sold: no future payments. */
  open: boolean;
  nextExpected?: string;
  confidence: "high" | "medium" | "low";
};

export type DividendSummary = {
  payers: Payer[];
  /** Cash basis: signed, so a reversal cancels what it reverses. */
  totalReceived: number;
  /**
   * `amount` keeps its sign. A month in which reversals exceeded payments is
   * negative and carries `note`, because a negative "dividends received" with no
   * explanation reads as a bug rather than as what the broker booked.
   */
  months: Array<{ month: string; amount: number; count: number; note?: string }>;
  /** Rolling twelve months of actual receipts. */
  trailing12: number;
  /** Forward twelve months, projected from established rhythms only. */
  projected12: number;
  calendar: Array<{
    month: string; expected: number;
    items: Array<{ payer: string; amount: number; confidence: Payer["confidence"] }>;
  }>;
  /** Yield on the priced portion of the portfolio, when that is knowable. */
  yieldOnValue?: number;
  /**
   * Payer-days left out of every figure above because no rate exists for their
   * currency on or before the day. Absent when none were. A smaller wrong than
   * adding them unconverted, and said rather than shown.
   */
  unconverted?: number;
  /**
   * The day of each of those payer-days, so a caller with a window of its own (Wrapped)
   * can count only the ones inside it. Absent with `unconverted`.
   */
  unconvertedOn?: string[];
};

/** What `months[].note` says for a month whose net is below zero. */
export const REVERSED_MONTH_NOTE = "reversals exceeded payments this month";

const DAY = 86_400_000;
/** What summing floats leaves of nothing (0.1 + 0.2 - 0.3): two amounts this close are
    the same one. Far under half a cent, because a payment of 0.004 is still cash, and
    far over the drift of a year of payments in the millions (about 1e-8). */
const FLOAT_RESIDUE = 1e-5;
const same = (a: number, b: number) => Math.abs(a - b) <= FLOAT_RESIDUE;
/** A credit this soon after a reversal can re-book it: the next working days, over a
    long weekend. Longer, and the next ordinary payment starts to fall inside. */
const RESTATEMENT_DAYS = 5;
/** How far a re-booking may differ from what was taken back. The usual cause is
    withholding tax put right, and going from 30% to none raises a net payment by 43%. */
const RESTATEMENT_RANGE = 0.5;

/** One payer-day-currency: `amount` in the reader's currency, `booked` in `currency`. */
type Booked = { date: string; amount: number; currency: string; booked: number };

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

function classifyCadence(gapDays: number, count: number): Cadence {
  if (count < 2) return "irregular";
  if (gapDays <= 45) return "monthly";
  if (gapDays <= 135) return "quarterly";
  if (gapDays <= 250) return "semiannual";
  if (gapDays <= 420) return "annual";
  return "irregular";
}

const CADENCE_DAYS: Record<Cadence, number> = {
  monthly: 30, quarterly: 91, semiannual: 182, annual: 365, irregular: 0,
};

/**
 * The payments left once reversals and re-bookings are applied, from one row per day
 * and currency in date order. THE LEDGER NAMES NEITHER THE PAYMENT A REVERSAL REVERSES
 * NOR THE REVERSAL A CREDIT RE-BOOKS, so both are inferred, and only `days` and `total`
 * are cash. A reversal takes the latest credit of exactly its size, and failing that
 * the latest credits.
 *
 * SEVERAL REVERSALS STILL OPEN ARE POOLED, unless a credit is exactly the size of one,
 * and THE FIRST CREDIT THAT QUALIFIES CLOSES WHAT IT RE-BOOKS: a re-booking split over
 * two days reads as a smaller re-booking and a payment. Share classes of one payer
 * arrive here as one, so they net against each other (cash totals are unaffected).
 *
 * A CREDIT IS A PAYMENT OF ITS OWN UNLESS ALL OF IT SAYS RE-BOOKING: the reversal took
 * back whole payments, the credit follows within `RESTATEMENT_DAYS`, and it is of
 * comparable size. Anything looser moved the next ordinary payment onto the date of a
 * reversed one, and the rhythm and the forecast went with it. What is left to guess is
 * an ordinary payment of about the same size landing within those days.
 *
 * A RE-BOOKING GOES BACK ON THE ORIGINAL DATES, in proportion and in whole cents:
 * counted as a new payment, a year restated in bulk became one payment of twelve
 * months' size and lost its rhythm.
 *
 * Known limit: -10 and +9 booked on one day net to -1 before they reach here, which
 * comes off the latest payment, not the one restated.
 *
 * NETTED IN THE CURRENCY BOOKED: converted at two days' rates, a full claw-back
 * leaves the rate movement behind as a payment.
 */
function standing(rows: Booked[]): Booked[] {
  const credits: Array<Booked & { rate: number }> = [];
  /** Reversals of whole payments that nothing has re-booked yet. */
  let open: Array<{ on: string; currency: string; taken: Array<{ from: Booked; booked: number }> }> = [];
  for (const r of rows) {
    if (r.booked < 0) {
      let owed = -r.booked;
      const exact = (c: Booked) => Number(same(c.booked, -r.booked));
      const order = credits.filter((c) => c.currency === r.currency && c.booked > FLOAT_RESIDUE).reverse()
        .sort((a, b) => exact(b) - exact(a));
      const taken: Array<{ from: Booked; booked: number }> = [];
      let whole = true;
      for (const from of order) {
        if (same(owed, 0)) break;
        const booked = Math.min(from.booked, owed);
        from.booked -= booked;
        owed -= booked;
        whole &&= same(from.booked, 0);
        taken.push({ from, booked });
      }
      if (whole && same(owed, 0)) open.push({ on: r.date, currency: r.currency, taken });
      continue;
    }
    const near = open.filter((o) => o.currency === r.currency
      && Date.parse(r.date) - Date.parse(o.on) <= RESTATEMENT_DAYS * DAY);
    const sizeOf = (ts: Array<{ booked: number }>) => ts.reduce((sum, t) => sum + t.booked, 0);
    // One reversal of exactly this size is the one re-booked; the others stay open.
    const one = [...near].reverse().find((o) => same(sizeOf(o.taken), r.booked));
    const used = one ? [one] : near;
    const taken = used.flatMap((o) => o.taken);
    const total = sizeOf(taken);
    if (total > 0 && Math.abs(r.booked / total - 1) <= RESTATEMENT_RANGE + FLOAT_RESIDUE) {
      /* IN WHOLE CENTS, as a broker books them, the last taking what is left. Shared
         as fractions, 20 over three was 6.6667 each, a later reversal of 6.67 matched
         none of them, and every tolerance for that lost or invented money elsewhere. */
      let upTo = 0, given = 0;
      taken.forEach((t, i) => {
        upTo += t.booked;
        const next = i === taken.length - 1 ? r.booked
          : Math.min(r.booked, Math.round((upTo * r.booked * 100) / total) / 100);
        t.from.booked += next - given;
        given = next;
      });
      open = open.filter((o) => !used.includes(o));
    } else {
      credits.push({ ...r, rate: r.amount / r.booked });
    }
  }
  return credits.filter((c) => c.booked > FLOAT_RESIDUE)
    .map((c) => ({ ...c, amount: c.booked * c.rate }));
}

/** One row per day and currency: two spellings of one payer arrive as two. */
function perDayAndCurrency(rows: Booked[]): Booked[] {
  const sums = new Map<string, Booked>();
  for (const { date, amount, currency, booked } of rows) {
    const key = `${date}/${currency}`;
    const prev = sums.get(key);
    if (prev) { prev.amount += amount; prev.booked += booked; }
    else sums.set(key, { date, amount, currency, booked });
  }
  return [...sums.values()].filter((r) => Math.abs(r.booked) > FLOAT_RESIDUE);
}

export function analyseDividends(scope: Scope, portfolioValue?: number): Promise<DividendSummary> {
  // Rounded: the value only scales the yield figure, and keying on a raw float
  // would mint a fresh entry on every price tick.
  return memo(`dividends:${scope.userId}:${Math.round(portfolioValue ?? 0)}`,
    () => computeDividends(scope, portfolioValue));
}

async function computeDividends(scope: Scope, portfolioValue?: number): Promise<DividendSummary> {
  // Which instruments are still held. A payer whose position has been closed
  // must not appear in the forward calendar — it paid in the past and will not
  // pay again, and projecting it inflates expected income silently.
  //
  // ONTO THE PORT: `HoldingStore.list()`, already scoped to this user, rather
  // than the single-column query this replaced.
  const held = new Set(
    (await scope.store.holdings.list()).map((h) => h.name.toLowerCase()),
  );
  const stillHeld = (payer: string) => {
    const p = payer.toLowerCase();
    return [...held].some((h) => h.includes(p) || p.includes(h));
  };

  // Dividends only, NET PER PAYER-DAY AND CURRENCY and SIGNED (see
  // `Reporting.dividendPayments` and `./sql/dividend-payments.sql`). Withholding
  // tax is netted in only where the broker books it as its own line (Degiro);
  // Trading 212 reports the figure already net, so there is nothing to subtract.
  // Interest is not a dividend and is not here.
  const stored = await scope.store.reports.dividendPayments();

  /* CONVERTED AT EACH PAYMENT'S OWN DATE, like the return in `performance.ts`. A
     payment-day with no rate is left out and counted, never added at 1:1 — which
     is what summing raw amounts did to a dollar dividend. */
  const rates = await loadFxRates(scope);
  const rows: Array<Booked & { payer: string; description: string }> = [];
  let unconverted = 0;
  const unconvertedOn: string[] = [];
  for (const r of stored) {
    // Credited and taken back the same day: not part of the history at all.
    if (Math.abs(r.amount) <= FLOAT_RESIDUE) continue;
    const amount = toBase(r.amount, r.currency, r.date, rates);
    if (amount === null) { unconverted++; unconvertedOn.push(r.date); continue; }
    rows.push({ ...r, amount, booked: r.amount });
  }

  const byPayer = new Map<string, Booked[]>();
  for (const r of rows) {
    // Strip the transaction-type prefix so "DIVIDEND Realty Income" groups with
    // any other spelling of the same payer.
    const name = (r.payer || r.description)
      .replace(/^dividend\s*/i, "")
      .replace(/\s*—.*$/, "")
      // Brokers disagree on share-class notation for the same company — Trade
      // Republic writes "Meta Platforms (A)", Trading 212 just "Meta Platforms"
      // — which splits one payer in two and halves its apparent cadence.
      // Distribution policy markers like (Dist) or (Acc) are NOT stripped:
      // those distinguish genuinely different instruments.
      .replace(/\s*\((?:Class\s+)?[A-C]\)$/i, "")
      .trim() || "Dividend";
    if (!byPayer.has(name)) byPayer.set(name, []);
    byPayer.get(name)!.push(r);
  }

  const today = Date.now();
  const payers: Payer[] = [...byPayer.entries()].map(([name, raw]) => {
    raw.sort((a, b) => a.date.localeCompare(b.date));

    // Brokers pay per lot, so one distribution can arrive as several rows on the
    // same date. Collapse by date before measuring rhythm — otherwise the median
    // gap is zero and every payer looks "monthly" regardless of its real cadence.
    const perDate = (list: Booked[]): Payment[] => {
      const sums = new Map<string, number>();
      for (const p of list) sums.set(p.date, (sums.get(p.date) ?? 0) + p.amount);
      return [...sums].map(([date, amount]) => ({ date, amount, payer: name }));
    };
    const days = perDate(raw);
    // RHYTHM, MEDIAN AND FORECAST COME FROM WHAT IS STILL STANDING. A reversal is
    // not a payment: as one it would pull the median to zero and the cadence to
    // nonsense. It still counts in `days` and `total`, which are cash.
    const payments = perDate(standing(perDayAndCurrency(raw)));

    const gaps: number[] = [];
    for (let i = 1; i < payments.length; i++) {
      gaps.push((Date.parse(payments[i]!.date) - Date.parse(payments[i - 1]!.date)) / DAY);
    }
    const medianGapDays = Math.round(median(gaps));
    const cadence = classifyCadence(medianGapDays, payments.length);
    // MEDIAN of the last five, not the mean.
    //
    // Brokers periodically settle a backlog in one go — a real example here is
    // 36 months of accumulated monthly dividends paid on a single date, 24x the
    // normal amount. A mean over recent payments absorbs that and inflates the
    // forward projection by an order of magnitude; a median ignores it, which
    // is exactly the behaviour you want from a forecast.
    const recent = payments.slice(-5).map((p) => p.amount);
    const recentAverage = median(recent);
    const lastPaid = payments.at(-1)?.date;

    // Flag the anomaly rather than hiding it — a payment far above the median
    // is usually a catch-up, and the user should know it is not the run-rate.
    const outliers = payments.filter((p) => recentAverage > 0 && p.amount > recentAverage * 4);

    let nextExpected: string | undefined;
    if (lastPaid && cadence !== "irregular") {
      const next = Date.parse(lastPaid) + CADENCE_DAYS[cadence] * DAY;
      // If the expected date has already passed, roll forward — a payment can be
      // late, but showing a date in the past as "expected" is just wrong.
      let d = next;
      while (d < today) d += CADENCE_DAYS[cadence] * DAY;
      nextExpected = new Date(d).toISOString().slice(0, 10);
    }

    const open = stillHeld(name);
    if (!open) nextExpected = undefined;   // closed position — nothing to expect

    // Two payments is a guess, four is a pattern. Say which.
    const confidence: Payer["confidence"] =
      payments.length >= 4 && cadence !== "irregular" ? "high"
      : payments.length >= 2 && cadence !== "irregular" ? "medium" : "low";

    return {
      name, payments, days, outliers, open, total: days.reduce((s, p) => s + p.amount, 0),
      // `count` is distinct payment DATES, not raw rows — the number a human
      // would give if asked how often they were paid.
      count: payments.length, recentAverage, cadence, medianGapDays,
      lastPaid, nextExpected, confidence,
    };
  }).sort((a, b) => b.total - a.total);

  const byMonth = new Map<string, { amount: number; count: number }>();
  for (const r of rows) {
    const m = r.date.slice(0, 7);
    const prev = byMonth.get(m) ?? { amount: 0, count: 0 };
    byMonth.set(m, { amount: prev.amount + r.amount, count: prev.count + 1 });
  }
  const months = [...byMonth.entries()]
    .map(([month, v]) => ({
      month, ...v,
      // A negative month is shown with its sign and says why (see the type).
      ...(v.amount < 0 ? { note: REVERSED_MONTH_NOTE } : {}),
    }))
    .sort((a, b) => a.month.localeCompare(b.month));

  const cutoff = new Date(today - 365 * DAY).toISOString().slice(0, 10);
  const trailing12 = rows.filter((r) => r.date >= cutoff).reduce((s, r) => s + r.amount, 0);

  // Forward calendar: roll each payer's rhythm out over the next twelve months.
  const calendar: DividendSummary["calendar"] = [];
  for (let i = 0; i < 12; i++) {
    const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + i);
    calendar.push({ month: d.toISOString().slice(0, 7), expected: 0, items: [] });
  }
  for (const p of payers) {
    if (!p.nextExpected || p.cadence === "irregular") continue;
    let when = Date.parse(p.nextExpected);
    const horizon = today + 365 * DAY;
    while (when <= horizon) {
      const m = new Date(when).toISOString().slice(0, 7);
      const slot = calendar.find((c) => c.month === m);
      if (slot) {
        slot.items.push({ payer: p.name, amount: p.recentAverage, confidence: p.confidence });
        slot.expected += p.recentAverage;
      }
      when += CADENCE_DAYS[p.cadence] * DAY;
    }
  }
  const projected12 = calendar.reduce((s, c) => s + c.expected, 0);

  return {
    payers, totalReceived: rows.reduce((s, r) => s + r.amount, 0),
    months, trailing12, projected12, calendar,
    yieldOnValue: portfolioValue && portfolioValue > 0
      ? (projected12 / portfolioValue) * 100 : undefined,
    ...(unconverted > 0 ? { unconverted, unconvertedOn } : {}),
  };
}
