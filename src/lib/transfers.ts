import { applyRules, readRuleGuard, takesRuleFlag } from "@/lib/rules";
import { isBrokerEvent, norm } from "@/lib/text-match";
import { ADAPTERS } from "@/lib/sources/registry";
import {
  convert, loadFxRates, normaliseCurrency, PIVOT, rateDateOn, type FxRates,
} from "@/lib/money/currency";
import { transact, type Scope } from "@/lib/scope";
import type { InternalReason } from "@/domain/transactions";

/* ---------------------------------------------------------------------------
   Money moving between accounts the same person owns.

   khipu-private#146 MOVED THIS MODULE ONTO THE PORT, AND IT CAME OUT OF khipu-private#147'S SCOPE TO DO
   IT. `ingest` ends by calling `netTransfers`, so while this file reached
   `scope.db` the whole importer threw under `DATABASE_ADAPTER=postgres` — which
   took khipu-private#146's headline criterion with it: "re-importing the same statement
   twice produces no new rows, PROVEN ON BOTH ADAPTERS". Proving the upsert at
   the port while the entry point could not run there is the kind of green that
   reads as coverage and is not. Four `scope.db` sites, carved out of the batch
   that owns the rest of khipu-private#147; `src/lib/__tests__/transfers.test.ts` is
   deliberately NOT migrated with it, because its fixtures drive `scope.db` and
   it belongs to that batch.

   THE PROBLEM THIS SOLVES IS DOUBLE COUNTING, AND IT ONLY APPEARS ONCE MORE
   THAN ONE SOURCE IS IMPORTED.

   Pay an Amex bill from ING and the money appears twice: once as a single
   direct debit leaving the current account, and again as sixty individual
   charges on the card. Top up a broker and the transfer reads as INCOME on the
   broker side. Both figures are individually correct and jointly nonsense —
   the dashboard said "internal transfers netted out" while counting tens of
   thousands of euros of them, because that claim was written when the data came from one hand-built
   file.

   Within one bank this was already handled: the adapter knows the user's own
   IBANs and flags a transfer structurally. Across institutions there is no
   shared identifier at all — ING calls it "AMERICAN EXPRESS EUROPE S.A." and
   Amex calls it "ZAHLUNG/ÜBERWEISUNG ERHALTEN" — so the two halves have to be
   recognised by their shape.

   AMOUNT AND DATE ARE NOT ENOUGH, and this is the important part. Matching on
   an equal, opposite amount within a few days finds every real transfer and
   also finds coincidences: in testing a €9.50 café tip lined up
   with a €9.50 broker credit, and a €120.00 insurance premium lined up with a
   €120.00 refund from the same insurer. Netting those out would delete real
   spending — and deleting spending is the failure that flatters the numbers,
   so it is the one nobody questions.

   A pair is therefore only netted when something CORROBORATES it:

     · one side is already flagged internal by its own adapter, which knows
       structurally what it is looking at — an Amex settlement, or a round-up
       between two accounts at the same bank where only one leg carried a
       recognisable IBAN
     · one side names the other's institution — "Trade Republic", "AMERICAN
       EXPRESS" — as a whole word
     · both sides name the account holder, which is what a transfer between
       your own banks looks like

   Everything else is reported and left alone. A suggestion the user can act on
   beats a silent guess about their money.

   THREE THINGS A PAIR MUST ALSO BE, each one a misfire found in a real
   portfolio where amount, date and "the other side is already internal" all
   held and the pair was still not a transfer:

     · EQUAL MONEY, NOT EQUAL DIGITS, ON EVERY PATH. A EUR fee and a USD interest
       credit of the same number are two unrelated events. Across currencies the
       amounts are compared at the ECB rate (`FX_TOLERANCE`) and a name is
       what makes a leg a candidate at all: requiring one currency left every
       converting transfer counted as spending here and income there.
     · A LEG THAT IS ONE OF THE BROKER'S OWN EVENTS IS NEVER A CANDIDATE. A row
       with a security or a share movement is a trade, and a Dividend, Interest,
       fee, Cash sweep or Currency conversion line is the broker booking
       something on its own account. A dividend equal to a sweep, or a sweep
       equal to a depot sale, matched on amount and date and then borrowed
       corroboration from the sweep's own internal flag — which erased a real
       dividend from income.
     · INSIDE ONE BROKER, BOTH LEGS MUST NAME THE OWNER. Two accounts at the
       same broker are a cash account and a depot; moving money between them
       says nothing about where it came from, and every internal flag on that
       broker is the broker's bookkeeping. Only the owner's name on both sides
       says it was the owner. Round-ups between two accounts at a bank are
       unchanged: that is what the "already internal" corroboration is for.

   AND A LEG THAT NAMES THE OWNER BUT HAS NO PARTNER IS A DECLARED GAP, NOT
   SPENDING AND NOT INCOME (`flagOwnNameLegs`, below). A payment whose
   counterparty IS the owner's own name went to or came from an account Khipu
   does not hold; counting it either way invents earnings or spending, and
   pairing it is impossible because the other half was never imported. It is
   flagged internal with `internal_reason = 'own_name'` and no peer, and the
   screens that print a savings rate name the amounts ("Moved to or from
   accounts Khipu does not hold") instead of hiding them.

   NETTING IS A PROJECTION REBUILT IN FULL ON EVERY RUN (ADR-0029). It used to add
   flags and never remove one, so a flag outlived its reason: a name corrected from
   "Ana Costa Lima" to "Ana Lima" left a "Costa Lima" payment out of every figure for
   good, and a pair the guards above now refuse stayed netted until its account was
   re-imported. Now every `netting` and `own_name` flag, and every peer, is thrown
   away and derived again from the current rows, rules and owner's name. What the
   rebuild must NOT throw away is anything it did not write: `manual`, `adapter` and
   `rule` flags have an author, and `authoredFlags` below is the one place that
   says what a row stands for once the flags the rebuild owns are set aside.

   "Thrown away" is done in memory and only the DIFFERENCE is written. The result is
   the same as clearing the rows and flagging them again — the same inputs give the
   same flags, so nothing flaps — without rewriting every pair on every import, and
   it keeps `changed` honest: what the run moved, not what it re-did.
--------------------------------------------------------------------------- */

