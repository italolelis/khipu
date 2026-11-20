/* ---------------------------------------------------------------------------
   THE SINKING FUND (khipu-private#294): the bills that arrive less often than monthly, set
   aside a little each month so no single month carries them.

   PURE, AND FED KNOWN CHARGES ONLY. Every input is a dated charge somebody
   recorded or a rhythm Khipu detected: a subscription or commitment that bills
   quarterly, half-yearly, yearly or less often (`subscriptions/cadence`,
   forecast by `subscriptions/deadlines`), a property instalment owed to a
   seller, a property cost with a due date. NOTHING IS ESTIMATED FROM CATEGORY
   HISTORY: "you usually spend about X on car repairs" is a guess about a future
   the app does not know, and a Goal sized on it would be a model's figure by
   another name. No known charge, no fund, and the ladder says so.

   LOAN INSTALMENTS ARE NOT HERE. A mortgage or loan repayment (`property/schedule`)
   is monthly, so it is already inside the living cost the surplus is measured
   against; setting it aside again would count it twice. THE SAME HOLDS FOR A
   PROPERTY'S OWN INSTALMENTS when they are billed monthly or more often
   (`monthlyInstalmentStreams`): a plan paying every month is a monthly cost, not
   an irregular one. Only the one-off kinds (a deposit, a handover, a top-up) and
   plans that bill less often are irregular.

   IN THE REPORTING CURRENCY AT TODAY'S RATE. `base` is each charge's amount
   already converted by the caller (null when no rate exists). A charge with no
   rate is NAMED and left out, never summed at its face value: a USD bill added
   to a EUR total is a number that means nothing and looks fine.
--------------------------------------------------------------------------- */

export type IrregularSource = "subscription" | "commitment" | "property-instalment" | "property-cost";

/** One known charge due in the window, in its own currency and in the reporting one. */
export type IrregularCharge = {
  source: IrregularSource;
  name: string;
  /** The source row's id, for the two sources that are rows a reader dated (property costs and instalments). */
  rowId?: number;
  /** `YYYY-MM-DD`. */
  date: string;
  amount: number;
  currency: string;
  /** `amount` in the reporting currency at today's rate; null when no rate exists. */
  base: number | null;
};

export type SinkingFund = {
  /** Everything known to fall due in the window, reporting currency. */
  total: number;
  /** The yearly total over twelve: what to set aside each month. */
  perMonth: number;
  /** Each source with its sum and the names behind it, for the basis. */
  bySource: Array<{ source: IrregularSource; total: number; names: string[] }>;
  /** Charges left out for want of an exchange rate: named so the figure is not mistaken for complete. */
  excluded: Array<{ name: string; currency: string }>;
};

/** The look-ahead, in months. A year, so every yearly bill falls inside it exactly once. */
export const SINKING_WINDOW_MONTHS = 12;

/** What a reader calls each source, counted: "15 subscriptions that bill less often than monthly". */
export const SOURCE_NOUN: Record<IrregularSource, { one: string; many: string }> = {
  subscription: { one: "subscription that bills less often than monthly", many: "subscriptions that bill less often than monthly" },
  commitment: { one: "commitment that bills less often than monthly", many: "commitments that bill less often than monthly" },
  "property-instalment": { one: "property instalment owed to a seller", many: "property instalments owed to a seller" },
  "property-cost": { one: "property cost with a due date", many: "property costs with a due date" },
};

const SOURCE_ORDER: IrregularSource[] = ["subscription", "commitment", "property-instalment", "property-cost"];

export function sinkingFundFrom(charges: ReadonlyArray<IrregularCharge>): SinkingFund {
  const sums = new Map<IrregularSource, { total: number; names: Set<string> }>();
  const excluded: SinkingFund["excluded"] = [];
  for (const c of charges) {
    if (c.base === null) {
      if (!excluded.some((e) => e.name === c.name && e.currency === c.currency)) {
        excluded.push({ name: c.name, currency: c.currency });
      }
      continue;
    }
    const s = sums.get(c.source) ?? { total: 0, names: new Set<string>() };
    s.total += c.base;
    s.names.add(c.name);
    sums.set(c.source, s);
  }
  const bySource = SOURCE_ORDER.flatMap((source) => {
    const s = sums.get(source);
    return s ? [{ source, total: s.total, names: [...s.names].sort() }] : [];
  });
  const total = bySource.reduce((n, s) => n + s.total, 0);
  return { total, perMonth: total / SINKING_WINDOW_MONTHS, bySource, excluded };
}

