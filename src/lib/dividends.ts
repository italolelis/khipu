import type { DividendPaymentRow } from "@/domain/reporting";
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
  /** What is left of the credits once reversals come off, per day: what rhythm, median and the forecast read. */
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
  /** The last payment's day; with every payment reversed, the last booked day. */
  lastPaid: string;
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
/** What summing floats leaves of nothing (0.1 + 0.2 - 0.3), for the matcher only: a
    cash row is never dropped for being small. */
const FLOAT_RESIDUE = 1e-5;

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

/** The broker's own label, with share classes still in it. */
const label = (r: DividendPaymentRow) => r.payer || r.description;

function payerName(r: DividendPaymentRow): string {
  // Strip the transaction-type prefix so "DIVIDEND Realty Income" groups with
  // any other spelling of the same payer.
  return label(r)
    .replace(/^dividend\s*/i, "")
    .replace(/\s*—.*$/, "")
    // Brokers disagree on share-class notation for the same company — Trade
    // Republic writes "Meta Platforms (A)", Trading 212 just "Meta Platforms"
    // — which splits one payer in two and halves its apparent cadence.
    // Distribution policy markers like (Dist) or (Acc) are NOT stripped:
    // those distinguish genuinely different instruments.
    .replace(/\s*\((?:Class\s+)?[A-C]\)$/i, "")
    .trim() || "Dividend";
}

/**
 * The credits left once reversals come off them, for rhythm, median and the forecast.
 * Cash does not come through here.
 *
 * A reversal comes off the latest credit of exactly its size booked on or before its
 * day, and failing that off the latest credits in turn. What is left of a credit keeps
 * its date. A later credit is simply a payment of its own: nothing here guesses that
 * it books a reversed one again.
 *
 * Matched in the currency booked, before any rate is applied, within one broker label
 * and never across two known Securities (`paidOn`). The label is taken before share
 * classes are stripped, so one class cannot cancel the other's payment.
 *
 * `guessed` names the payers where no credit of the reversal's size was found and an
 * earlier day's credit was reduced instead.
 */