/** Days either side. A SEPA transfer between banks lands in one to three. */
const WINDOW_DAYS = 5;

/* How far a converted receipt may be from the amount sent, at the ECB rate on the
   day it was sent. The ECB publishes one mid-market fixing a day; a transfer
   arrives less the provider's spread and fee (a transfer service takes under 1%, a
   bank often 2%), at a rate struck hours either side of it. 3% covers both. A
   judgement, not a measurement. */
const FX_TOLERANCE = 0.03;

/* The ECB publishes on business days only, so a weekend or Easter leaves up to four
   without a rate. Older than a week and the stored series has stopped, and `rateOn`
   would still answer with its last figure, years later. */
const FX_MAX_AGE_DAYS = 7;

/* Destinations where the OUTFLOW is saving, not merely movement. */
const INVESTMENT_KINDS = new Set(["brokerage", "pension"]);

/* ---------------------------------------------------------------------------
   A BROKER'S CASH ACCOUNT IS STILL THE BROKER.

   Kind alone got this wrong, and expensively. Trade Republic gives you a cash
   account to fund the depot from, and it is imported with `kind: "checking"`
   because that is honestly what it is — money sitting as cash, not yet a
   position. So a standing €1,000 a month from a bank into Trade Republic
   matched as a transfer, found a non-investment destination, and was netted
   away as mere movement. €6,000 of deliberate saving vanished from cashflow,
   and the investment bucket read half of what it should. The screen was not wrong about the arithmetic; it was wrong about
   what kind of place the money had gone to.

   Institution decides it, because that is the fact that does not depend on how
   a particular adapter chose to label a sub-account: money that reaches a
   broker or a pension provider has left the spending world, whether or not it
   has bought anything yet. Whether it is then held as cash or as an ETF is a
   question for the portfolio, not for cashflow.

   Derived from the adapter registry rather than listed here, so adding a
   broker adapter cannot silently reintroduce the bug.
--------------------------------------------------------------------------- */
export const INVESTMENT_INSTITUTIONS = new Set(
  ADAPTERS.filter((a) => a.category === "broker" || a.category === "pension").map((a) => a.id),
);

/**
 * The same set as an array, for binding as a query parameter. Sorted so two calls
 * bind the same text. The income and spend reads use it to leave a broker's own
 * Deposit and Withdrawal lines out of both (`Reporting.monthlyIncome`).
 */
export const INVESTMENT_INSTITUTION_LIST: readonly string[] = [...INVESTMENT_INSTITUTIONS].sort();

/** Has the money left the spending world, whatever it is parked as? */
function isInvestmentDestination(kind: string, institution: string): boolean {
  return INVESTMENT_KINDS.has(kind) || INVESTMENT_INSTITUTIONS.has(institution);
}

export type TransferPair = {
  outId: number; inId: number;
  outAccountId: string; inAccountId: string;
  /** The outflow's, which is what `amount` is in. */
  currency: string;
  /** True when the money landed somewhere that makes the outflow an investment. */
  toInvestment: boolean;
  date: string; amount: number;
  from: string; to: string;
  /** Why this is believed to be a transfer. Shown to the user. */
  reason: string;
  /** Both halves were already internal — reported, but nothing changes. */
  alreadyNetted: boolean;
};

export type TransferReport = {
  /** Corroborated, and applied. */
  netted: TransferPair[];
  /** Amount and date line up, but the evidence or the rate does not. Left alone. */
  unconfirmed: TransferPair[];
};

const cents = (n: number) => Math.round(n * 100);

/** Whole-word containment. "ing" must not match "Parking" or "Building". */
function mentions(haystack: string, needle: string): boolean {
  if (needle.length < 3) return false;
  return new RegExp(`(^| )${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( |$)`).test(haystack);
}

