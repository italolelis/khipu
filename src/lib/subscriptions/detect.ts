import {
  CYCLES, addDays, daysBetween, detectRhythm, nextChargeAfter, today, type Rhythm,
} from "./cadence";
import {
  displayName, domainFrom, foreignAmount, isAggregatorEntity, merchantBehindAggregator, merchantKey,
} from "./normalise";

/* ---------------------------------------------------------------------------
   Finding the subscriptions in a transaction history.

   ONE MERCHANT IS NOT ONE SUBSCRIPTION, and that is the finding that shaped
   this file. Real card history shows a single billing descriptor — the kind an
   app store or a payment aggregator uses — carrying an ordinary monthly
   subscription, a second smaller one, and a handful of one-off purchases, all
   under the same name. Group by merchant alone and the amounts scatter, the
   gaps make no sense, and the genuine subscription hiding inside is missed.

   So the grain is (merchant, price), and the whole difficulty is this:

     A PRICE RISE AND TWO CONCURRENT SUBSCRIPTIONS LOOK THE SAME BY AMOUNT.
     Two clusters of charges under one merchant, one at €7.99 and one at
     €25.95. Are those one subscription that got more expensive, or two
     subscriptions running side by side?

   Only TIME can tell them apart. A price rise is sequential — every charge at
   the old price comes before every charge at the new one. Two live
   subscriptions interleave. That is the test, and it is exact rather than
   heuristic.

   The implementation splits aggressively on price and then re-merges on
   evidence: A MERGE MUST NOT MAKE THE RHYTHM WORSE. Merging on "the ranges do
   not overlap" alone was tried first and is wrong — it chains a two-year-old
   one-off purchase onto a live monthly subscription, because they do not
   overlap either, and the junk dates drag the regularity below the threshold
   until the real subscription is rejected. Requiring the merge to preserve the
   cycle and not reduce the regularity keeps the price history and refuses the
   junk, with no tuned constant deciding which is which.
--------------------------------------------------------------------------- */

/** A charge as detection needs it. Filtered by the caller — see `ELIGIBILITY`. */
export type ChargeRow = {
  id: number;
  date: string;
  /** Signed as stored: negative is money out. */
  amount: number;
  currency: string;
  description: string;
  counterparty: string | null;
  categoryId: string | null;
  accountId: string;
};

/**
 * What may never be considered, and why. Enforced in the query that feeds this
 * (see ../subscriptions/index.ts) and restated here because the reasons are
 * not obvious from a WHERE clause.
 *
 * - INFLOWS. A salary is regular and is not a subscription.
 * - SETTLED TRANSFERS (`transferPeerAccountId`). Money moved between the
 *   reader's own accounts is not spending, and a standing order into savings
 *   would otherwise be the most confident subscription in the file.
 * - TRADES (`securityId`). A monthly savings plan buying the same ETF is the
 *   single most rhythmic thing in a brokerage history. It is already reported
 *   as investment; calling it a subscription would double-count it in the
 *   reader's mind, which is the only place that matters.
 * - THE INVEST BUCKET. Same argument, for the transfers a peer was never
 *   found for. Setting money aside is the behaviour this app exists to
 *   encourage; listing it among things to cancel would be perverse.
 */
export const ELIGIBILITY = [
  "outflows only",
  "no settled internal transfers",
  "no securities trades",
  "nothing in the invest bucket",
] as const;

export type PricePoint = {
  /** Magnitude per charge, positive. */
  amount: number;
  from: string;
  to: string;
  charges: number;
};