function standing(rows: DividendPaymentRow[]) {
  const groups = new Map<string, DividendPaymentRow[]>();
  for (const r of rows) {
    const key = JSON.stringify([label(r), r.currency]);
    const group = groups.get(key);
    if (group) group.push(r); else groups.set(key, [r]);
  }

  const credits: DividendPaymentRow[] = [];
  const guessed = new Set<string>();
  for (const group of groups.values()) {
    // A day's credits before its reversals, so a reversal can take one booked that day.
    group.sort((a, b) => a.date.localeCompare(b.date) || Number(a.amount < 0) - Number(b.amount < 0));
    const earlier: DividendPaymentRow[] = [];
    for (const r of group) {
      if (r.amount > 0) { earlier.push({ ...r }); continue; }
      let owed = -r.amount;
      if (owed === 0) continue;
      const open = earlier.filter((c) => c.amount > 0 && (!c.paidOn || !r.paidOn || c.paidOn === r.paidOn)).reverse();
      const exact = open.find((c) => Math.abs(c.amount - owed) <= FLOAT_RESIDUE);
      for (const from of exact ? [exact] : open) {
        const taken = Math.min(from.amount, owed);
        from.amount -= taken;
        if (from.amount <= FLOAT_RESIDUE) from.amount = 0;
        owed -= taken;
        if (!exact && from.date !== r.date) guessed.add(payerName(r));
        if (owed <= FLOAT_RESIDUE) break;
      }
      // Anything still owed reversed a credit Khipu never saw. Cash carries it.
    }
    credits.push(...earlier.filter((c) => c.amount > 0));
  }
  return { credits, guessed };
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

  // Dividends only and SIGNED, one row per payer-day, currency, Security and leg
  // (see `Reporting.dividendPayments` and `./sql/dividend-payments.sql`). Withholding
  // tax is netted in only where the broker books it as its own line (Degiro);
  // Trading 212 reports the figure already net, so there is nothing to subtract.
  // Interest is not a dividend and is not here.
  const stored = await scope.store.reports.dividendPayments();

  // CASH COUNTS PAYER-DAYS: the legs and Securities of one day are put back together.
  const payerDays = new Map<string, DividendPaymentRow>();
  for (const r of stored) {
    const key = JSON.stringify([r.date, r.currency, r.payer]);
    const day = payerDays.get(key);
    if (!day) { payerDays.set(key, { ...r }); continue; }
    day.amount += r.amount;
    // A tax line's wording does not name a payer that has no counterparty.
    if (/^dividend tax/i.test(day.description)) day.description = r.description;
  }

  /* CONVERTED AT EACH PAYMENT'S OWN DATE, like the return in `performance.ts`. A
     payment-day with no rate is left out and counted, never added at 1:1 — which
     is what summing raw amounts did to a dollar dividend. */
  const rates = await loadFxRates(scope);
  const rows: Array<Payment> = [];
  let unconverted = 0;
  const unconvertedOn: string[] = [];
  for (const r of payerDays.values()) {
    const amount = toBase(r.amount, r.currency, r.date, rates);
    if (amount === null) { unconverted++; unconvertedOn.push(r.date); continue; }
    rows.push({ date: r.date, amount, payer: payerName(r) });
  }

  const byPayer = new Map<string, Payment[]>();
  for (const r of rows) {
    if (!byPayer.has(r.payer)) byPayer.set(r.payer, []);
    byPayer.get(r.payer)!.push(r);
  }

  // Matched before the rate filter: a credit with no rate still takes its reversal.
  const { credits, guessed } = standing(stored);
  const survivors = new Map<string, Payment[]>();
  for (const c of credits) {
    const amount = toBase(c.amount, c.currency, c.date, rates);
    if (amount === null) continue; // its payer-day is counted in `unconverted` above
    const name = payerName(c);
    if (!survivors.has(name)) survivors.set(name, []);
    survivors.get(name)!.push({ date: c.date, amount, payer: name });
  }

  const today = Date.now();
  const payers: Payer[] = [...byPayer.entries()].map(([name, raw]) => {
    // Brokers pay per lot, so one distribution can arrive as several rows on the
    // same date. Collapse by date before measuring rhythm — otherwise the median
    // gap is zero and every payer looks "monthly" regardless of its real cadence.
    const perDate = (list: Payment[]): Payment[] => {
      const sums = new Map<string, number>();
      for (const p of list) sums.set(p.date, (sums.get(p.date) ?? 0) + p.amount);
      return [...sums].map(([date, amount]) => ({ date, amount, payer: name }))
        .sort((a, b) => a.date.localeCompare(b.date));
    };
    const days = perDate(raw);
    // RHYTHM, MEDIAN AND FORECAST COME FROM WHAT IS STILL STANDING. A reversal is
    // not a payment: as one it would pull the median to zero and the cadence to
    // nonsense. It still counts in `days` and `total`, which are cash.
    const payments = perDate(survivors.get(name) ?? []);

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
    // A payer with every payment reversed has none to date; its last booked day
    // stands in so the row can still say when it was last seen.
    const lastPaid = (payments.at(-1) ?? days.at(-1)!).date;

    // Flag the anomaly rather than hiding it — a payment far above the median
    // is usually a catch-up, and the user should know it is not the run-rate.
    const outliers = payments.filter((p) => recentAverage > 0 && p.amount > recentAverage * 4);

    let nextExpected: string | undefined;
    if (cadence !== "irregular") {
      const next = Date.parse(lastPaid) + CADENCE_DAYS[cadence] * DAY;
      // If the expected date has already passed, roll forward — a payment can be
      // late, but showing a date in the past as "expected" is just wrong.
      let d = next;
      while (d < today) d += CADENCE_DAYS[cadence] * DAY;
      nextExpected = new Date(d).toISOString().slice(0, 10);
    }

    const open = stillHeld(name);
    if (!open) nextExpected = undefined;   // closed position — nothing to expect

    // Two payments is a guess, four is a pattern. Say which. A reversal that had
    // to be placed by order alone leaves the amounts themselves uncertain.
    const confidence: Payer["confidence"] =
      guessed.has(name) ? "low"
      : payments.length >= 4 && cadence !== "irregular" ? "high"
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