/** Is there a rate recent enough for `convert` to use on this date? */
function hasRecentRate(fx: FxRates, currency: string, date: string): boolean {
  const quote = normaliseCurrency(currency);
  if (quote === PIVOT) return true;
  const from = new Date(Date.parse(date) - FX_MAX_AGE_DAYS * 86_400_000).toISOString().slice(0, 10);
  return (rateDateOn(fx, quote, date) ?? "") >= from;
}

/** What an institution might be called in someone else's statement. */
function institutionAliases(): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const a of ADAPTERS) {
    const names = new Set([norm(a.id), norm(a.name.replace(/\(.*?\)/g, ""))]);
    if (a.id === "amex") names.add("american express");
    if (a.id === "traderepublic") names.add("trade republic");
    if (a.id === "trading212") names.add("trading 212");
    // The legal entity, which is what appears on the OTHER bank's statement:
    // ING books the outgoing leg as "TRANSFERWISE EUROPE SA". `mentions` is
    // whole-word, so "wise" does not match inside "transferwise" — without this
    // the ING↔Wise pair has amount and date and nothing to confirm it with.
    if (a.id === "wise") names.add("transferwise");
    m.set(a.id, [...names].filter(Boolean));
  }
  return m;
}

/** What a row says about being internal: the three columns the rebuild writes. */
type Flags = { internal: boolean; reason: InternalReason | null; peer: string | null };

/** The authors the rebuild is not, and may therefore never clear. */
const AUTHORED_REASONS: ReadonlySet<InternalReason> = new Set(["adapter", "rule", "manual"]);

/**
 * WHAT A ROW STANDS FOR ONCE THE FLAGS THE REBUILD OWNS ARE SET ASIDE.
 *
 * `netting` and `own_name` are the rebuild's own, so a row carrying one is treated as
 * not internal: it must earn the flag again from the current rows, and it must not
 * corroborate its partner on the strength of a flag that is itself the thing under
 * review (a stored pair vouching for itself kept every wrong pair alive).
 *
 * AN AUTHOR'S FLAG COMES BACK EVEN WHERE NETTING HAS MADE THE ROW COUNTABLE. A bank
 * outflow into a broker is saving, so a pair makes it countable (`pairTargets`) — but
 * it keeps the `adapter`/`rule` reason it was flagged under. That reason is the only
 * evidence the pair may be standing on (an adapter's own-IBAN flag corroborates a
 * receipt that names nobody); erase it and the next run finds an uncorroborated pair
 * and turns the broker's receipt into income. A legacy row (internal, no reason yet)
 * is an unknown author and is left as it is: ADR-0026's upgrade rebuild settles it.
 */
function authoredFlags(isInternal: boolean, reason: InternalReason | null): Omit<Flags, "peer"> {
  const authored = reason !== null && AUTHORED_REASONS.has(reason);
  const internal = isInternal ? reason !== "netting" && reason !== "own_name" : authored;
  return { internal, reason: internal ? reason : null };
}

/** Everything one rebuild reads, read once: `netTransfers` hands it to both passes. */
type Inputs = {
  accounts: Map<string, Awaited<ReturnType<Scope["store"]["accounts"]["list"]>>[number]>;
  stored: Awaited<ReturnType<Scope["store"]["transactions"]["list"]>>;
  rules: Awaited<ReturnType<Scope["store"]["rules"]["list"]>>;
  guard: Awaited<ReturnType<typeof readRuleGuard>>;
  owner: string;
  fx: FxRates;
};

/* ONE AT A TIME: `netTransfers` runs inside the caller's unit of work, which on
   Postgres is one client (see `reapplyRules`). And read once. Each pass used to
   read the whole history for itself, three times per rebuild, on every rule save. */
async function readInputs(scope: Scope): Promise<Inputs> {
  const accounts = new Map((await scope.store.accounts.list()).map((a) => [a.id, a]));
  const stored = await scope.store.transactions.list();
  const rules = await scope.store.rules.list();
  const guard = await readRuleGuard(scope);
  const user = await scope.store.users.current();
  const fx = await loadFxRates(scope);
  return { accounts, stored, rules, guard, owner: user?.name ?? "", fx };
}

/**
 * `authoredFlags`, with the `rule` flag decided by the Rules as they are NOW.
 *
 * A Rule's flag is authored, so the rebuild never clears it, but the author can be
 * deleted or edited. Nothing else revisits `is_internal` when that happens, so a
 * deleted Rule's flags stayed for ever: rows kept out of income and spending, and
 * still corroborating pairs as "already flagged internal by its own source". A
 * `rule` row the current Rules no longer mark internal is therefore read as
 * unflagged with no author, and the rebuild writes it so.
 *
 * AND THE OTHER WAY: a row nobody else has flagged, which a Rule now marks, is
 * read as flagged by it. Only the importer used to set that flag, so a new
 * marking Rule left history counting as income until a re-import.
 */
function currentFlags(
  t: Inputs["stored"][number], inputs: Pick<Inputs, "rules" | "guard">,
): Omit<Flags, "peer"> {
  const hit = applyRules(inputs.rules, {
    description: t.description, counterparty: t.counterparty, accountId: t.accountId,
    securityId: t.securityId, movement: t.movement,
  }, inputs.guard);
  if (t.internalReason === "rule" && !hit?.marksInternal) {
    return { internal: false, reason: null };
  }
  const view = authoredFlags(t.isInternal, t.internalReason);
  return takesRuleFlag(hit, { isInternal: view.internal, internalReason: view.reason, manualCategory: t.manualCategory })
    ? { internal: true, reason: "rule" }
    : view;
}

