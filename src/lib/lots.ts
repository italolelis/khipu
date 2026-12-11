import { coinUnits } from "@/lib/format";
import { periodPassesOn } from "@/lib/holding-period";
import { DEFAULT_PAGE_SIZE, PAGE_SIZES } from "@/lib/page-size";

/* ---------------------------------------------------------------------------
   Per-lot cost basis, and which lot a disposal consumes.

   A position carries ONE cost figure everywhere else in this app. That answers
   "what did this cost me" and cannot answer "which of these did I sell", which
   is the question every disposal and every holding period rests on. Two
   purchases at different prices folded into an average do not approximate that
   answer, they destroy it: nothing downstream can recover the lots from a total.

   THE DISPOSAL ORDER IS THE ENTIRE RISK OF THIS FILE. First-in-first-out,
   last-in-first-out and highest-cost-first each produce a different gain for the
   same trades. All three are defensible, all three look identical on screen, and
   a portfolio that switched between them would report a different history with
   nothing anywhere saying why. So there is ONE order, it is named rather than
   implied by a sort, and `DISPOSAL_ORDER` exists so a screen can say which.

   WHY FIFO. It is the common default, it is what German law requires of crypto
   (§23 EStG) and the owner is resident there, and — decisively for a general
   app — it is the only one of the three that needs no input beyond the trade
   history itself. A preference would mean every stored figure depends on a
   setting somebody can change, which is a different and worse shape. The app
   states what things cost; it does not advise, and a lot is a date and a
   number rather than a tax position.

   NOT STORED, DERIVED. `AGENTS.md`: transactions are the grain and aggregates
   are derived on read. A lots table would be a second copy of something the
   trade history already fully determines, and a stored rollup that can disagree
   with its own transactions is the failure that rule exists to prevent. It also
   makes the ticket's idempotency requirement true by construction rather than
   by a migration being careful.

   NO DATABASE, NO NETWORK, AND THE CLOCK IS AN ARGUMENT. Nothing here reads
   `Date.now()`. Every interesting case in a holding period IS a boundary — the
   day before, the day itself, a leap year — and a function that reads the date
   cannot be tested at one. There is deliberately no fallback to today, because
   a fallback is the version that gets used by accident.
--------------------------------------------------------------------------- */

/** The order a disposal consumes lots in. Named so a screen can say it. */
export const DISPOSAL_ORDER = "first-in, first-out";

/**
 * One trade, as the history has it.
 *
 * SIGNED, AND THE SIGNS ARE THE FEED'S OWN. Quantity is positive for an
 * acquisition and negative for a disposal; amount is negative when money left.
 * Applying a sign here would double-negate the disposals that already carry
 * one — the trap `AGENTS.md` records under broker data, found once, then
 * reintroduced in the next adapter.
 */
export type LotTrade = {
  date: string; quantity: number; amount: number;
  /**
   * What units that arrived WITHOUT MONEY are recognised as having cost: a
   * Reward's market value on the day it arrived, in the ledger's currency
   * (`GLOSSARY.md` § Reward). Read only when `amount` is exactly zero — a
   * purchase is costed by what left the account, and a basis cannot restate
   * it. Absent on every other trade, and an acquisition with neither money nor
   * a basis is still refused.
   */
  basis?: number;
  /**
   * WHAT KIND OF EVENT THIS WAS, as the adapter recorded it (`db/schema.ts` §
   * movement). The one thing that tells "nothing was paid" (a delivery) from
   * "what was paid rounds to nothing" (a sale whose proceeds are fractions of a
   * cent): both arrive here with an amount of zero. Null or absent means the
   * source did not say, and is read as it always was — a zero-amount disposal
   * is a transfer — so no row imported before the type was recorded can turn
   * into a fabricated sale.
   */
  movement?: "trade" | "transfer" | null;
  /**
   * The out-leg of a PAIRED ISIN CHANGE (`lib/isin-change.ts`): the position goes
   * on under another identifier. What it consumes is reported in
   * `LotLedger.continued` for the new instrument to take, instead of being
   * refused as units that "left with no consideration".
   */
  continues?: true;
  /**
   * Names the change this out-leg belongs to, and comes back on its `continued`
   * entry. Several changes of one instrument can fall on one day; the date alone
   * would hand every in-leg all of their lots.
   */
  change?: string;
  /**
   * The in-leg of that change: lots that arrive WITH the units, carrying their own
   * dates and costs. A holding period does not restart because a broker renamed
   * the line, and units that arrive with a cost are not "an acquisition with no
   * cost to spread over it".
   */
  carry?: Array<{ date: string; quantity: number; unitCost: number }>;
};