export type Candidate = {
  /**
   * `merchantKey|currency|amount` — the dismissal key.
   *
   * THE AMOUNT IS PART OF IT BECAUSE ONE MERCHANT CAN RUN SEVERAL SERIES. With
   * just merchant and currency, a bank charging two separate monthly fees
   * produced two candidates with one key, and confirming both silently kept only
   * the second — an accepted subscription that vanished, which is the worst kind
   * of bug because the reader has no way to notice.
   *
   * The cost is that a price rise mints a new key. That is handled where it
   * matters rather than by making the key cleverer: a candidate whose charges are
   * already attached to a stored subscription is not proposed again, whatever its
   * key says. See `proposals` in ../subscriptions/index.ts.
   */
  key: string;
  name: string;
  domain: string | null;
  currency: string;
  /** Magnitude of the CURRENT price, which is the latest plateau. */
  amount: number;
  rhythm: Rhythm;
  first: string;
  last: string;
  /** Predicted, from the rhythm. Never observed. */
  nextCharge: string;
  /** How overdue the next charge is; > 0 means one was expected and missed. */
  overdueDays: number;
  /**
   * Whether this still looks live.
   *
   * A history holds every subscription the reader has EVER had, and most of a
   * long file is cancelled ones. Proposing those among the live list would be
   * the loudest possible wrong answer — "you pay for this" about something
   * cancelled three years ago. Ended series are still worth showing, separately
   * and never pre-selected, because "this stopped charging" is occasionally the
   * more interesting finding: a failed payment on something wanted.
   */
  status: "active" | "ended";
  transactionIds: number[];
  /** Ordered oldest first. More than one entry means the price moved. */
  priceHistory: PricePoint[];
  /** Every charge ever attached, summed. The number that changes behaviour. */
  lifetimePaid: number;
  /** The category the majority of its charges already carry, if any. */
  categoryId: string | null;
  accountId: string;
  /**
   * Set when the charge is billed in another currency, so the base-currency
   * amount moves on its own and a price rise must not be read into it.
   */
  billedIn: { currency: string; amount: number } | null;
  confidence: "high" | "medium" | "low";
};

/**
 * Where a new price plateau starts.
 *
 * Relative, because a 50-cent step matters on a €3 subscription and is
 * rounding on a €500 one. The absolute floor stops a few cents of variation —
 * a card scheme's rounding, a tiny FX residue — from splitting one price into
 * two plateaus and reporting a price rise that did not happen.
 */
const PLATEAU_SPLIT_PCT = 0.08;
const PLATEAU_SPLIT_FLOOR = 0.3;

/** Above this share of rows carrying the same foreign currency, cluster on it. */
const FOREIGN_MAJORITY = 0.8;

type Cluster = {
  rows: ChargeRow[];
  /** The value clustered on: the foreign amount where there is one. */
  value: number;
  first: string;
  last: string;
};

/** Group charges by merchant and currency. Currency is part of the key because
 *  the same service billed in two currencies is two price series, and summing
 *  them would produce an amount in no currency at all. */
function groupByMerchant(rows: ChargeRow[]): Map<string, ChargeRow[]> {
  const groups = new Map<string, ChargeRow[]>();
  for (const row of rows) {
    /* PUSHED, NOT REBUILT. This copied the whole group array on every row, which is O(n²) in
       the charges under one merchant, and the merchant (and how many charges it has) is
       whatever a statement says. */
    const key = merchantOf(row);
    const group = groups.get(key);
    if (group) group.push(row); else groups.set(key, [row]);
  }
  return groups;
}

/**
 * The raw string a row should be grouped and named by, before normalising.
 *
 * Exported for the Wrapped merchant card (#155), which groups a year's spending
 * by the same merchant a subscription is detected under, so "the place you went
 * most" and a tracked subscription cannot name one merchant two ways.
 */
export function merchantSource(row: Pick<ChargeRow, "counterparty" | "description">): string {
  const counterparty = row.counterparty ?? row.description;
  if (!isAggregatorEntity(merchantKey(counterparty))) return counterparty;
  // The counterparty is the payment processor, not who was paid.
  return merchantBehindAggregator(row.description) ?? counterparty;
}

const merchantOf = (row: ChargeRow) => `${merchantKey(merchantSource(row))}|${row.currency}`;

/**
 * The value each charge should be grouped on.
 *
 * The foreign amount wins when most of the group has one, because a
 * subscription billed abroad has a different base-currency amount every single
 * month while the billed amount is identical. Clustering on the base amount
 * splits it into a dozen one-charge clusters and finds nothing.
 */