/**
 * The flags both halves of a corroborated pair end up with, from their authored view.
 *
 *   · A `manual` leg is untouched, flag and peer: a person decided. So is a leg a
 *     person CATEGORISED by hand (`hand`): it still pairs, so its partner is netted,
 *     but nothing about the row itself is rewritten.
 *   · Any other leg an author already flagged keeps that author. A pair over
 *     adapter-flagged legs stays `adapter`; the old code overwrote it with `netting`,
 *     which the next rebuild would have cleared along with the flag.
 *   · An unflagged leg is flagged `netting`.
 *   · INTO A BROKER THE OUTFLOW IS COUNTABLE — that is the saving, and marking it
 *     internal collapsed the savings rate. It keeps no flag of its own making, and an
 *     author's reason is kept without the flag (see `authoredFlags`).
 */
function pairTargets(
  out: { view: Omit<Flags, "peer">; stored: Flags; accountId: string; hand: boolean },
  inn: { view: Omit<Flags, "peer">; stored: Flags; accountId: string; hand: boolean },
  toInvestment: boolean,
): { out: Flags; inn: Flags } {
  const leg = (
    r: typeof out, peer: string, countable: boolean,
  ): Flags => {
    if (r.view.reason === "manual" || r.hand) return r.stored;
    if (countable) {
      const author = r.view.reason === "adapter" || r.view.reason === "rule" ? r.view.reason : null;
      return { internal: false, reason: author, peer };
    }
    return { internal: true, reason: r.view.internal ? r.view.reason : "netting", peer };
  };
  return {
    inn: leg(inn, out.accountId, false),
    out: leg(out, inn.accountId, toInvestment),
  };
}

const sameFlags = (a: Flags, b: Flags) =>
  a.internal === b.internal && a.reason === b.reason && a.peer === b.peer;

/**
 * Find both halves of every cross-account transfer.
 *
 * Read-only. `netTransfers` is what writes.
 */
export async function findTransfers(scope: Scope): Promise<TransferReport> {
  return findPairs(await readInputs(scope)).report;
}

