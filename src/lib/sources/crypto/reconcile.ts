/* ---------------------------------------------------------------------------
   Which crypto rows enrich an existing debit, which create one, and which are
   refused.

   THE MONEY IS ALREADY IN THE APP. A crypto purchase reaches the bunq payment
   feed as an ordinary outflow with the coin's name as its counterparty — the
   observed one is €500 out on 2025-08-14 against "Bitcoin" — so it is already
   counted, and counted as SPENDING, when it bought an asset. The export does
   not contribute that transaction. It contributes the three facts the bank feed
   lacks: which coin, how much of it, and at what price.

   PURE ON PURPOSE, AND THIS IS THE AGREED SEAM. Arrays in, decisions out: no
   database, no clock, no network. Every way this feature goes wrong produces a
   believable wrong number rather than an error — a doubled debit, a quantity on
   the wrong day's transaction, a row silently dropped — and none of those is
   catchable by a type or visible on a screen. Putting the whole decision here
   means every one of them is testable against a literal array.

   The I/O either side is deliberately thin: the adapter turns bytes into
   `CryptoTrade[]`, the caller turns `Decision[]` into writes, and neither makes
   a judgement of its own.
--------------------------------------------------------------------------- */

/** A row of the export, already parsed and nothing more. */
export type CryptoTrade = {
  /** YYYY-MM-DD */
  date: string;
  /** Verbatim, so an unrecognised one can be named rather than described. */
  kind: string;
  /** What left the account, fee included. The gross debit. */
  sourceAmount: number;
  sourceUnit: string;
  /** How much coin arrived. */
  targetAmount: number;
  targetUnit: string;
  /** The clean execution price — gross divided by quantity is NOT this. */
  targetPrice: number;
  targetPriceUnit: string;
  fee: number;
  feeUnit: string;
};

/**
 * A transaction the row might already be represented by.
 *
 * The caller decides what is eligible and excludes the crypto source's own
 * accounts — you enrich a BANK transaction and you create on your own. Passing
 * its own creations back in would make the second import re-decide the first.
 */
export type Candidate = {
  id: number;
  date: string;
  /** Signed. Money out is negative. */
  amount: number;
  currency: string;
};

/** What a row turns into, once decided. */
export type TradeFacts = {
  /** `coin:BTC`. Namespaced, because crypto has no ISIN. */
  securityId: string;
  coin: string;
  /** Signed: positive on a buy. */
  quantity: number;
  /** The clean execution price. */
  pricePerShare: number;
  /** Signed gross, fee included. */
  amount: number;
  currency: string;
  date: string;
  description: string;
  fee: number;
};

export type Decision =
  | { action: "enrich"; transactionId: number; facts: TradeFacts }
  | { action: "create"; externalId: string; facts: TradeFacts }
  | { action: "refuse"; reason: string };

/**
 * The kinds whose column layout has actually been observed.
 *
 * EXACTLY ONE, AND THAT IS NOT TIMIDITY. The export used to establish this
 * format contained a single BUY. A SELL's source and target columns plainly
 * mean the other thing — the coin leaves and the euros arrive — so reading one
 * with these rules yields a quantity of euros priced in bitcoin: the right
 * shape, the wrong number, and no error. A swap has never been seen at all.
 *
 * Refusing names the kind and counts it, and the rest of the file still
 * imports. Widening this list is a one-line change the day a real row of that
 * kind exists to check it against.
 */
const OBSERVED_KINDS = new Set(["BUY"]);

/**
 * A number as text, for an identifier and for prose.
 *
 * `String`, DELIBERATELY, AND NOT A FIXED NUMBER OF PLACES. This was
 * `toFixed(12)` with the trailing zeros stripped, which reads better and
 * silently collides: any quantity below 5e-13 renders as `"0."`, so two
 * different dust trades get the SAME identifier and the second upserts over the
 * first. A lost trade, no error, and a position quietly short by whatever it
 * was. JavaScript's own number-to-string is round-trip exact, so distinct
 * doubles always give distinct text — which is the only property an identifier
 * needs. It also prints 0.00456422 as `0.00456422`, because exponent notation
 * only starts below 1e-6.
 */