function clusterValues(rows: ChargeRow[]): { values: number[]; billedIn: string | null } {
  const foreign = rows.map((r) => foreignAmount(r.description));
  const present = foreign.filter((f) => f !== null);
  if (present.length / rows.length >= FOREIGN_MAJORITY) {
    const currencies = new Set(present.map((f) => f!.currency));
    if (currencies.size === 1) {
      const cur = [...currencies][0]!;
      // Rows without a foreign leg fall back to their own magnitude, which
      // will simply cluster somewhere else and be dropped as noise.
      return { values: rows.map((r, i) => foreign[i]?.amount ?? Math.abs(r.amount)), billedIn: cur };
    }
  }
  return { values: rows.map((r) => Math.abs(r.amount)), billedIn: null };
}

/** Split a merchant's charges into price plateaus, ascending by value. */
function priceClusters(rows: ChargeRow[], values: number[]): Cluster[] {
  const indexed = rows.map((r, i) => ({ row: r, value: values[i]! }))
    .sort((a, b) => a.value - b.value);

  const out: Cluster[] = [];
  let current: typeof indexed = [];
  const flush = () => {
    if (!current.length) return;
    const dates = current.map((x) => x.row.date).sort();
    out.push({
      rows: current.map((x) => x.row),
      value: current[Math.floor(current.length / 2)]!.value,
      first: dates[0]!,
      last: dates.at(-1)!,
    });
    current = [];
  };

  for (const item of indexed) {
    if (current.length) {
      const ref = current[current.length - 1]!.value;
      const limit = Math.max(ref * PLATEAU_SPLIT_PCT, PLATEAU_SPLIT_FLOOR);
      if (item.value - ref > limit) flush();
    }
    current.push(item);
  }
  flush();
  return out;
}

/** One charge per day: several lines settling the same billing would otherwise
 *  produce gaps of zero and make any series look weekly. */
const datesOf = (rows: ChargeRow[]) => [...new Set(rows.map((r) => r.date))].sort();

/**
 * Grow each rhythmic cluster by absorbing the clusters that belong to it.
 *
 * Seeds are taken largest-first so the strongest evidence claims its plateaus
 * before a weaker series can. A candidate cluster is absorbed only when the
 * combined series keeps the same cycle and is no less regular than before —
 * which is what distinguishes an earlier price from an unrelated purchase that
 * happens to sit in a gap.
 */
function assembleSeries(input: Cluster[]): Array<{ rows: ChargeRow[]; rhythm: Rhythm }> {
  let clusters = input;
  const rhythmOf = (rows: ChargeRow[]) => detectRhythm(datesOf(rows));

  let seeds = clusters
    .map((c) => ({ cluster: c, result: rhythmOf(c.rows) }))
    .filter((s) => s.result.ok)
    .sort((a, b) => b.cluster.rows.length - a.cluster.rows.length);

  /* WHEN NO SINGLE PLATEAU IS ENOUGH, TRY THE MERCHANT AS A WHOLE.

     A real annual policy was missed exactly here: three charges, the third at a
     10% higher premium, so the price split them into a cluster of two and a
     cluster of one and neither had the three charges an annual cycle requires.
     The merchant as a whole did, and a 10% annual rise on a policy is precisely
     what this feature exists to surface.

     Only as a FALLBACK, never in competition with the per-plateau seeds: two
     subscriptions billed on the same day of the month have a perfectly rhythmic
     union, and preferring it would merge them into one with an amount that is
     neither of theirs. */
  if (!seeds.length && clusters.length > 1 && looksLikeOnePriceHistory(clusters)) {
    const all = clusters.flatMap((c) => c.rows);
    const result = rhythmOf(all);
    if (result.ok) {
      seeds = [{ cluster: { rows: all, value: 0, first: "", last: "" }, result }];
      clusters = [];
    }
  }

  const claimed = new Set<Cluster>();
  const series: Array<{ rows: ChargeRow[]; rhythm: Rhythm }> = [];

  for (const seed of seeds) {
    if (claimed.has(seed.cluster)) continue;
    claimed.add(seed.cluster);

    let rows = [...seed.cluster.rows];
    let rhythm = (seed.result as { ok: true; rhythm: Rhythm }).rhythm;

    // Repeat: absorbing an earlier plateau can make the one before it fit.
    for (let pass = 0; pass < clusters.length; pass++) {
      let grew = false;
      for (const c of clusters) {
        if (claimed.has(c)) continue;
        const merged = [...rows, ...c.rows];
        const r = rhythmOf(merged);
        // `- 1e-9` for float comparison only. The intent is "no worse".
        if (r.ok && r.rhythm.cycle === rhythm.cycle && r.rhythm.regularity >= rhythm.regularity - 1e-9) {
          claimed.add(c);
          rows = merged;
          rhythm = r.rhythm;
          grew = true;
        }
      }
      if (!grew) break;
    }
    series.push({ rows, rhythm });
  }
  return series;
}