/** An acquisition, with however much of it is still held. */
export type Lot = {
  date: string;
  /** Still held. A lot consumed in full is removed rather than kept at zero. */
  quantity: number;
  /** Cost of one unit, gross of fees — what actually left the account. */
  unitCost: number;
};

/** What one disposal took, and from where. */
export type Disposal = {
  date: string;
  quantity: number;
  /** Cost basis of what left, which is what a gain is measured against. */
  cost: number;
  /**
   * Proceeds for the part that was MATCHED, prorated when the rest was refused.
   *
   * Not the feed's raw amount, and the difference is a wrong gain rather than a
   * missing one. Sell three units against one on record and the raw amount is
   * what all three fetched, while `cost` covers only the one matched — so a
   * consumer subtracting the two reports the profit of three sales against the
   * cost of one, on a row that looks entirely self-consistent. The refusal is
   * reported beside it, and a number that is wrong on its own is not rescued by
   * a warning somewhere else.
   */
  proceeds: number;
  consumed: Array<{ date: string; quantity: number; unitCost: number }>;
};

/**
 * A trade the ledger would not take, and how much of it.
 *
 * IT SAID "A DISPOSAL THAT COULD NOT BE MATCHED" AND COVERED FOUR THINGS. Three
 * come from `buildLots` — a sale larger than the lots on record, an acquisition
 * with no cost to spread over it, and a unit cost that is not a number — and
 * `lotsFor` adds a fourth, a trade in a currency with no rate. Only the first is
 * "unmatched", and `quantity` means something different in each: units the lots
 * could not account for, or units that arrived with no usable cost.
 *
 * A screen that reads them as one thing says false things about three of them,
 * which is what happened: every refusal rendered as "N unmatched", so an
 * acquisition nothing was matching read as a failed match. So the KIND travels
 * with the refusal rather than being parsed back out of the reason — a screen
 * inferring meaning from prose is a screen that breaks when the prose improves.
 */
export type LotRefusal = {
  date: string;
  /** Always positive. What it is a quantity OF depends on `kind`. */
  quantity: number;
  reason: string;
  kind: RefusalKind;
};

/**
 * Why the ledger would not take a trade.
 *
 * `unmatched` — a sale of more than the lots on record account for. The part that
 *   could not be matched, and the only kind the word "unmatched" fits.
 * `uncosted` — units that arrived with no cost to spread over them, or a cost
 *   that is not a number. A spin-off, a transfer in, or a reward with no basis.
 * `unpriced` — a trade in a currency with no published rate on its date, kept out
 *   of the ledger rather than mixed into a total in another currency.
 * `transferred` — units that LEFT with no consideration. A securities transfer
 *   to another broker, or the out-leg of a share-class migration. The lots go
 *   with them, because the shares really are gone from this account; what is
 *   refused is calling it a sale.
 */
export type RefusalKind = "unmatched" | "uncosted" | "unpriced" | "transferred";

export type LotLedger = {
  lots: Lot[]; disposals: Disposal[]; refusals: LotRefusal[];
  /**
   * What each `continues` trade consumed, for the instrument that took over. Not a
   * disposal and not a refusal: nothing was sold and nothing is unexplained.
   */
  continued?: Array<{ date: string; consumed: Disposal["consumed"]; change?: string }>;
};

/**
 * Quantities below this are treated as nothing left.
 *
 * Repeated subtraction of floats leaves a remainder that is not zero — 1e-17 of
 * a share — and without a floor every fully-consumed lot survives as a residue
 * the screen would render as a position still held. Well under the smallest
 * quantity any feed here reports, which is eight decimals of a coin.
 */
const EMPTY = 1e-12;

/**
 * Lots and disposals for ONE instrument's trades.
 *
 * Sorted by date, ties broken by the order given — `Array.prototype.sort` has
 * been specified as stable since ES2019, so that is a rule rather than a hope.
 *
 * WHICH MAKES THE CALLER'S ORDER LOAD-BEARING, and this function cannot enforce
 * it. A date is not a total order and this database holds 265 instrument-days
 * with more than one fill on them, so "the order given" is only meaningful if
 * the caller gives a defined one. `lotsFor` orders by date and then by row id
 * for exactly this reason.
 */