const plain = (n: number) => String(n);

/**
 * Two money amounts that are the same amount.
 *
 * NOT `===`. The export's figure is parsed from text and the bank's is a
 * SQLite REAL that may have been arrived at by arithmetic; two routes to the
 * same cent can differ in the last bit, and an exact comparison would then
 * create a duplicate transaction rather than enrich the real one — the precise
 * double count this feature exists to prevent. Half a cent is below the
 * smallest difference that could mean anything, so this does not loosen the
 * rule: two same-day amounts within half a cent of each other are ambiguous
 * whichever way they are compared, and are refused either way.
 */
const sameMoney = (a: number, b: number) => Math.abs(Math.abs(a) - Math.abs(b)) < 0.005;

/**
 * An identifier derived from what the row SAYS, never from where it sits.
 *
 * A re-export covering a different date range shifts every row's index. An
 * index-derived id would then describe a different trade, so re-importing
 * would duplicate the whole history instead of recognising it.
 *
 * The occurrence suffix is the one concession, and it is weaker than the rest
 * of this rule — say so rather than let someone find out. The export carries no
 * row id, so two identical buys on one day are indistinguishable by content
 * alone and a content-only id would collide and silently lose one. "The second
 * row that says exactly this" survives a re-export of the SAME rows, which
 * "the ninth row in the file" does not.
 *
 * IT DOES NOT SURVIVE A WIDER RE-EXPORT. Pull a range that reaches back far
 * enough to include an earlier identical trade and every later occurrence
 * shifts by one, so those rows re-import as duplicates. Nothing in the file can
 * fix that — identical rows carry nothing to tell them apart — and it is
 * recorded here rather than papered over. It bites only where a trade is
 * repeated to the cent and the quantity on one day, which has never been
 * observed.
 */
function externalIdFor(t: CryptoTrade, occurrence: number): string {
  const content = [
    t.date, t.kind, plain(t.sourceAmount), t.sourceUnit,
    plain(t.targetAmount), t.targetUnit, plain(t.targetPrice), plain(t.fee),
  ].join(":");
  return occurrence === 0 ? content : `${content}#${occurrence + 1}`;
}

/** Does this candidate look like the debit that paid for this trade? */
function matches(c: Candidate, t: CryptoTrade): boolean {
  /* THE MATCH RULE. An outflow, on exactly this date, for exactly this gross,
     in this currency. Agreed before it was written, and deliberately the tight
     version: a late settlement creates a visible duplicate, where a looser rule
     would attach to whatever else was spent that day and nothing afterwards
     would show it. */
  return c.date === t.date
    && c.currency === t.sourceUnit
    && c.amount < 0
    && sameMoney(c.amount, t.sourceAmount);
}

/** Why this row cannot be read at all, if it cannot. Nothing to do with matching. */
function unreadable(t: CryptoTrade): string | null {
  if (!OBSERVED_KINDS.has(t.kind.toUpperCase())) {
    return `"${t.kind}" is not a kind of row this import has ever seen, so what its `
      + `columns mean is unverified. Only ${[...OBSERVED_KINDS].join(", ")} is read. `
      + `Refused rather than guessed, because guessing produces a wrong quantity `
      + `rather than an error.`;
  }
  /* ONE CURRENCY, OR THE ARITHMETIC MEANS NOTHING. What proves the fee is
     inside the gross is `source = quantity x price + fee`, and three figures in
     three currencies cannot be added. They were one currency in the observed
     row; if they are ever not, the cost basis would carry a currency bet nobody
     asked for. */
  if (t.sourceUnit !== t.targetPriceUnit || t.sourceUnit !== t.feeUnit) {
    return `the amount is in ${t.sourceUnit}, the price in ${t.targetPriceUnit} and the `
      + `fee in ${t.feeUnit}. Mixed currencies cannot be reconciled into one cost, `
      + `and adding them at par would be a silent currency bet.`;
  }
  return null;
}