/**
 * Could these price clusters be one subscription whose price moved?
 *
 * Two conditions, and the fallback that skips them invents subscriptions —
 * both of these were written after watching it do so.
 *
 * 1. SOME PRICE MUST REPEAT. A subscription has a price; three charges at three
 *    different amounts is variable spending however neatly they are spaced.
 *    Without this, three restaurant meals a quarter apart became a quarterly
 *    subscription — three single-charge clusters, sorted by date, look like a
 *    price history if nothing insists a price actually held.
 *
 * 2. THE PLATEAUS MUST NOT INTERLEAVE. This is the same test the whole file
 *    turns on: a price history is sequential. A shop where the bill is
 *    sometimes one amount and sometimes another produces clusters that alternate
 *    in time, and merging those made a coffee habit into a weekly subscription.
 */
function looksLikeOnePriceHistory(clusters: Cluster[]): boolean {
  if (!clusters.some((c) => new Set(c.rows.map((r) => r.date)).size > 1)) return false;

  const byDate = [...clusters].sort((a, b) => a.first.localeCompare(b.first));
  for (let i = 1; i < byDate.length; i++) {
    if (byDate[i]!.first <= byDate[i - 1]!.last) return false;
  }
  return true;
}

/** The plateaus of an assembled series, in time order, for the price history. */
function priceHistory(rows: ChargeRow[], values: number[]): PricePoint[] {
  const byDate = rows.map((r, i) => ({ date: r.date, value: values[i]! }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const out: PricePoint[] = [];
  for (const item of byDate) {
    const last = out.at(-1);
    if (last) {
      const limit = Math.max(last.amount * PLATEAU_SPLIT_PCT, PLATEAU_SPLIT_FLOOR);
      if (Math.abs(item.value - last.amount) <= limit) {
        last.to = item.date;
        last.charges++;
        continue;
      }
    }
    out.push({ amount: item.value, from: item.date, to: item.date, charges: 1 });
  }
  return out;
}

/**
 * A plateau with a single charge in the middle of a history is not a price
 * change, it is one odd month — a pro-rata charge, a partial refund, a
 * one-off add-on billed under the same descriptor. Reporting it as a price
 * change would put "went up, then came back down" in front of the reader every
 * time a service charged a different amount once.
 *
 * The LAST plateau is kept whatever its size, because a single charge at a new
 * price is exactly what a price rise looks like the month it happens — and
 * that is the case worth telling someone about.
 */
function significantPlateaus(history: PricePoint[]): PricePoint[] {
  if (history.length <= 1) return history;
  const kept = history.filter((p, i) => p.charges > 1 || i === history.length - 1);

  /* COALESCE WHAT IS NOW ADJACENT. Dropping the odd month out of the middle
     leaves the plateaus either side of it — at the SAME price — sitting next to
     each other, and two plateaus is what "the price changed" is read from. The
     reader was told the price went from €15 to €15. */
  const out: PricePoint[] = [];
  for (const p of kept) {
    const last = out.at(-1);
    if (last && Math.abs(p.amount - last.amount) <= Math.max(last.amount * PLATEAU_SPLIT_PCT, PLATEAU_SPLIT_FLOOR)) {
      last.to = p.to;
      last.charges += p.charges;
      continue;
    }
    out.push({ ...p });
  }
  return out;
}

const majorityCategory = (rows: ChargeRow[]): string | null => {
  const counts = new Map<string, number>();
  for (const r of rows) if (r.categoryId) counts.set(r.categoryId, (counts.get(r.categoryId) ?? 0) + 1);
  let best: string | null = null;
  let bestCount = 0;
  for (const [id, n] of counts) if (n > bestCount) { best = id; bestCount = n; }
  return best;
};

function confidenceOf(rhythm: Rhythm): Candidate["confidence"] {
  const needed = CYCLES[rhythm.cycle].minCharges;
  if (rhythm.regularity >= 0.9 && rhythm.charges >= needed + 1) return "high";
  if (rhythm.regularity >= 0.8) return "medium";
  return "low";
}

/**
 * Every recurring charge series in the rows given.
 *
 * Pure: no database, no clock beyond `asOf`, which defaults to today but is a
 * parameter so a test can assert on a fixed date rather than on whatever day
 * the suite happens to run.
 */
export function detectSubscriptions(rows: ChargeRow[], asOf = today()): Candidate[] {
  const out: Candidate[] = [];

  for (const [key, groupRows] of groupByMerchant(rows)) {
    const { values, billedIn } = clusterValues(groupRows);
    const valueOf = new Map(groupRows.map((r, i) => [r.id, values[i]!]));

    for (const { rows: seriesRows, rhythm } of assembleSeries(priceClusters(groupRows, values))) {
      const ordered = [...seriesRows].sort((a, b) => a.date.localeCompare(b.date));
      const seriesValues = ordered.map((r) => valueOf.get(r.id)!);
      const history = significantPlateaus(priceHistory(ordered, seriesValues));
      const currentPlateau = history.at(-1)!;
      const last = ordered.at(-1)!.date;

      /* The BILLED amount is what the price history is measured in — the whole
         point of reading the foreign leg. What actually left the account is the
         most recent charge in the account's own currency, and for a
         foreign-billed series that is the only amount the reader can reconcile
         against a statement. Both are carried; the UI shows each in its place. */
      const baseAmount = Math.abs(ordered.at(-1)!.amount);

      const nextCharge = nextChargeAfter(last, rhythm.cycle, asOf, rhythm.dayOfMonth);
      const spec = CYCLES[rhythm.cycle];
      const expected = addDays(last, Math.round(spec.days));
      const overdueDays = Math.max(0, daysBetween(addDays(expected, spec.tolerance), asOf));

      out.push({
        key: `${key}|${(billedIn ? baseAmount : currentPlateau.amount).toFixed(2)}`,
        /* `merchantSource`, not the counterparty: where an aggregator billed,
           the name and the domain must come from the same place the grouping
           did, or the row is titled after the payment processor. */
        name: displayName(ordered.map(merchantSource)),
        domain: ordered.map((r) => domainFrom(merchantSource(r))).find(Boolean) ?? null,
        currency: ordered[0]!.currency,
        amount: billedIn ? baseAmount : currentPlateau.amount,
        rhythm,
        first: ordered[0]!.date,
        last,
        nextCharge,
        overdueDays,
        /* One whole cycle past the grace period means TWO expected charges have
           not arrived. One missing charge is a skip and stays active — a debit
           can be late — but two is a cancellation. */
        status: overdueDays > spec.days ? "ended" : "active",
        transactionIds: ordered.map((r) => r.id),
        priceHistory: history,
        lifetimePaid: ordered.reduce((n, r) => n + Math.abs(r.amount), 0),
        categoryId: majorityCategory(ordered),
        accountId: ordered.at(-1)!.accountId,
        billedIn: billedIn ? { currency: billedIn, amount: currentPlateau.amount } : null,
        confidence: confidenceOf(rhythm),
      });
    }
  }

  /* Most expensive a year first. A reader scanning proposals is deciding what
     to keep, and the annual cost is what makes that decision. */
  return out.sort((a, b) =>
    b.amount * CYCLES[b.rhythm.cycle].perYear - a.amount * CYCLES[a.rhythm.cycle].perYear);
}

/**
 * Did the price move, and by how much?
 *
 * Returns null for a foreign-billed subscription whose base amount is all we
 * have: that series moves with the exchange rate and calling it a price change
 * would be wrong. Where the billed amount IS known, the comparison is made on
 * it, which is the honest version of the same question.
 */
export function priceChange(c: Candidate): { from: number; to: number; pct: number; on: string } | null {
  if (c.priceHistory.length < 2) return null;
  const previous = c.priceHistory.at(-2)!;
  const current = c.priceHistory.at(-1)!;
  if (previous.amount === 0) return null;
  return {
    from: previous.amount,
    to: current.amount,
    pct: ((current.amount - previous.amount) / previous.amount) * 100,
    on: current.from,
  };
}