/**
 * The longest median gap, in days, at which a run of instalments is "monthly or
 * more often". Thirty-one, the longest month: a calendar-monthly plan never has a
 * median gap above it, and a quarterly one never has one below it.
 */
export const MONTHLY_GAP_DAYS = 31;

/**
 * The (property, kind) streams whose instalments arrive monthly or more often, as
 * `${propertyId}:${kind}` keys. A stream is judged on ALL its rows, paid and unpaid:
 * the rhythm is a fact about the plan, and a plan with one row left would otherwise
 * look like a one-off. A single row has no rhythm and is never a stream. The MEDIAN
 * gap, so one balloon or a skipped month does not reclassify the rest.
 */
export function monthlyInstalmentStreams(
  rows: ReadonlyArray<{ propertyId: number; kind: string; dueOn: string }>,
): Set<string> {
  const groups = new Map<string, number[]>();
  for (const r of rows) {
    const key = `${r.propertyId}:${r.kind}`;
    const days = Date.parse(`${r.dueOn}T00:00:00Z`) / 86_400_000;
    groups.set(key, [...(groups.get(key) ?? []), days]);
  }
  const out = new Set<string>();
  for (const [key, days] of groups) {
    if (days.length < 2) continue;
    days.sort((a, b) => a - b);
    const gaps = days.slice(1).map((d, i) => d - days[i]!).sort((a, b) => a - b);
    const mid = gaps.length >> 1;
    const median = gaps.length % 2 ? gaps[mid]! : (gaps[mid - 1]! + gaps[mid]!) / 2;
    if (median <= MONTHLY_GAP_DAYS) out.add(key);
  }
  return out;
}

/**
 * A payment this many months of living cost or more, due within the window, is a Goal
 * of its own rather than a twelfth of a yearly fund. KHIPU'S OWN DEFAULT, not a
 * published rule. Two months because the surplus is a MEDIAN month: a payment smaller
 * than a couple of months of spending is what ordinary slack and the safety net absorb,
 * while one bigger is a date the reader has to save towards or miss. Below it, a
 * payment is a routine bill and stays in the bills fund.
 */
export const KNOWN_PAYMENT_LIVING_MONTHS = 2;

/** One large dated payment, or several of one name on one date, in the reporting currency. */
export type KnownPayment = {
  /** Stable across runs: derived from the source rows, never from the order they came in. */
  id: string;
  name: string;
  /** `YYYY-MM-DD`. */
  date: string;
  /** Reporting currency, at today's rate. */
  total: number;
};

const ID_PREFIX: Partial<Record<IrregularSource, string>> = { "property-instalment": "instalment", "property-cost": "cost" };

/**
 * Splits the known charges into the large dated payments (property one-offs at or
 * above the threshold, grouped by name and date) and the routine ones left for the
 * bills fund. Judged on the GROUP's sum, since two halves of one payment are one
 * payment. A charge with no rate cannot be judged against a threshold in the
 * reporting currency, so it stays with the fund, where it is named as excluded.
 */
export function splitKnownPayments(
  charges: ReadonlyArray<IrregularCharge>, living: number,
): { routine: IrregularCharge[]; payments: KnownPayment[] } {
  const threshold = living * KNOWN_PAYMENT_LIVING_MONTHS;
  const groups = new Map<string, IrregularCharge[]>();
  const routine: IrregularCharge[] = [];
  for (const c of charges) {
    if (c.base === null || c.rowId === undefined || !ID_PREFIX[c.source] || !(living > 0)) { routine.push(c); continue; }
    const key = `${c.name}|${c.date}`;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const payments: KnownPayment[] = [];
  for (const rows of groups.values()) {
    const total = rows.reduce((n, c) => n + (c.base ?? 0), 0);
    if (total <= threshold) { routine.push(...rows); continue; }
    const ids = rows.map((c) => `${ID_PREFIX[c.source]}-${c.rowId}`).sort();
    payments.push({ id: `payment-${ids.join("-")}`, name: rows[0]!.name, date: rows[0]!.date, total });
  }
  payments.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  return { routine, payments };
}