export function buildLots(trades: LotTrade[]): LotLedger {
  const ordered = [...trades].sort((a, b) => a.date.localeCompare(b.date));

  const lots: Lot[] = [];
  const disposals: Disposal[] = [];
  const refusals: LotRefusal[] = [];
  const continued: NonNullable<LotLedger["continued"]> = [];

  for (const original of ordered) {
    let t = original;
    if (t.carry?.length && t.quantity > 0) {
      /* LOTS THAT ARRIVE WITH THEIR COST: as many as the units cover, oldest first.
         The queue is re-sorted by date afterwards, because FIFO takes the front of
         `lots` and a carried lot is older than whatever was bought since. Anything
         the carried lots do not cover has no cost to spread over it, and goes on
         through the ordinary path below as the refusal it always was. */
      let room = t.quantity;
      for (const c of t.carry) {
        const q = Math.min(c.quantity, room);
        if (q > EMPTY) { lots.push({ date: c.date, quantity: q, unitCost: c.unitCost }); room -= q; }
      }
      lots.sort((a, b) => a.date.localeCompare(b.date));
      if (room <= EMPTY) continue;
      t = { ...t, quantity: room };
    }
    if (t.quantity > 0) {
      /* AN ACQUISITION THAT COST NOTHING IS REFUSED RATHER THAN GIVEN A ZERO
         BASIS, which the parent spec names in as many words: a zero basis reads
         as pure gain for ever, and unlike most wrong numbers it never
         self-corrects. Units really do arrive without money — a spin-off, a
         staking reward — and deciding what they cost is a question with two
         defensible answers and different gains for ever. khipu-private#31 settled it for a
         Reward, below; for anything else refusing says so, and a zero says
         something false.

         `amount > 0` is caught by the same branch, and deliberately: money
         arriving alongside units is not a purchase, and `Math.abs` would have
         quietly priced it as one. That is the double-negated-sign trap this
         file's header cites, arriving from the other direction. */
      /* A REWARD IS THE ONE ACQUISITION WITH NO MONEY THAT IS NOT REFUSED,
         because khipu-private#31 settled what it cost: its market value on arrival, which
         the caller hands over as `basis`. The refusal above still stands for
         everything else that arrives free — a spin-off, a transfer in — since
         nothing has said what those cost. */
      const basis = t.amount === 0 ? t.basis : undefined;
      if (basis !== undefined && basis > 0 && Number.isFinite(basis / t.quantity)) {
        lots.push({ date: t.date, quantity: t.quantity, unitCost: basis / t.quantity });
        continue;
      }
      if (!(t.amount < 0)) {
        refusals.push({
          date: t.date, quantity: t.quantity, kind: "uncosted",
          reason: `acquisition of ${coinUnits(t.quantity)} has no cost to spread over it`,
        });
        continue;
      }
      const unitCost = -t.amount / t.quantity;
      // A quantity small enough for the division to overflow would poison every
      // total it reaches; `NaN` and `Infinity` on screen are bugs the suite
      // asserts against globally.
      if (!Number.isFinite(unitCost)) {
        refusals.push({
          date: t.date, quantity: t.quantity, kind: "uncosted",
          reason: "unit cost is not a number",
        });
        continue;
      }
      lots.push({ date: t.date, quantity: t.quantity, unitCost });
      continue;
    }
    /* A DISPOSAL TOO SMALL TO CONSUME ANYTHING IS NOTHING HAPPENING, and it
       needs no guard of its own: below the floor the consume loop takes nothing
       and the refusal test is false, so the trade moves no lot and says
       nothing, which is the right answer. An explicit early `continue` was
       written here first and removed again — it could not be mutation-killed,
       because it changed no behaviour, and a line that cannot fail is a comment
       wearing a guard's clothes. The test below pins the behaviour instead. */

    /* FIFO: the oldest lot goes first. `lots` is already in acquisition order
       because acquisitions are pushed in the order they are walked, so the
       front of the array IS the oldest and no second sort is needed — a second
       sort here would be a second place the order is decided. */
    let left = -t.quantity;
    const consumed: Disposal["consumed"] = [];
    let cost = 0;

    while (left > EMPTY && lots.length > 0) {
      const lot = lots[0]!;
      const take = Math.min(left, lot.quantity);
      consumed.push({ date: lot.date, quantity: take, unitCost: lot.unitCost });
      cost += take * lot.unitCost;
      lot.quantity -= take;
      left -= take;
      // Removed rather than left at zero: a spent lot on screen reads as a
      // position still held.
      if (lot.quantity <= EMPTY) lots.shift();
    }

    if (consumed.length && t.continues) {
      /* A CONTINUATION, NOT A DISPOSAL: the units are still held, under another
         identifier. The lots are consumed here and handed over, whole, to the
         in-leg. A part with no lot on record is the `unmatched` refusal below. */
      continued.push({ date: t.date, consumed, ...(t.change ? { change: t.change } : {}) });
    } else if (consumed.length) {
      const matched = -t.quantity - Math.max(left, 0);

      /* UNITS THAT LEFT FOR NOTHING ARE NOT A SALE, and this is the mirror of
         the uncosted-acquisition rule above rather than a new idea. A
         securities transfer to another broker moves shares and no money, so it
         arrives here with a quantity and an amount of zero — and priced as a
         disposal it books proceeds of nothing against the whole cost of the
         lots it consumes. That is a realised loss of the entire basis, on units
         the owner still holds, and like a zero basis it never self-corrects.

         The lots ARE consumed: the shares have gone from this account and a
         ledger that kept them would disagree with the position it is supposed
         to explain. Only the gain is refused, because there is no gain — not
         because it is unknown.

         Note this cannot be reached before the fix that admitted these rows at
         all: until a share movement with no cash leg was imported, no trade
         with a zero amount existed to reach this branch. */
      /* KEYED ON THE EVENT'S TYPE, NOT ITS AMOUNT. `amount === 0` was a proxy
         for "a transfer" and a wrong one for a genuine sale whose proceeds
         round to nothing, which it mislabelled "transferred out, not sold".
         The price is no better a proxy: the feed fills it on deliveries too,
         and reading it as proceeds would book a sale at market value of
         shares still held elsewhere — a fabricated gain (khipu-private#99). Only the type
         is a fact about the event.

         `trade` is a sale whatever it fetched; `transfer` is refused whatever
         it carries; unknown keeps the old reading, a zero-amount out-leg being
         a transfer, which is the safe direction for every historical row.

         A SALE AT ROUNDED-ZERO IS A DISPOSAL WITH ZERO PROCEEDS, not ignored
         below a floor. It consumed real lots, so the ledger must lose them;
         its gain is the negative of a cost that is itself fractions of a cent,
         and a floor would be a second threshold invented here to hide a figure
         that is true. */
      const leftForNothing = t.movement === "transfer"
        || ((t.movement === undefined || t.movement === null) && t.amount === 0);
      const proceeds = t.amount * (matched / -t.quantity);
      if (leftForNothing) {
        refusals.push({
          date: t.date, quantity: matched, kind: "transferred",
          reason: `${coinUnits(matched)} units left with no consideration, so there is no gain to report`,
        });
      } else if (!Number.isFinite(proceeds)) {
        // As `unitCost` above: a NaN would poison every total it reaches.
        refusals.push({
          date: t.date, quantity: matched, kind: "unpriced",
          reason: "proceeds are not a number",
        });
      } else {
        disposals.push({
          date: t.date, quantity: matched,
          cost,
          // Prorated to what was matched; see the note on the field.
          proceeds,
          consumed,
        });
      }
    }

    /* REFUSED, NOT CARRIED AS A NEGATIVE LOT. The ordinary cause is a partial
       export: sells imported without the buys that preceded them. A negative
       lot would make the position owe units, and every figure derived from it
       inherits that quietly — which is the shape this whole app is written
       against. The matched part still stands; only the excess is refused. */
    if (left > EMPTY) {
      refusals.push({
        date: t.date, quantity: left, kind: "unmatched",
        /* FORMATTED, because `-t.quantity - left` is the remainder of a float
           subtraction and printed as it came out — "0.0003100000000000004" — on a
           screen a reader compares against their own statement. */
        reason: `disposal of ${coinUnits(-t.quantity)} is more than the ${coinUnits(-t.quantity - left)} on record`,
      });
    }
  }

  return { lots, disposals, refusals, ...(continued.length ? { continued } : {}) };
}