/** The pairs, and what each leg of an applied pair must end up as. */
function findPairs(
  inputs: Inputs,
): { report: TransferReport; targets: Map<number, Flags> } {
  /* TWO REPOSITORY READS AND THE JOIN IN TYPESCRIPT, WHICH IS NOT THE OBVIOUS
     SHAPE AND IS THE RIGHT ONE HERE. This was one raw statement joining
     `transactions` to `accounts`, and a `.sql` pair would have been the natural
     port of it — except for two columns. `is_internal` and `manual_category`
     are `integer` on SQLite and a real `boolean` on Postgres, and raw SQL
     bypasses the one thing that hides that: Drizzle's
     `integer(…, { mode: "boolean" })` converts them in the builder. A raw read
     would therefore hand this function `0`/`1` from one adapter and
     `false`/`true` from the other — and every test of it below is a truthiness
     check, so both would pass while `Boolean(inn.is_internal && !out.is_internal)`
     quietly meant something different per database. Casting Postgres DOWN to an
     integer was the alternative and it makes the port promise a number where
     the rest of it promises a boolean.

     So the rows come through `transactions.list()`, where the builder does the
     conversion on both sides, and the account's institution, name and kind come
     through `accounts.list()`. This reads every transaction the scope owns
     either way — the statement it replaced had no predicate but `user_id` — so
     the cost is one extra read of a small table and the join itself, over rows
     that are already in memory. `src/domain/reporting.ts` § khipu-private#146 records the
     dividing line this sits on the other side of.

     AN ACCOUNT THAT DOES NOT EXIST DROPS THE ROW, exactly as the INNER JOIN
     did. It cannot happen — `transactions.account_id` is a foreign key — and it
     is written as a skip rather than an assertion because the previous shape
     silently did the same thing and nothing downstream is prepared for a row
     with no institution. */
  const { accounts } = inputs;
  const all = inputs.stored
    .flatMap((t) => {
      const account = accounts.get(t.accountId);
      if (!account) return [];
      return [{
        id: t.id, account_id: t.accountId, date: t.date, amount: t.amount,
        currency: t.currency, description: t.description,
        security_id: t.securityId, movement: t.movement,
        manual_category: t.manualCategory,
        // The authored view: the rebuild's own flags are set aside (`authoredFlags`).
        ...(() => {
          const v = currentFlags(t, inputs);
          return { is_internal: v.internal, internal_reason: v.reason };
        })(),
        stored: {
          internal: t.isInternal, reason: t.internalReason, peer: t.transferPeerAccountId,
        } satisfies Flags,
        // `COALESCE(counterparty,'') || ' ' || description`, in TypeScript. One
        // string, because `mentions` is whole-word and both fields can carry
        // the name that corroborates a pair.
        text: `${t.counterparty ?? ""} ${t.description}`,
        institution: account.institution ?? "",
        account: account.name,
        kind: account.kind,
      }];
    });

  /* NEVER A CANDIDATE: the broker's own events (see the header). Filtered ONCE,
     before the index and before the reverse check, so no path can reach a leg
     this removed — `back` below reads `rows`, and a sweep that is a candidate
     there would make a real pair look ambiguous. */
  const rows = all.filter(
    (r) => !r.security_id && !r.movement && !isBrokerEvent(r.description),
  );

  const { owner } = inputs;
  // Surname is the discriminating part: banks abbreviate a name differently
  // between statements — "Ada Lovelace" in one place, "Ada B. Lovelace" in
  // another — so the long tokens are what can be matched on.
  const ownerTokens = norm(owner).split(" ").filter((t) => t.length > 3);

  const aliases = institutionAliases();

  type Row = (typeof rows)[number];

  /* Index by day so this stays linear-ish rather than a self-join over every pair
     — at a few thousand rows the naive version is already noticeable, and this
     grows with every import. By day and not by amount, because a converted
     receipt shares no amount with what was sent. */
  const dayOf = (date: string) => Math.floor(Date.parse(date) / 86_400_000);
  const byDay = new Map<number, Row[]>();
  for (const r of rows) {
    const k = dayOf(r.date);
    (byDay.get(k) ?? byDay.set(k, []).get(k)!).push(r);
  }
  const inWindow = (date: string) => Array.from(
    { length: 2 * WINDOW_DAYS + 1 }, (_, i) => byDay.get(dayOf(date) - WINDOW_DAYS + i) ?? [],
  ).flat();

  const netted: TransferPair[] = [];
  const unconfirmed: TransferPair[] = [];
  const targets = new Map<number, Flags>();

  const namesOwner = (text: string) => ownerTokens.some((t) => mentions(text, t));

  /** Why these two are believed to be a transfer; "" for nothing, null for never. */
  const corroboration = (out: Row, inn: Row) => {
    const outText = norm(out.text), inText = norm(inn.text);

    /* TWO ACCOUNTS AT ONE BROKER: only the owner's name on BOTH legs makes it a
       transfer. Not reported as unconfirmed either — a broker's cash account and
       depot trade money back and forth daily, and listing each equal pair would
       bury the ones a person should look at. With no owner name on file nothing
       here can hold, which is why `changeName` re-runs the pass. */
    if (
      out.institution === inn.institution && INVESTMENT_INSTITUTIONS.has(out.institution)
      && !(namesOwner(outText) && namesOwner(inText))
    ) return null;

    /* ONLY AN AUTHOR'S FLAG IS "ALREADY FLAGGED INTERNAL BY ITS OWN SOURCE". The
       rows carry their authored view (`authoredFlags`), so a `netting` or `own_name`
       flag — the rebuild's own, and for `own_name` no evidence about this partner at
       all — has already been set aside. Only the owner's name on both legs (below)
       corroborates a pair of own-name legs. */
    /* In one currency only: the flag says a leg moved, not where to, and across
       currencies the amounts only roughly agree. A savings transfer netted a foreign
       salary on those two facts. */
    if (out.currency === inn.currency && (out.is_internal || inn.is_internal)) {
      return "the other side is already flagged internal by its own source";
    }
    /* ACROSS CURRENCIES A NAMED INSTITUTION NEEDS THE OWNER ON THE OTHER LEG. The
       name says the money went through that institution, not that it came from the
       owner's account there: a client paying through Wise names Wise too. In one
       currency the exact cents carried the rest of the proof; across currencies a
       few per cent either way is all the amounts agree on, so a rent payment from
       the owner's Wise account netted a client's invoice paid "via Wise" (review
       of #70, reproduced in transfers-guards.test.ts). */
    const crossed = out.currency !== inn.currency;
    if ((aliases.get(inn.institution) ?? []).some((a) => mentions(outText, a)) && (!crossed || namesOwner(inText))) {
      return `the payment names ${inn.institution}`;
    }
    if ((aliases.get(out.institution) ?? []).some((a) => mentions(inText, a)) && (!crossed || namesOwner(outText))) {
      return `the receipt names ${out.institution}`;
    }
    return namesOwner(outText) && namesOwner(inText) ? "both sides name the account holder" : "";
  };

  /** How far the receipt is from what was sent, as a share; 0 in one currency. */
  const fxGap = (out: Row, inn: Row) => {
    if (out.currency === inn.currency) return 0;
    if (![out, inn].every((r) => hasRecentRate(inputs.fx, r.currency, out.date))) return Infinity;
    const sent = convert(-out.amount, out.currency, inn.currency, out.date, inputs.fx);
    return sent === null ? Infinity : Math.abs(inn.amount / sent - 1);
  };

  /** Could these two be the two ends of one movement? */
  const matches = (out: Row, inn: Row) => out.account_id !== inn.account_id && (
    out.currency === inn.currency
      ? cents(inn.amount) === -cents(out.amount)
      // The same number in two currencies is a coincidence, not a conversion.
      : cents(inn.amount) !== -cents(out.amount)
        && fxGap(out, inn) < Infinity && Boolean(corroboration(out, inn))
  );

  /** What lets a match be netted. */
  const evidence = (out: Row, inn: Row) =>
    fxGap(out, inn) <= FX_TOLERANCE ? corroboration(out, inn) : "";

  /* Ambiguity is not evidence. Several possible partners are narrowed to the
     corroborated ones, because a recurring amount puts two transfers in one
     window and refusing on the count alone netted neither. Still more than one,
     or none, means we do not know. An exact amount in `currency` outranks a
     converted one that merely fits the rate. */
  const only = (partners: Row[], currency: string, proof: (p: Row) => string | null) => {
    const left = partners.length > 1 ? partners.filter((p) => proof(p)) : partners;
    const exact = left.filter((p) => p.currency === currency);
    const best = exact.length ? exact : left;
    return best.length === 1 ? best[0] : undefined;
  };

  for (const out of rows) {
    if (out.amount >= 0) continue;
    /* A LEG CATEGORISED BY HAND STILL PAIRS; IT IS ONLY NEVER WRITTEN (`pairTargets`).
       It used to be skipped outright. That was harmless while netting only added
       flags, and wrong once every run rebuilds them: file the bank outflow into a
       broker under Investments by hand and the next run found no pair, so it cleared
       the broker receipt's `netting` flag and the receipt counted as income — a row
       the person never touched, changed by touching its partner. What the person
       decided is the row's category; whether its partner is a transfer is evidence
       about the partner. */
    const candidates = inWindow(out.date).filter((i) => i.amount > 0 && matches(out, i));
    const inn = only(candidates, out.currency, (i) => evidence(out, i));
    if (!inn) continue;

    // …and the reverse must single out this outflow too, or a single inflow could be
    // claimed by several outflows in turn.
    const back = inWindow(inn.date).filter((o) => o.amount < 0 && matches(o, inn));
    if (only(back, inn.currency, (o) => evidence(o, inn)) !== out) continue;

    const reason = evidence(out, inn);
    if (reason === null) continue;

    const toInvestment = isInvestmentDestination(inn.kind, inn.institution);
    const { out: outTarget, inn: inTarget } = pairTargets(
      { view: { internal: out.is_internal, reason: out.internal_reason }, stored: out.stored, accountId: out.account_id, hand: out.manual_category },
      { view: { internal: inn.is_internal, reason: inn.internal_reason }, stored: inn.stored, accountId: inn.account_id, hand: inn.manual_category },
      toInvestment,
    );
    const pair: TransferPair = {
      outId: out.id, inId: inn.id,
      outAccountId: out.account_id, inAccountId: inn.account_id,
      toInvestment,
      date: out.date, amount: Math.abs(out.amount), currency: out.currency,
      from: out.account, to: inn.account,
      reason: reason || (out.currency === inn.currency
        ? "same amount, days apart — but nothing else corroborates it"
        : `the amounts are more than ${FX_TOLERANCE * 100}% apart at the ECB rate`),
      /* "Already netted" means the legs already hold the flags this run would give
         them, which is not the same as "both internal" now that a broker contribution
         deliberately leaves the outflow countable, and now that a pair over an author's
         flag keeps the author. Getting this wrong does not corrupt anything — it just
         reports the same pairs as newly changed on every run, for ever. An own-name
         leg that has found its partner is NOT in its final state: the pair has to be
         written so the reason becomes `netting` and the peer is set. */
      alreadyNetted: sameFlags(out.stored, outTarget) && sameFlags(inn.stored, inTarget),
    };
    if (reason) { targets.set(out.id, outTarget); targets.set(inn.id, inTarget); }
    (reason ? netted : unconfirmed).push(pair);
  }

  return { report: { netted, unconfirmed }, targets };
}