export function reconcileCrypto(trades: CryptoTrade[], candidates: Candidate[]): Decision[] {
  const seen = new Map<string, number>();

  /* WHY EACH ROW IS UNREADABLE, IF IT IS, BEFORE ANY MATCHING HAPPENS. A row
     refused for its kind must not also count as wanting a debit: a SELL beside
     a BUY for the same amount on the same day would otherwise make the BUY look
     contested and refuse it too, so one unreadable row would take a good one
     down with it. */
  const unread = trades.map(unreadable);

  /* WHICH ROWS WANT WHICH DEBIT, worked out before any of them gets one.
     Deciding row by row lets two rows each see the same single candidate, each
     be perfectly entitled to it, and both enrich it — and a transaction carries
     one security, so the write path drops the second coin without a word. The
     count is needed up front because the first row cannot know a later one is
     coming. */
  const claims = new Map<number, number>();
  trades.forEach((t, i) => {
    if (unread[i]) return;
    for (const c of candidates) {
      if (matches(c, t)) claims.set(c.id, (claims.get(c.id) ?? 0) + 1);
    }
  });

  return trades.map((t, i): Decision => {
    const why = unread[i];
    if (why) return { action: "refuse", reason: why };

    const coin = t.targetUnit.toUpperCase();
    const facts: TradeFacts = {
      securityId: `coin:${coin}`,
      coin,
      // Signed positive: a buy adds to the position. The historical position
      // size is unknowable without this, and every return figure collapses.
      quantity: t.targetAmount,
      // The CLEAN price. `sourceAmount / targetAmount` is the dirty one — 0.50%
      // high on the observed row — and using it buries the fee in the basis for
      // as long as the position is held.
      pricePerShare: t.targetPrice,
      // The GROSS debit, matching what actually left the account.
      amount: -Math.abs(t.sourceAmount),
      currency: t.sourceUnit,
      date: t.date,
      description: `Purchase of ${plain(t.targetAmount)} ${coin}`,
      fee: t.fee,
    };

    const hits = candidates.filter((c) => matches(c, t));

    /* CONTESTED THE OTHER WAY: this row has exactly one candidate, but so does
       another row, and it is the same one. Refused symmetrically with the case
       below rather than assigned in file order — order would decide which coin
       got the real debit and which got an invented one, and for two coins
       bought for the same amount on the same day that is a mis-attribution
       nothing afterwards can show. */
    const contested = hits.filter((h) => (claims.get(h.id) ?? 0) > 1);
    if (hits.length === 1 && contested.length === 1) {
      return {
        action: "refuse",
        reason: `${claims.get(hits[0]!.id)} rows of this export are each for `
          + `${t.sourceAmount} ${t.sourceUnit} on ${t.date}, and transaction `
          + `${hits[0]!.id} is the only debit that matches any of them. One debit `
          + `cannot have bought them all, so none is attached to it.`,
      };
    }

    if (hits.length > 1) {
      return {
        action: "refuse",
        reason: `${hits.length} transactions on ${t.date} are for ${t.sourceAmount} `
          + `${t.sourceUnit} (ids ${hits.map((h) => h.id).join(", ")}). Attaching the coin to `
          + `the wrong one is invisible afterwards, so it is attached to none of them.`,
      };
    }
    if (hits.length === 1) return { action: "enrich", transactionId: hits[0]!.id, facts };

    const key = externalIdFor(t, 0);
    const occurrence = seen.get(key) ?? 0;
    seen.set(key, occurrence + 1);
    return { action: "create", externalId: externalIdFor(t, occurrence), facts };
  });
}