/* ---------------------------------------------------------------------------
   WHAT SELLING HAS MADE — the summary the app has never rendered.

   Everything above has computed disposals since per-lot cost basis arrived and
   `.disposals` was read by nothing outside these tests. This is the selector
   that answers the question, and it belongs here because the arithmetic it does
   is the arithmetic of a disposal: proceeds less the cost of the lots it
   consumed, which is `GLOSSARY.md` § Realised gain and nothing more.

   PURE, LIKE EVERYTHING ELSE IN THIS FILE. Ledgers in, rows out. The names come
   in as a map for the same reason `analysePortfolio` takes the account names
   rather than loading them: a database import here would put the whole driver in
   any client bundle that imports a type from this module.

   IT PAGES, AND THE PAGE IS THE POINT. `AGENTS.md` § *A paginated table is
   paginated by the DATABASE* names disposals explicitly: one per sale, one more
   with every sale, so the set grows with the history rather than with anybody's
   effort. Disposals are DERIVED, so there is no table to page and storing them
   would break "aggregates are derived on read, never stored" — the rule that
   exists because a stored rollup can disagree with its own transactions. So the
   DERIVATION is paged instead: the caller derives on the server, this slices
   there, and the client receives one page plus the record's own count. What the
   rule protects is honoured — the client never receives the whole set, and the
   count printed is authoritative rather than `rows.length`.

   WHICH MAKES THE TOTALS' SCOPE THE ONE THING TO GET RIGHT, and there are now
   three scopes rather than two. `rows` is the PAGE. `net`, `cost`, `proceeds`,
   `total`, `from`, `to` and `refused` are the SELECTION — the whole record, or one
   calendar year of it. `years` is always the RECORD, because it is the control
   that picks the year and a control cannot narrow itself out of existence. A
   figure summing the page while looking like a figure about the record is the
   "confidently wrong" shape `ui/data-table` refuses a footer for; a figure
   summing the record while labelled as a year is the same defect wearing the
   other hat.
--------------------------------------------------------------------------- */

