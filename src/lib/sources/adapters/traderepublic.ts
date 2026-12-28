import { col, date, num, parseCsv, syntheticId, type Row } from "../csv";
import { accumulate, closed as closedOf, held, ISIN, toHolding, type PositionMove } from "../positions";
import type { FetchResult, RawHolding, RawTransaction, SourceAdapter } from "../types";

/* ---------------------------------------------------------------------------
   Trade Republic — CSV (Transaction Export).

   In the app: Profile → Account Statements → Transaction Export.

   VERIFIED against a real export. The actual columns are far
   richer than the format documented in third-party write-ups, and using the
   native fields removes several guesses:

     datetime, date, account_type, category, type, asset_class, name, symbol,
     shares, price, amount, fee, tax, currency, original_amount,
     original_currency, fx_rate, description, transaction_id,
     counterparty_name, counterparty_iban, payment_reference, mcc_code

   `transaction_id` is present on every row and is the correct idempotency key.
   A content hash including the row index — the earlier fallback — breaks the
   moment you re-export a different date range: the same transaction lands at a
   different index, gets a different id, and duplicates.

   THE MODELLING POINT: a securities purchase is not spending. Buying an ETF
   converts cash into an asset, leaving net worth unchanged, so trades are
   marked internal (still visible and reconcilable, never in a spend bucket)
   and instead accumulate into positions. Dividends and interest are income;
   fees and withheld tax are costs.
--------------------------------------------------------------------------- */

/** TR's own `type` vocabulary, observed in a real export. */
const TYPE = {
  BUY: /^(buy|kauf|savings_?plan|sparplan)/i,
  SELL: /^(sell|verkauf)/i,
  DIVIDEND: /^dividend/i,
  INTEREST: /^interest/i,
  // The direction word is matched at ANY underscore boundary, not only at the
  // start of the type. TR spells one movement three ways — CUSTOMER_OUTPAYMENT,
  // CUSTOMER_OUTBOUND_REQUEST, TRANSFER_INSTANT_OUTBOUND — and the anchored
  // pattern that preceded this saw only the first. The other two fell through to
  // the positive branch of the sign derivation below, so cash leaving the account
  // was recorded as cash arriving: an error of twice the amount, in the direction
  // that flatters the balance, with nothing on screen to betray it. Both
  // directions are spelled the same way, so both patterns get the same treatment
  // — the inbound side happened to be right by luck of naming, not by design.
  DEPOSIT: /(^|_)(customer)?(inpayment|inbound|incoming|deposit|einzahlung)/i,
  WITHDRAWAL: /(^|_)(customer)?(outpayment|outbound|outgoing|withdraw|auszahlung)/i,
  FEE: /^(fee|gebühr)/i,
  // This also claims TAX_OPTIMIZATION, TR's year-end loss offsetting, so that
  // row is classified and booked as a cost. Left that way deliberately: the only
  // one ever seen carries a zero amount, so its direction has never been
  // observed, and giving it a key of its own means choosing a sign from nothing.
  // Revisit when a non-zero one turns up — `traderepublic-signs.test.ts` pins
  // the decision so that revisit is a conversation rather than a silent edit.
  TAX: /^(tax|steuer)/i,
  // NOT in the negative set below, so anything matching this is booked as money
  // arriving: right for a refund, wrong for a purchase. No card row has yet been
  // catalogued out of a real export, so the direction is unsettled rather than
  // known wrong — do not pick one without a row in front of you. Note that
  // PAYMENT_OUTBOUND and PAYMENT_INBOUND, which match this too, are already
  // signed correctly by the direction patterns above.
  CARD: /^(card|paypal|payment)/i,
  /* SHARES, NEVER CASH — and they are named here only because they are now
     handled. Until the guard above was relaxed these two returned before the
     unrecognised-types tally was even reached, so the warning that was supposed
     to have caught them on the first import never mentioned them: invisible in
     the data AND invisible in the complaint about the data.

     Admitting them fixed that and immediately created the opposite problem. A
     type that is correctly handled has no business in a warning headed
     "imported but not classified", and one that recurs on every export is how a
     reader learns to stop reading warnings — the exact failure `warnings.ts`
     grades against. So they are vocabulary now, and carry no sign of their own
     because they carry no amount. */
  /* Fund income, and a separate key from DIVIDEND rather than folded into it.
     Observed as a small positive with no share count, which the sign rules
     already get right — so the only thing being fixed is that an entirely
     ordinary row was reported as unrecognised on every single import, which is
     how a reader is taught to stop reading the warning that matters. Not
     merged into DIVIDEND because that pattern also drives the label, and these
     rows arrive with no instrument name to put in one. */
  DISTRIBUTION: /^distribution/i,
  DELIVERY: /^(free_?delivery|delivery)/i,
  EXCHANGE: /^(tax_?exchange|share_?class)/i,
  // A promotional credit. Income, and named here mainly so it stops appearing in
  // the unrecognised-types warning, where a permanent entry teaches the reader to
  // ignore the warning that finally matters.
  GIFT: /^gift/i,
};