/* ---------------------------------------------------------------------------
   THE OWN-NAME PASS: money moved to or from an account Khipu does not hold.

   A leg whose COUNTERPARTY is the owner's own name has no partner to pair with
   when the other account was never imported. Left alone it reads as income or
   spending that did not happen, so it is flagged internal and left unpaired,
   and what it adds up to is named wherever a savings rate is shown.

   THE TEST IS STRICT, AND IT IS STRICT ON PURPOSE:

     · The COUNTERPARTY only, never the description. A club fee whose reference
       carries the owner's surname, or an insurance debit whose text names a family
       member, is spending; matching "anywhere in the line" erased both.
     · A NAME-ONLY string: two words or more, EVERY word one of the owner's.
       "Ada Lovelace" counts, and so does "Ada King" for an owner called "Ada King
       Lovelace" (banks drop a middle name); "Ada Lovelace Fitness GmbH" does not,
       and neither does a surname alone.

   REBUILT, LIKE NETTING (ADR-0029): a name change DOES unflag. A leg is flagged only
   while the name on file matches it, and every run decides that afresh, so today's
   figures depend on today's name and on nothing a name used to be. A wrong name is
   corrected by correcting it; a leg that really was a transfer is flagged by hand
   (`manual`), which no run touches.

   A RULE OUTRANKS THE GUESS. A leg a Rule files into a Category is not flagged: a
   sole trader's business account carries the owner's name, and the one thing they can
   do — a Rule scoped to that counterparty with an income Category — must win on every
   later run. The Rule is asked directly (`applyRules`, as the importer does) rather
   than read back off the row, because a row an earlier run flagged has had its
   category blanked and shows no trace of the Rule that would have filed it.

   AFTER THE PAIRING PASS, NOT INSTEAD OF IT. A leg with a partner is a transfer
   and says so (`netting`); only the leftovers are gaps. Rows already internal for an
   author (an adapter's own IBAN list, a rule, a person) are never relabelled, and a
   row a person categorised is never touched. An own-name leg stays a pairing
   candidate: if its partner is imported later, it pairs and becomes `netting`.
--------------------------------------------------------------------------- */