/** One sale, what it made, and the lots it took to make it. */
export type RealisedDisposal = Disposal & {
  /** The instrument, as the ledgers are keyed: an ISIN or a synthetic key. */
  securityId: string;
  /** Its name where one is recorded, and the id where none is. Never blank. */
  name: string;
  /** `proceeds − cost`. Negative on a sale at a loss, which is a figure too. */
  gain: number;
};

/**
 * One calendar year of selling, and how it went.
 *
 * A CALENDAR YEAR, AND NOTHING IS COMPUTED FROM IT. Not a tax year, not a
 * position, not a liability — khipu-private#30's discipline for holding periods, one screen
 * later: state the date, compute nothing from it. The jurisdiction packs
 * deliberately compute no charge and this type gives them nothing to work with.
 */
export type RealisedYear = {
  year: number;
  /** How many sales fell in it. */
  sales: number;
  cost: number;
  proceeds: number;
  net: number;
  /**
   * Trades in this year the ledgers could not account for. Zero, not absent.
   *
   * BESIDE THE FIGURE IT AFFECTS, which is the point of carrying it per year
   * rather than only in total: a year that lost money and could not account for
   * two of its sales is a figure resting on a gap, and a reader looking at that
   * row is the one who needs to know.
   */
  refused: number;
};

/** One trade the ledgers could not account for, with what went unaccounted. */
export type RealisedRefusal = {
  securityId: string;
  /** Which of the four refusals this is, so the screen can name it correctly. */
  kind: RefusalKind;
  /** As the rows are named: the instrument's name, or its id when none exists. */
  name: string;
  date: string;
  /** The part that could not be matched, which is what makes it legible. */
  quantity: number;
  /** Exactly as `buildLots` recorded it. Not re-worded on the way to a screen. */
  reason: string;
};

/**
 * How many refusals travel with the summary.
 *
 * A SAMPLE, BECAUSE REFUSALS GROW WITH THE HISTORY TOO — one per sale the lots
 * cannot explain, and a partial broker export produces them in bulk. The COUNT
 * is always complete and the list is capped, so a screen can say "6 of them" and
 * show six, or say "34" and show the newest 25. Twenty-five because that is the
 * smallest page size the app offers, so a reader who wants them all has the same
 * mental model as everywhere else: this is a window, and the count is not.
 */
export const REFUSALS_SHOWN = 25;

