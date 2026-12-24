import { memo } from "@/lib/cache";
import { loadFxRates } from "@/lib/money/currency";
import { finalSecurity, isinSuccessors } from "@/lib/isin-change";
import { securityKeyFor, toBase } from "@/lib/prices/sync";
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
  /** Days with a positive net: what rhythm, median and the forecast read. */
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

/** A name as a payer is filed under it, before the share class is read. */
const stripName = (raw: string) =>
  // Strip the transaction-type prefix so "DIVIDEND Realty Income" groups with
  // any other spelling of the same payer.
  raw.replace(/^dividend\s*/i, "").replace(/\s*—.*$/, "").trim();

/**
 * THE ONE NORMALISATION, for a payment's name and a holding's alike.
 *
 * Brokers disagree on share-class notation for the same company — Trade Republic
 * writes "Meta Platforms (A)", Trading 212 just "Meta Platforms" — which splits
 * one payer in two and halves its apparent cadence. Distribution policy markers
 * like (Dist) or (Acc) are NOT stripped: those distinguish genuinely different
 * instruments. Applied to only one side of a name comparison, the strip makes a
 * held payer read as sold.
 */
const normalName = (raw: string) => stripName(raw).replace(/\s*\((?:Class\s+)?[A-C]\)$/i, "").trim();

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
  //
  // BY INSTRUMENT, NEVER BY NAME. This used to ask whether the payer's name and
  // any holding's name contained one another, so a holding with a one-letter name
  // matched every payer containing that letter, and payers that had been sold
  // were projected anyway. A holding is filed under `securityKeyFor` and a
  // dividend row carries the same key, so the two are compared as what they are.
  const holdings = await scope.store.holdings.list();
  const heldIds = new Set(
    holdings.filter((h) => h.shares == null || h.shares > 0).map(securityKeyFor),
  );
  // Only for a payer whose rows name no instrument: an EXACT name, never a part of
  // one, normalised as the payment's is (`normalName`).
  const heldNames = new Set(holdings.map((h) => normalName(h.name).toLowerCase()));

  /* AN ISIN CHANGE IS NOT A SALE. The old instrument's payer is held if what
     replaced it is, and the two are one payer — see `lib/isin-change.ts`. */
  const successor = isinSuccessors(await scope.store.reports.securityTrades());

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
  const rows: Array<{
    date: string; amount: number; payer: string; description: string; securityId: string | null;
  }> = [];
  let unconverted = 0;
  const unconvertedOn: string[] = [];
  for (const r of stored) {
    const amount = toBase(r.amount, r.currency, r.date, rates);
    if (amount === null) { unconverted++; unconvertedOn.push(r.date); continue; }
    rows.push({
      date: r.date, amount, payer: r.payer, description: r.description,
      securityId: r.securityId ?? null,
    });
  }

  const rawName = (r: { payer: string; description: string }) => r.payer || r.description;
  const payerName = (r: { payer: string; description: string }) => normalName(rawName(r)) || "Dividend";

  /* A POSITION THAT CHANGED ISIN PAYS UNDER ONE NAME. Its dividends before the
     change carry the old instrument and the old name, the ones after carry the new;
     grouped as they arrive they are two payers, the old one "sold" and the new one
     with too few payments to have a rhythm. Rows are oldest first, so the last
     name written for an instrument is its latest. */
  const nameOfSecurity = new Map<string, string>();
  const spellingOfSecurity = new Map<string, string>();
  for (const r of rows) if (r.securityId) {
    nameOfSecurity.set(r.securityId, payerName(r));
    spellingOfSecurity.set(r.securityId, stripName(rawName(r)) || payerName(r));
  }

  /* A PAYER IS AN INSTRUMENT WHEN ITS ROWS NAME ONE. The share-class suffix is
     stripped from a NAME so two spellings of one company agree, and that same strip
     made two classes of one company one payer: a held Class A paying 5 and a sold
     Class B paying 50 shared a median and a projection, and the sold class was
     projected on the strength of the held one. Identified payments are grouped by
     the instrument they ended on (an ISIN change is the other way a payer has two
     ids); only a payment that names none is grouped by its name. */
  type Group = { name: string; ids: Set<string>; payments: Payment[] };
  const byInstrument = new Map<string, Group>();
  for (const r of rows) {
    if (!r.securityId) continue;
    const now = finalSecurity(r.securityId, successor);
    let g = byInstrument.get(now);
    if (!g) byInstrument.set(now, g = { name: nameOfSecurity.get(now) ?? payerName(r), ids: new Set(), payments: [] });
    g.ids.add(r.securityId).add(now);
    g.payments.push({ date: r.date, amount: r.amount, payer: g.name });
  }
  /* TWO INSTRUMENTS UNDER ONE NAME ARE TOLD APART BY THEIR OWN SPELLING, "Name (A)"
     and "Name (B)", rather than listed as two payers that are both called "Name". */
  const sharing = new Map<string, number>();
  for (const g of byInstrument.values()) sharing.set(g.name, (sharing.get(g.name) ?? 0) + 1);
  for (const [id, g] of byInstrument) {
    if (sharing.get(g.name)! > 1) g.name = spellingOfSecurity.get(id) ?? g.name;
  }
  /* A SPELLING CAN BE THE SAME TOO, when both instruments are named alike by their
     broker. The payers table keys its rows by name, so two rows under one name collide;
     the instrument's own key tells them apart. */
  const spelt = new Map<string, number>();
  for (const g of byInstrument.values()) spelt.set(g.name, (spelt.get(g.name) ?? 0) + 1);
  for (const [id, g] of byInstrument) {
    if (spelt.get(g.name)! > 1) g.name = `${g.name} (${id})`;
  }

  const byName = new Map<string, Group>();
  const groups = [...byInstrument.values()];
  for (const g of groups) if (!byName.has(g.name)) byName.set(g.name, g);
  for (const r of rows) {
    if (r.securityId) continue;
    const name = payerName(r);
    // Joins an instrument's payer by name only when that name is unambiguous.
    let g = sharing.get(name) === 1 ? byName.get(name) : undefined;
    if (!g) {
      g = groups.find((x) => !x.ids.size && x.name === name);
      if (!g) groups.push(g = { name, ids: new Set(), payments: [] });
    }
    g.payments.push({ date: r.date, amount: r.amount, payer: g.name });
  }
  /* A HOLDING WITH NO ISIN IS FILED BY ITS NAME, so a payment that carries a ticker can
     never agree with its key. Only such a holding is matched by name here. */
  const heldWithoutIsin = new Set(
    holdings.filter((h) => !h.isin && (h.shares == null || h.shares > 0)).map((h) => normalName(h.name).toLowerCase()),
  );
  const stillHeld = (g: Group) => g.ids.size
    ? [...g.ids].some((id) => heldIds.has(id)) || heldWithoutIsin.has(g.name.toLowerCase())
    : heldNames.has(g.name.toLowerCase());

  const today = Date.now();
  const payers: Payer[] = groups.map((group) => {
    const { name, payments: raw } = group;
    raw.sort((a, b) => a.date.localeCompare(b.date));

    // Brokers pay per lot, so one distribution can arrive as several rows on the
    // same date. Collapse by date before measuring rhythm — otherwise the median
    // gap is zero and every payer looks "monthly" regardless of its real cadence.
    const perDate = new Map<string, number>();
    for (const p of raw) perDate.set(p.date, (perDate.get(p.date) ?? 0) + p.amount);
    const days: Payment[] = [...perDate.entries()]
      .map(([date, amount]) => ({ date, amount, payer: name }))
      .sort((a, b) => a.date.localeCompare(b.date));
    // RHYTHM, MEDIAN AND FORECAST COME FROM THE POSITIVE NET DAYS ONLY. A day that
    // netted to zero or below is a reversal (or a restatement's first leg), not a
    // payment: as a "payment" it would pull the median to zero and the cadence to
    // nonsense. It still counts in `total`, which is cash.
    const payments: Payment[] = days.filter((p) => p.amount > 0);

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
    // A payer whose every day netted to nothing has no payment to date; its last
    // booked day stands in so the row can still say when it was last seen.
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

    const open = stillHeld(group);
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