export type OwnNameLeg = {
  id: number; date: string; amount: number; counterparty: string;
  account: string;
  /** Already carries `internal_reason = 'own_name'`. */
  flagged: boolean;
};

/**
 * The legs that name the owner and have no partner: flagged already, or about to be.
 * Read-only. `skip` is the ids a pairing takes. The flags the rebuild owns are set
 * aside (a stored `own_name`/`netting` row is judged afresh, and a stored peer is
 * netting's own and is not read), so this answers "what SHOULD be flagged", whatever
 * the last run did.
 */
export async function findOwnNameLegs(
  scope: Scope, skip: ReadonlySet<number> = new Set(),
): Promise<OwnNameLeg[]> {
  return ownNameLegsOf(await readInputs(scope), skip);
}

function ownNameLegsOf(inputs: Inputs, skip: ReadonlySet<number>): OwnNameLeg[] {
  const owner = new Set(norm(inputs.owner).split(" ").filter(Boolean));
  if (!owner.size) return [];
  const { rules, guard } = inputs;
  const legs: OwnNameLeg[] = [];
  for (const t of inputs.stored) {
    if (!t.counterparty || skip.has(t.id)) continue;
    if (t.manualCategory || t.securityId || t.movement) continue;
    // Internal for an author's reason is somebody else's decision.
    if (currentFlags(t, inputs).internal) continue;
    const words = norm(t.counterparty).split(" ").filter(Boolean);
    if (words.length < 2 || !words.every((w) => owner.has(w))) continue;
    /* A RULE THAT FILES THE LEG INTO A CATEGORY OUTRANKS THE NAME. Asked as the
       importer asks it — every rule, first match wins — so a higher-priority rule
       that marks the row internal ends the search and no Category exists to defend. */
    const hit = applyRules(rules, {
      description: t.description, counterparty: t.counterparty, accountId: t.accountId,
      securityId: t.securityId, movement: t.movement,
    }, guard);
    if (hit?.categoryId) continue;
    legs.push({
      id: t.id, date: t.date, amount: t.amount, counterparty: t.counterparty,
      account: inputs.accounts.get(t.accountId)?.name ?? "?",
      flagged: t.isInternal && t.internalReason === "own_name",
    });
  }
  return legs;
}

/** What `netTransfers` did, in rows. */
export type NettingResult = TransferReport & {
  /** Pairs whose legs were written. */
  changed: number;
  /** Own-name legs newly flagged. */
  ownName: number;
  /** `netting` and `own_name` flags removed because nothing derives them any more. */
  cleared: number;
  /** Every row written. A Rule's flag on an unpaired row is in none of the counts above. */
  written: number;
};

/**
 * Rebuild every transfer flag from the current rows: flag both halves of every
 * corroborated pair, flag the own-name legs no pair took, and remove every
 * `netting` and `own_name` flag (and peer) that nothing derives any more.
 *
 * Deterministic — the same inputs give the same flags — and idempotent: a second run
 * writes nothing. It never touches a row the user has categorised by hand, and it
 * never clears a flag an author wrote (`manual`, `adapter`, or a `rule` the current
 * Rules still make: `currentFlags`).
 */