export type RealisedSummary = {
  /** The requested page, newest first. NOT the record. */
  rows: RealisedDisposal[];
  /**
   * Every year that has a sale in it, newest first.
   *
   * OVER THE WHOLE RECORD, EVEN UNDER A YEAR FILTER, and it is the one field
   * here that ignores the selection. The breakdown is the control that picks a
   * year as well as the reading of it, so a list that collapsed to the chosen
   * year would be a control that eats itself and leaves no way back. Same
   * argument `queryTransactions` makes for tab counts that ignore the other
   * filters on purpose: a tab is a place to go.
   */
  years: RealisedYear[];
  /** Disposals in the selection. Not `rows.length`, and the screen prints this. */
  total: number;
  /** Zero-based, clamped to a page that exists. */
  page: number;
  pageCount: number;
  /** Echoed back, so the control can show the size actually used. */
  pageSize: number;
  /**
   * The year the figures describe, absent when they describe the record.
   *
   * Echoed for the same reason `pageSize` is: the view states which reading it
   * is showing, and it must state the one that was USED rather than the one the
   * URL asked for — those differ the moment a nonsense `?year=` is refused.
   */
  year?: number;
  /** Over the selection — the record, or one year of it. Never the page. */
  net: number;
  cost: number;
  proceeds: number;
  /**
   * Trades the ledgers could not account for, within the selection.
   *
   * ONE FIELD HOLDING BOTH THE COUNT AND THE SAMPLE, deliberately. A bare array
   * beside a bare number is two things a caller can print without noticing which
   * is which — and printing `shown.length` where `total` belongs is the "all
   * 2000" defect, arriving in a warning instead of a table. Nested, the honest
   * reading is the easy one to write.
   *
   * Scoped by the year filter like every other figure here, because the sentence
   * it drives sits beside them: telling a reader looking at one year about
   * something that happened in another, with nothing saying which, is a true
   * number in a false place.
   *
   * The rows are right on their own, since proceeds are prorated to what was
   * matched, so this is not a caveat about the arithmetic. It is the one thing a
   * reader cannot see from a correct row: that a trade the record cannot explain
   * exists at all, which makes `total` a count of what could be accounted for
   * rather than of every sale in the history.
   */
  refused: {
    /** Every one of them in the selection. */
    total: number;
    /** The newest, up to `REFUSALS_SHOWN`. A window, and `total` says of what. */
    shown: RealisedRefusal[];
  };
  /**
   * The window the record covers.
   *
   * `from`/`to` rather than first/last, which is `RiskComparison`'s vocabulary
   * for the same idea — and unambiguous in a list that is ordered newest first,
   * where "first" is the most recent row and the earliest date.
   */
  from?: string;
  to?: string;
};

/**
 * THE YEAR A DATE FALLS IN, FROM THE DATE'S OWN TEXT.
 *
 * `new Date(iso).getFullYear()` is the version to avoid and the reason is not
 * style: it parses a bare `YYYY-MM-DD` as UTC midnight and then reports the year
 * in the RUNNING MACHINE'S zone, so a sale on 1 January belongs to the previous
 * year for every reader west of UTC. A figure that changes with where the reader
 * is sitting is the shape this whole app is written against, and these strings
 * are already ISO — the first four characters ARE the year.
 */
const yearOf = (iso: string) => Number(iso.slice(0, 4));