const CASH = "cash";
const DEPOT = "depot";

/** Map TR's asset_class onto the app's vocabulary. */
const ASSET_CLASS: Record<string, string> = {
  FUND: "equity-etf", STOCK: "stock", BOND: "bond", CRYPTO: "crypto", DERIVATIVE: "derivative",
};

export const tradeRepublicAdapter: SourceAdapter = {
  id: "traderepublic",
  name: "Trade Republic",
  kind: "csv",
  country: "DE",
  formats: ["csv"],
  category: "broker",
  description:
    "CSV transaction export covering the cash and securities accounts. Trades build " +
    "positions rather than counting as spending; dividends and interest count as income.",
  setupHint:
    "Trade Republic app → Profile → Account Statements → Transaction Export. " +
    "Choose the period, export as CSV, then drop the file here.",
  capabilities: {
    /* `"derives"`, NOT `false`. The Transaction Export has no balance column, so
       this adapter emits no balance row — and its rows ARE a complete ledger of
       one cash pot, so the balance is their sum. `lib/balances.ts` does the
       summing and states the five preconditions; declaring it here is this
       adapter saying what its own export means, which is the only place that
       fact is known. Summed over a full history it reproduces the figure
       the broker's own statement reports. */
    accounts: true, transactions: true, balances: "derives", holdings: "derives", incremental: false,
    /* #47. A dividend's `amount` is its gross and `tax` is taken from it, so the
       two rows sum to the cash received (which is also why the derived balance
       reconciles). A German bank, deducting German tax for a resident. And one
       `tax` figure per event that the export does not break down, which the
       evidence says includes tax abroad: a "lump", never split by Khipu
       (docs/research/tax-germany-research.md § Sources). Its income is Anlage
       KAP Zeile 7's, built from these rows; only the tax lines stay withheld. */
    taxAtSource: { payments: "gross", deductsFor: [{ country: "DE" }], breakdown: "lump" },
    /* --- #157 --- */
    /* #151: a card payment abroad carries the export's own original_amount/_currency. */
    originalAmounts: "records",
    /* --- end #157 --- */
  },

  detect(fileName, head) {
    if (!/\.csv$/i.test(fileName)) return false;
    const h = head.toLowerCase();
    if (/trade\s*republic|traderepublic/i.test(fileName)) return true;
    // The native header is distinctive enough to match on directly.
    return h.includes("transaction_id") && h.includes("asset_class") && h.includes("account_type");
  },

  async parse(content: Buffer, fileName: string): Promise<FetchResult> {
    const { rows, headers } = parseCsv(content.toString("utf8"));
    const warnings: string[] = [];
    if (!rows.length) return { accounts: [], transactions: [], holdings: [], warnings: ["Empty file."] };

    const transactions: RawTransaction[] = [];
    /* Collected in file order and folded afterwards, by the same function the
       importer uses to rebuild the depot from stored history. Accumulating
       inline here is what let the two drift apart — see `positions.ts`. */
    const moves: PositionMove[] = [];
    const unknownTypes = new Map<string, number>();
    /* Types the adapter classifies but has no DIRECTION for, which is not the
       same as an unrecognised type and is worth saying separately: these rows
       took the sign the file gave them rather than one derived from a rule. */
    const undirected = new Map<string, number>();
    let skipped = 0, fxRows = 0, noNativeId = 0;

    rows.forEach((r: Row, i) => {
      const d = date(col(r, "date", "datetime", "Date", "Datum"));
      const type = (col(r, "type", "Type", "Typ") ?? "").trim();
      const group = (col(r, "category", "Category") ?? "").trim();      // CASH | TRADING
      const amount = num(col(r, "amount", "Amount", "Betrag"));
      const currency = (col(r, "currency", "Currency") ?? "EUR").slice(0, 3).toUpperCase();
      const symbol = col(r, "symbol", "Symbol", "Ticker", "ISIN");
      const name = col(r, "name", "Name", "Instrument") ?? symbol;
      const shares = num(col(r, "shares", "Shares", "Stück"));
      const price = num(col(r, "price", "Price", "Kurs"));
      const fee = num(col(r, "fee", "Fee", "Gebühr")) ?? 0;
      const tax = num(col(r, "tax", "Tax", "Steuer")) ?? 0;
      const assetClass = (col(r, "asset_class", "assetClass") ?? "").trim();
      const nativeId = col(r, "transaction_id", "transactionId", "id");
      const cpName = col(r, "counterparty_name", "counterpartyName");
      const cpIban = col(r, "counterparty_iban", "counterpartyIban");
      const reference = col(r, "payment_reference", "description", "Description");
      const origCcy = col(r, "original_currency");
      const origAmount = num(col(r, "original_amount"));

      const isBuy = TYPE.BUY.test(type), isSell = TYPE.SELL.test(type);
      const isTrade = isBuy || isSell;

      /* WHAT ACTUALLY MOVES SHARES, which is not the same as what mentions them.
       *
       * khipu-private#82 said the accumulator should ask "does this row carry shares" rather
       * than "is this a trade", and taken literally that is wrong. A DIVIDEND
       * row states the holding it was PAID ON — a share count it does not move.
       * Gated on the presence of a number, every distribution added itself to
       * the position: a quarterly payer drifted a few per cent a year, a
       * monthly REIT reconstructed three orders of magnitude too large, and
       * instruments sold years ago were rebuilt out of their own dividend
       * history. Caught in an import preview before anything was written.
       *
       * The correct reading of khipu-private#82 is that DELIVERIES AND CORPORATE ACTIONS
       * move shares as surely as trades do — not that the type stops mattering.
       * So this is a list of types, and a type absent from it that turns up
       * carrying a share count moves nothing, which is the safe direction: a
       * position that is missed can be seen and reported, a position inflated
       * by its own income cannot. */
      const movesPosition = isTrade || TYPE.DELIVERY.test(type) || TYPE.EXCHANGE.test(type);
      const movesShares = movesPosition && shares !== undefined && shares !== 0;

      /* A DATE, AND THEN EITHER MONEY OR SHARES THAT MOVE.
       *
       * This required an amount, which discarded every row that moves shares
       * without moving cash: a securities transfer out, and both legs of a
       * share-class migration. Those rows are not malformed and not
       * uninteresting — they are the only record that a position left the
       * account, and dropping them stranded the shares in `holdings`
       * permanently. A row with neither is still refused; it has nothing in it
       * to record — and "shares" here means shares that MOVE, so an
       * unrecognised type mentioning a holding does not sneak in as a
       * zero-amount cash row. */
      if (!d || (amount === undefined && !movesShares)) { skipped++; return; }
      if (!nativeId) noNativeId++;
      if (origCcy && origCcy.toUpperCase() !== currency) fxRows++;


      // `category` is TR's own split and is more reliable than inferring from
      // type — but it does not cover everything that touches the depot. A
      // FREE_DELIVERY arrives under `DELIVERY` and a migration under
      // `CORPORATE_ACTION`, and both move securities. Anything that MOVES
      // shares belongs to the depot whatever TR filed it as — a dividend
      // merely naming a share count does not, and is cash.
      const account = group.toUpperCase() === "TRADING" || isTrade || movesShares ? DEPOT : CASH;

      // Derive the sign from the transaction type rather than trusting the
      // amount column, so an upstream convention change cannot invert the books.
      // A share movement carries no amount at all, so it books as zero: no
      // money moved, and inventing a figure would put a phantom credit into the
      // cashflow.
      //
      // BUT ONLY WHERE THE ADAPTER HAS AN OPINION, which is the half of that
      // design that was missing. `Math.abs` threw the file's own sign away and
      // the default was POSITIVE, so a type not named below was not an
      // unclassified row — it was a wrong number, in the direction that
      // flatters the balance. That is exactly how two outbound spellings were
      // booked as income for years, and `TYPE.CARD` is the same trap still
      // armed: a card purchase is not in the negative set.
      //
      // So where the direction is UNDECIDED, the export's own sign is used. It
      // signs its outflows negative, and that is strictly better information
      // than a default — it is a fact about the row rather than a guess about
      // the vocabulary. A type this adapter DOES know still ignores the amount
      // column entirely, so a convention change upstream cannot invert a
      // deposit into a withdrawal, which is what the rule was for.
      const out = isBuy || TYPE.WITHDRAWAL.test(type) || TYPE.FEE.test(type) || TYPE.TAX.test(type);
      const inbound = isSell || TYPE.DEPOSIT.test(type) || TYPE.DIVIDEND.test(type)
        || TYPE.INTEREST.test(type) || TYPE.GIFT.test(type) || TYPE.DISTRIBUTION.test(type);
      let signed = out ? -Math.abs(amount ?? 0)
        : inbound ? Math.abs(amount ?? 0)
        : (amount ?? 0);
      if (!out && !inbound && amount !== undefined) undirected.set(type, (undirected.get(type) ?? 0) + 1);

      const label = name && isTrade ? `${type} ${name}`
        : name && TYPE.DIVIDEND.test(type) ? `${type} ${name}`
        : reference ? `${type} — ${reference}`.slice(0, 120)
        : type || "transaction";

      const isinCol = col(r, "isin", "ISIN");
      /* #47: a payment names the Security it was paid on, so a Tax pack can
         classify it. Only income types, and only an identifier that is an ISIN. */
      const isPayment = account === CASH && (TYPE.DIVIDEND.test(type) || TYPE.DISTRIBUTION.test(type)
        || TYPE.INTEREST.test(type));
      const paidOn = isPayment && ISIN.test(isinCol ?? symbol ?? "") ? (isinCol ?? symbol) : undefined;
      /* Native id first — the only key stable across differing export ranges. ONE
         COMPUTATION, read again by the tax row's link below, so the link cannot
         name a payment id the payment was not given. The fee and tax rows keep
         their own, shorter synthetic inputs: changing them would re-key rows
         already imported, and an import is idempotent only on unchanged ids. */
      const externalId = nativeId ?? syntheticId([d, type, symbol, shares, amount], i);
      /* #151: what a payment in another currency charged, as the export states
         it. Both columns or neither, and never on a row in the account's own
         currency, where `original_amount` would only repeat `amount`. Its own
         sign is not trusted: no foreign row has yet been catalogued out of a real
         export, so the direction is the booked row's, which the rules above
         settle. A zero booked amount moved no money and has none to give. */
      const foreignCcy = (origCcy ?? "").trim().toUpperCase();
      const original = /^[A-Z]{3}$/.test(foreignCcy) && foreignCcy !== currency
        && origAmount !== undefined && signed !== 0
        ? { originalAmount: Math.sign(signed) * Math.abs(origAmount), originalCurrency: foreignCcy }
        : {};
      transactions.push({
        externalId,
        accountExternalId: account,
        date: d, amount: signed, currency,
        description: label,
        counterparty: cpName ?? name ?? null,
        counterpartyIban: cpIban ?? null,
        // The export already signs shares negative on a sell, so this needs no
        // sign of its own — see the position accumulator below.
        //
        // ON ANY SHARE-MOVING ROW, not only a trade. khipu-private#83 rebuilds the depot
        // from stored history, and a delivery whose quantity was never
        // recorded would rebuild as though the shares had never left.
        ...(movesShares ? {
          securityIsin: ISIN.test(isinCol ?? symbol ?? "") ? (isinCol ?? symbol) : undefined,
          quantity: shares,
          pricePerShare: price,
          /* THE TYPE IS THE FACT: a buy or a sell is a trade, and a delivery or
           * a corporate action moves shares for no consideration. Said here,
           * where the type is known, because nothing downstream can recover it
           * from the amount or the price (khipu-private#99). */
          movement: isTrade ? "trade" as const : "transfer" as const,
        } : {}),
        ...(paidOn ? { paidOnIsin: paidOn } : {}),
        ...original,
      });

      if (fee > 0) {
        transactions.push({
          externalId: `${nativeId ?? syntheticId([d, type, symbol], i)}-fee`,
          accountExternalId: CASH, date: d, amount: -Math.abs(fee), currency,
          description: `Fee — ${name ?? type}`, counterparty: "Trade Republic", counterpartyIban: null,
        });
      }
      if (tax > 0) {
        transactions.push({
          externalId: `${nativeId ?? syntheticId([d, type, symbol], i)}-tax`,
          accountExternalId: CASH, date: d, amount: -Math.abs(tax), currency,
          description: `Tax withheld — ${name ?? type}`, counterparty: "Trade Republic", counterpartyIban: null,
          /* #47: TAX AT SOURCE OF THE PAYMENT ON THIS ROW, when that payment is in
             the same (cash) account; a sale's tax names a depot row, and a link
             is only ever within one account. ONE LUMP, NOT SPLIT: the export has a
             single `tax` figure and Trade Republic does not say what it holds
             (the evidence is that it mixes tax abroad with tax at home), so no
             country is set and the adapter declares `breakdown: "lump"`. The
             description is left as it was, so ADR-0021's dividend reading, which
             does not net this row, is unchanged. */
          ...(isPayment ? { taxOf: externalId, ...(paidOn ? { paidOnIsin: paidOn } : {}) } : {}),
        });
      }

      /* NOT GATED ON `isTrade`, WHICH IS THE SECOND HALF OF THE SAME BUG.
       *
       * Only a BUY or a SELL could move a position, so a delivery out and a
       * migration were ignored here even once the guard above let them in.
       * Deliveries and corporate actions move positions; the question is
       * whether the row carries shares, not what TR called it.
       *
       * `signed` rather than `amount`, so the cost rule reads one convention:
       * money that left is negative, here and in the database. */
      if (movesShares && symbol) {
        moves.push({
          securityId: symbol, name: name ?? symbol, assetClass,
          quantity: shares, pricePerShare: price, amount: signed,
        });
      }

      const known = Object.values(TYPE).some((re) => re.test(type));
      if (!known && type) unknownTypes.set(type, (unknownTypes.get(type) ?? 0) + 1);
    });

    const positions = accumulate(moves);
    const closed = closedOf(positions);
    const costless = held(positions).filter((p) => p.costUnknown);
    // Closed positions are dropped, not shown at zero — but only after the
    // sign is right, or open positions get dropped too.
    const holdings: RawHolding[] = held(positions).map(
      (p) => toHolding(p, DEPOT, ASSET_CLASS[p.assetClass ?? ""] ?? "unknown"),
    );

    if (holdings.length) {
      warnings.push(
        `${holdings.length} positions reconstructed from trade history. Their value is COST BASIS, ` +
        `not market value — the export carries no current prices, so Portfolio figures will be ` +
        `wrong until a price source is added.`,
      );
    }
    if (closed.length) {
      /* "CLOSED", NOT "SOLD", AND THE DIFFERENCE IS NOW REAL. Until share
         movements with no cash leg were imported, a position could only reach
         zero by being sold, so the two words meant the same thing. They no
         longer do: a transfer out to another broker closes a position here and
         sells nothing, and the owner still holds the shares. Naming those as
         sold is a confidently wrong statement about somebody's money, which is
         the one thing this app is written not to do. */
      warnings.push(
        `${closed.length} position${closed.length === 1 ? " was" : "s were"} closed in this ` +
        `period — sold, or transferred out — and ${closed.length === 1 ? "is" : "are"} not ` +
        `listed as holdings: ${closed.map((c) => c.name).join(", ")}.`,
      );
    }
    if (skipped) {
      warnings.push(`${skipped} rows skipped: no usable date, and no amount or share count.`);
    }
    /* SAID, NOT SHOWN AS ZERO. AGENTS.md: a gap in the data is not a gap in the
       finances, and the difference has to be stated in those words. A position
       that opened with shares and no cost would otherwise be reported at a
       cost basis of zero and read as entirely gain. */
    if (costless.length) {
      const named = [...new Set(costless.map((p) => p.name))]; // a Set: indexOf per name was quadratic (F-f9a0917156)
      warnings.push(
        `${named.length} position${named.length === 1 ? "" : "s"} gained shares with no price and ` +
        `no cash behind them, so their cost basis is not known from this file and is understated: ` +
        `${named.join(", ")}. This is what a share-class migration looks like — the cost stayed ` +
        `with the identifier the shares left.`,
      );
    }
    if (noNativeId) {
      warnings.push(
        `${noNativeId} rows had no transaction_id and fell back to a content hash — ` +
        `re-importing an overlapping export could duplicate those.`,
      );
    }
    if (fxRows) {
      warnings.push(
        `${fxRows} rows were originally in a different currency. The settled ${"EUR"} amount is ` +
        `used, and the original amount and currency are kept beside it where the file states both.`,
      );
    }
    if (undirected.size) {
      warnings.push(
        `${[...undirected.entries()].map(([t, n]) => `${t} (${n}×)`).join(", ")}` +
        ` — this adapter has no direction rule for ${undirected.size === 1 ? "that type" : "those types"},` +
        ` so the sign in the file was used as given rather than derived.`,
      );
    }
    if (unknownTypes.size) {
      warnings.push(
        `Unrecognised types: ${[...unknownTypes.entries()].map(([t, n]) => `${t} (${n}×)`).join(", ")}` +
        ` — imported but not classified.`,
      );
    }
    warnings.push(`${rows.length} rows read. Columns: ${headers.join(", ")}`);

    return {
      accounts: [
        { externalId: CASH, name: "Trade Republic cash", kind: "checking", currency: "EUR", iban: null },
        { externalId: DEPOT, name: "Trade Republic depot", kind: "brokerage", currency: "EUR", iban: null },
      ],
      transactions, holdings, warnings,
    };
  },
};