export async function netTransfers(scope: Scope): Promise<NettingResult> {
  /* Read once, before any write: the guard depends on categories and accounts, and
     nothing here writes either. */
  const inputs = await readInputs(scope);
  const { rules, guard, stored } = inputs;
  const { report, targets } = findPairs(inputs);
  const categorising = rules.filter((r) => r.categoryId);
  const ownNameLegs = ownNameLegsOf(
    inputs, new Set(report.netted.flatMap((p) => [p.outId, p.inId])),
  );

  /* WHAT EVERY ROW SHOULD BE, then only the rows that differ are written.
     Start from each row's authored view with no peer — netting's flags and peers
     thrown away — then lay the pairs and the own-name legs back over it. A `manual`
     row is the exception: it is exactly what it is. */
  const desired = new Map<number, Flags>();
  for (const t of stored) {
    const now: Flags = { internal: t.isInternal, reason: t.internalReason, peer: t.transferPeerAccountId };
    if (t.internalReason === "manual") { desired.set(t.id, now); continue; }
    const v = currentFlags(t, inputs);
    desired.set(t.id, { internal: v.internal, reason: v.reason, peer: null });
  }
  for (const [id, f] of targets) desired.set(id, f);
  for (const leg of ownNameLegs) desired.set(leg.id, { internal: true, reason: "own_name", peer: null });

  const owned = (f: Flags) => f.internal && (f.reason === "netting" || f.reason === "own_name");
  let ownName = 0, cleared = 0;
  const writes: Array<{ id: number; from: Flags; to: Flags }> = [];
  for (const t of stored) {
    const from: Flags = { internal: t.isInternal, reason: t.internalReason, peer: t.transferPeerAccountId };
    const to = desired.get(t.id)!;
    if (sameFlags(from, to)) continue;
    writes.push({ id: t.id, from, to });
    if (to.reason === "own_name" && !(from.internal && from.reason === "own_name")) ownName++;
    if (owned(from) && !(to.internal && (to.reason === "netting" || to.reason === "own_name"))) cleared++;
  }
  // Only the pairs that are not already netted. Reporting "53,000 netted" when
  // 38,000 of it was already internal would overstate what just happened.
  const pending = report.netted.filter((p) => !p.alreadyNetted);

  const byId = new Map(stored.map((t) => [t.id, t]));
  /* ONE UNIT OF WORK OVER THE WHOLE PASS, AND THAT IS STRICTER THAN IT LOOKS.
     Each pair is TWO writes — the inflow marked internal, the outflow restated
     — and they are not symmetrical: into a broker the outflow stays countable
     and lands in the investment bucket while the inflow is excluded. A pass
     that half-applied would leave one side marked and the other not, which is
     either money counted twice or money silently dropped out of a month, with
     nothing on screen saying so. `src/domain/store.ts` § transaction argues the
     shape and names the one hazard, which is on SQLite and which ADR-0004
     bounds by making it the test store. */
  await transact(scope, async (tx) => {
    for (const { id, from, to } of writes) {
      const row = byId.get(id)!;
      /* `reclassify` AND NOT A GENERAL UPDATE, which is the port refusing to
         let this function touch what a statement said. It changes what a row
         COUNTS AS — internal, its category, the account on the other side — and
         never its amount or its date. It also VALIDATES the peer account
         against this scope: `transfer_peer_account_id` is a foreign key and
         therefore says the account exists and nothing about whose it is.
         `src/domain/transactions.ts` § reclassify carries both arguments. */
      const patch: Parameters<typeof tx.store.transactions.reclassify>[1] = {
        isInternal: to.internal, internalReason: to.reason, transferPeerAccountId: to.peer,
      };
      /* THE ASYMMETRY IS THE POINT.
       *
       * Into a broker or a pension, the two halves are not the same event.
       * The outflow left the money you could have spent — that IS the savings
       * rate, and it belongs in the investment bucket. The inflow must still
       * be excluded, or a €1,500 savings-plan contribution reads as €1,500 of
       * income on the broker side.
       *
       * Marking both internal, as this did at first, left every balance
       * correct and quietly collapsed the savings rate to almost nothing —
       * €250 of "investment" in a month with €1,750 going into investments. */
      if (to.internal) {
        // Being internal forces the category to null: there is nothing to
        // categorise about money that only moved.
        patch.categoryId = null;
      } else if (!row.categoryId && !row.manualCategory && (from.internal || to.peer)) {
        /* RECLASSIFYING IS NOT FINISHED UNTIL THE ROW IS CATEGORISED.
         *
         * A row that comes back from internal to countable — an outflow into a
         * broker, or a leg whose flag nothing derives any more — returns with no
         * category and lands in "Uncategorised", which for a €1,500 savings-plan
         * contribution means it shows up as unexplained SPENDING rather than as
         * investment. The rules already know where it belongs — a "Trade Republic"
         * rule was sitting there matching nothing, because the rows it wanted had
         * been blanked. So run them, and only when the row has no category: a
         * category the user chose by hand outranks anything inferred here.
         *
         * A PAIRED ROW IS ASKED ONLY THE RULES THAT ASSIGN A CATEGORY. The
         * highest-priority rule in the live database was
         * `^(buy|kauf|sell|…|trade)\b → mark internal`, which exists to stop
         * broker trades counting as spending. It also matches "Trade Republic
         * a67c…", wins on priority, assigns no category and stops the search — so
         * the €1,500 stayed uncategorised and the rule that wanted it never got a
         * look in. Whether a paired row is internal was ALREADY decided from
         * corroborating evidence on both sides; a rule re-arguing that has nothing
         * to add. (`reapplyRules` draws the same line.) */
        const hit = applyRules(to.peer ? categorising : rules, {
          description: row.description, counterparty: row.counterparty, accountId: row.accountId,
          securityId: row.securityId, movement: row.movement,
        }, guard);
        if (hit && !hit.marksInternal && hit.categoryId) {
          patch.categoryId = hit.categoryId;
          patch.ruleId = hit.ruleId;
        }
      }
      await tx.store.transactions.reclassify(id, patch);
    }
  });

  return { ...report, changed: pending.length, ownName, cleared, written: writes.length };
}