export function summariseDisposals(
  ledgers: Iterable<readonly [string, LotLedger]>,
  opts: {
    names?: Map<string, string>;
    /** Calendar year to narrow to. Absent means the whole record. */
    year?: number;
    page?: number;
    pageSize?: number;
  } = {},
): RealisedSummary {
  const pageSize = opts.pageSize ?? DEFAULT_PAGE_SIZE;
  const inYear = (iso: string) => opts.year === undefined || yearOf(iso) === opts.year;

  const every: RealisedDisposal[] = [];
  /* EVERY REFUSAL IS COLLECTED AND THE LIST IS TRIMMED AT THE END, not while
     walking. Trimming here would make the sample depend on the order the ledgers
     arrive in — the insertion order of a SQL walk — so the newest 25 would be
     "the first 25 of whichever securities came back first". */
  const refusedEvery: RealisedRefusal[] = [];
  const refusedByYear = new Map<number, number>();
  for (const [securityId, ledger] of ledgers) {
    for (const f of ledger.refusals) {
      refusedByYear.set(yearOf(f.date), (refusedByYear.get(yearOf(f.date)) ?? 0) + 1);
      if (!inYear(f.date)) continue;
      refusedEvery.push({
        securityId,
        name: opts.names?.get(securityId) ?? securityId,
        date: f.date,
        quantity: f.quantity,
        kind: f.kind,
        // As recorded. A reason re-worded on the way to a screen is a reason that
        // no longer matches the one in the logs.
        reason: f.reason,
      });
    }
    for (const d of ledger.disposals) {
      every.push({
        ...d,
        securityId,
        name: opts.names?.get(securityId) ?? securityId,
        gain: d.proceeds - d.cost,
      });
    }
  }

  /* THE BREAKDOWN IS BUILT BEFORE THE FILTER IS APPLIED, which is the whole
     reason the two are separate variables. Building it from the filtered set
     would leave one year on offer — the one already chosen. */
  /* SEEDED FROM THE REFUSAL YEARS FIRST, so a year whose only activity was a
     trade the ledger would not take still has a row.
     Built from the disposals alone, the breakdown accounted for none of the
     refusals the header counted — and in this database every refusal is a sale of
     something never bought, which produces NO disposal. So the figure said six
     trades were outside it while every year read clean, and the reader had no way
     to find out which year they were in. A row of zeroes carrying one badge is
     the honest answer: nothing was matched here, and something was refused. */
  const byYear = new Map<number, RealisedYear>();
  for (const year of refusedByYear.keys()) {
    byYear.set(year, {
      year, sales: 0, cost: 0, proceeds: 0, net: 0, refused: refusedByYear.get(year) ?? 0,
    });
  }
  for (const d of every) {
    const year = yearOf(d.date);
    const y = byYear.get(year) ?? { year, sales: 0, cost: 0, proceeds: 0, net: 0, refused: 0 };
    byYear.set(year, {
      year,
      sales: y.sales + 1,
      cost: y.cost + d.cost,
      proceeds: y.proceeds + d.proceeds,
      net: y.net + d.gain,
      refused: refusedByYear.get(year) ?? 0,
    });
  }
  const years = [...byYear.values()].sort((a, b) => b.year - a.year);

  /* AND THE FILTER COMES BEFORE THE SLICE, never after. Filtering the page
     instead of paging the filter would show whichever members of page one happen
     to fall in the chosen year — a handful of rows under a count claiming more,
     which is the transactions defect in a smaller costume. */
  const all = opts.year === undefined ? every : every.filter((d) => inYear(d.date));

  /* NEWEST FIRST, AND THE TIE-BREAK IS NOT DECORATION. A date is not a total
     order — this history holds instrument-days with several fills — and the
     ledgers arrive from a Map in the insertion order of a SQL walk, so without
     a second key the page boundaries would move with an unrelated index change
     and a sale could cross between pages. Same argument `loadTrades` makes for
     ordering by row id. */
  all.sort((a, b) =>
    b.date.localeCompare(a.date) || a.securityId.localeCompare(b.securityId));

  const total = all.length;
  /* At least one page, so an empty record is page 1 of 1 rather than of 0 —
     which prints as "1 / 0" on the control and reads as a broken app. */
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(Math.trunc(opts.page ?? 0), 0), pageCount - 1);

  return {
    rows: all.slice(page * pageSize, page * pageSize + pageSize),
    years,
    total, page, pageCount, pageSize,
    ...(opts.year === undefined ? {} : { year: opts.year }),
    net: all.reduce((s, d) => s + d.gain, 0),
    cost: all.reduce((s, d) => s + d.cost, 0),
    proceeds: all.reduce((s, d) => s + d.proceeds, 0),
    refused: {
      total: refusedEvery.length,
      shown: [...refusedEvery]
        .sort((a, b) => b.date.localeCompare(a.date) || a.securityId.localeCompare(b.securityId))
        .slice(0, REFUSALS_SHOWN),
    },
    // `at()` rather than an index: the empty case has to be undefined, not a
    // read past the end that TypeScript would let through as a string.
    from: all.at(-1)?.date,
    to: all.at(0)?.date,
  };
}

/**
 * Which page of the record was asked for, from the query string.
 *
 * VALIDATED, NOT TRUSTED, and it lives beside the derivation for the reason
 * `page-size.ts` exists: a size the picker offers and the derivation refuses is
 * a control that silently does nothing, and a size the URL can invent is a way
 * to ask the browser to render the whole record. Same shape as `parseFilter`
 * next to `queryTransactions`, which is the other paged screen in the app.
 */
export function parseDisposalWindow(
  params: Record<string, string | string[] | undefined>,
): { page: number; pageSize: number; year?: number } {
  // Next hands a repeated parameter through as an array. First one wins, which
  // is what every other parser here does with `?a=1&a=2`.
  const one = (k: string) => {
    const v = params[k];
    return (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
  };
  const page = Number(one("page") ?? 0);
  const size = Number(one("size") ?? DEFAULT_PAGE_SIZE);
  /* FOUR DIGITS OR NOTHING, and absent rather than clamped. There is no nearest
     sensible year to fall back to — the honest answer to `?year=twenty` is the
     whole record, whereas a clamp would silently show one year and label it as
     the reader's own choice. Membership is NOT checked here: a year with no sales
     is a real question with a real answer, and the view says so. */
  const asked = one("year");
  const year = asked && /^\d{4}$/.test(asked) ? Number(asked) : undefined;
  return {
    page: Number.isInteger(page) && page >= 0 ? page : 0,
    pageSize: PAGE_SIZES.includes(size) ? size : DEFAULT_PAGE_SIZE,
    ...(year ? { year } : {}),
  };
}

/**
 * How far the ledger may run over what is held before its lots are not shown.
 *
 * The same one per cent `performance.ts` uses for a reconstruction: a fractional
 * unit left by rounding is not a withdrawal the ledger missed.
 */
const LEDGER_TOLERANCE = 0.01;

/**
 * The quantity the open lots add up to, when it is MORE than is held — else nothing.
 *
 * THE LEDGER IS TRADES ONLY. A coin that left by withdrawal or transfer is not a
 * trade, so FIFO over trades keeps its lots open for ever and calls them "still
 * held", each with a holding period running toward a date. Found in testing: a
 * coin whose ledger netted to a large balance while the exchange reported almost
 * none. Which lots were taken out is not recorded, so the lots
 * are not trimmed to fit (that would pick the oldest, a guess about tax-relevant
 * dates); they are refused, and the caller says so.
 *
 * ONLY THE EXCESS, not the shortfall: a holding larger than its lots is units that
 * arrived with no cost (`uncosted`), which `refusals` already carries, and the
 * lots that ARE there are real purchases.
 */
export function ledgerOverHolding(lots: readonly Lot[], held: number): number | undefined {
  const ledger = lots.reduce((n, l) => n + l.quantity, 0);
  return ledger > held * (1 + LEDGER_TOLERANCE) ? ledger : undefined;
}

/* ---------------------------------------------------------------------------
   How long a lot has been held.

   `GLOSSARY.md` already defines a holding period for property: a date after which
   selling is treated differently, counted from a stated event. This is the same
   term applied to a lot of a coin, and the same discipline — A DATE AND AN
   ELAPSED TIME, never a tax position, a recommendation, or a figure net of
   anything. The rule itself lives in the jurisdiction pack, so it arrives with
   its statute attached and a country that has none says nothing.
--------------------------------------------------------------------------- */

/** A lot, with how long it has been held and whether that matters yet. */
export type LotHolding = Lot & {
  /** Days from acquisition to the date asked about. Never negative. */
  heldDays: number;
  /**
   * Whether the holding period has passed.
   *
   * UNDEFINED WHERE NO RULE IS KNOWN, and that is not the same as `false`. A
   * `false` here would read on screen as "this has not passed yet" — a claim
   * about tax treatment for a jurisdiction this app has never researched. The
   * caller must render undefined as silence.
   */
  passed?: boolean;
  /** The date it passes, when it has not yet. Absent once it has. */
  passesOn?: string;
};

const DAY = 86_400_000;

/**
 * One lot's holding status as at `asOf`.
 *
 * `rule` comes from the jurisdiction pack and is optional because most packs
 * carry none. Passing nothing is the ordinary case, not an error.
 */
export function lotHoldingStatus(
  lot: Lot, asOf: string, rule?: { years: number },
): LotHolding {
  const from = Date.parse(`${lot.date}T00:00:00Z`);
  const at = Date.parse(`${asOf}T00:00:00Z`);
  /* CLAMPED AT ZERO. A feed with a date in the future would otherwise report a
     negative age, and — worse — an anniversary already behind us, so a lot
     acquired tomorrow would read as one whose period has passed. */
  const heldDays = Number.isFinite(from) && Number.isFinite(at)
    ? Math.max(0, Math.round((at - from) / DAY))
    : 0;

  if (!rule) return { ...lot, heldDays };

  /* THE COUNTING RULE IS `lib/holding-period`, NOT INLINE HERE, and it was
     inline here first. §187(1)/§188 BGB is a legal rule about dates rather than
     anything to do with lots, and property computes the same one from the same
     statute — two implementations, which had already produced two different
     dates for one reader before they were merged. */
  const passesOn = periodPassesOn(lot.date, rule.years);
  if (!passesOn) return { ...lot, heldDays };
  const passed = at >= Date.parse(`${passesOn}T00:00:00Z`) && heldDays > 0;

  return passed ? { ...lot, heldDays, passed } : { ...lot, heldDays, passed, passesOn };
}
