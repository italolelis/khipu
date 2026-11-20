import { getAdapter, institutionLabel } from "@/lib/sources/registry";
import { LIQUID_KINDS, type AccountKind } from "@/lib/schema";
import type { Scope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   A balance the institution never stated, and when it is honest to state it.

   SOME ACCOUNTS IN A REAL DATABASE HAVE NO BALANCE AT ALL, and one of them
   can hold thousands of euros of cash. That is not a bug — Trade Republic's Transaction
   Export carries no balance column, so the adapter declines to emit one, which
   is the adapter being honest. It costs more than it buys: `db/queries.ts` reads
   a missing snapshot as `balance: 0`, so the account contributes nothing to net
   worth while reading as an account with nothing in it, and the Accounts route
   counts it among those with "no balance to read".

   THE FIGURE IS A SUM OF ROWS KHIPU ALREADY HAS. Over both Trade Republic
   accounts (cash and depot) it comes to the figure issue 114 derives by hand
   from the export. That is a real check rather than a restatement, because the
   two arrive by different routes: the hand version sums the FILE's rows as `Σ(amount) + Σ(fee) + Σ(tax)` across three columns, and
   this sums what the adapter stored, where fee and tax are already folded into
   each row's amount. Agreeing to the cent means the parse did not lose or
   double-count anything on the way in.

   DERIVED FROM THE STORE, NEVER FROM THE FILE, and that is what makes this
   possible rather than blocked. khipu-private#114 reasoned that a derived balance needs a way
   to tell a full export from a partial one, since "a balance derived from a
   partial file is the sum of an arbitrary window and means nothing" — and nobody
   has built one. But khipu-private#83 met that exact problem for POSITIONS and answered it
   differently: rebuild from stored history, which "sees the widest history there
   has ever been", so a short export can only ever add. The same answer works
   here and needs no detector, because the file stops being the set being summed.

   WHAT THAT DOES NOT FIX is a STORE that starts mid-life, and the distinction
   matters because the failure looks identical on screen. Import only 2026 and
   the sum is the movement over 2026, missing whatever was carried into it. khipu-private#114
   is explicit, and right, that replacing a visibly missing figure with a
   confidently wrong one is strictly worse than the dash. So most of this file is
   the refusals, and `reachesTheOpening` is the one that earns them.

   FIVE PRECONDITIONS, AND EACH ONE IS A WAY THE FIGURE COULD LIE:

     1. The adapter says its export is a ledger — `balances: "derives"`.
     2. The source has exactly one cash account, because the sum spans the
        source and has to be attributable to one place.
     3. The account is not a credit card, which is overdrawn by design.
     4. Every row is in one currency, because a sum across two is not a figure.
     5. The running balance never goes below zero — `reachesTheOpening`, the only
        one of the five that is EVIDENCE rather than a category.

   Fail any one and nothing is produced, so a missing figure stays missing.

   THE FOURTH PRECONDITION USED TO BE "the earliest day's movement is money
   arriving", and it was too weak for what this file claimed of it. Any partial
   history whose first day happens to be a net inflow passed — export only 2025
   from Trade Republic, land on a `CUSTOMER_INBOUND`, and net worth quietly gained
   a figure missing everything carried into 2025. That is precisely the failure the
   paragraph above says is refused, so the guard had to become one that could
   actually refuse it. It is recorded rather than quietly replaced because the
   weaker version reads perfectly reasonably, which is how it survived being
   written.

   NOT STORED, AND THAT IS DELIBERATE. Writing a `balances` row would put a
   second source of truth beside rows that already answer the question, and it
   would go stale the moment a transaction is edited by hand. `db/queries.ts`
   already carries the precedent in its own words — loans are "DERIVED, NOT READ",
   because the tables that stored them held each loan's ORIGINAL principal and
   "every repayment ever made was invisible". Same shape, same answer, and it
   also means this needs no migration.
--------------------------------------------------------------------------- */

/* WHICH KINDS HOLD MONEY IS `LIQUID_KINDS` IN `lib/schema.ts`, not a set of this
   file's own — it is the same claim about what a kind means, and `selectors.ts`
   asks it to decide what is summed as liquid. The kinds it leaves out are left out
   for two different reasons, and both matter here:

   A CARD IS OVERDRAWN BY DESIGN — funded by the issuer's credit line rather than
   by a deposit — so precondition 5 would refuse every card for ever and say
   nothing about its history while doing it. Excluding cards here is what keeps
   that refusal honest about its reason. Amex keeps its dash: 394 rows starting at
   a €2.33 purchase, on a card years older than the earliest statement exported.

   AND THE INSTRUMENT-HOLDING KINDS HOLD NO CASH TO SUM. Their worth is their
   positions, which Portfolio reports; a cash figure on one would be a number under
   a heading that means something else.

   Named this way round on purpose: the guard in `account-kinds.test.ts` refuses a
   file that re-declares the vocabulary, and enumerating the exclusions is how this
   file came to name seven of the eight. */

/** A balance Khipu worked out, and everything needed to judge it. */
export type DerivedBalance = {
  accountId: string;
  balance: number;
  /**
   * The date of the newest row summed, which is what the figure is "as of".
   *
   * NOT TODAY. `queries.ts` converts a balance at the rate on its own date, and
   * stamping a 2026-08-03 sum with today's date would value six years of history
   * at a rate nobody asked for — the mistake that comment was written after.
   */
  date: string;
  /** The oldest row summed. Half of what makes the figure checkable. */
  from: string;
  /** How many rows went into it. The other half. */
  rows: number;
  /**
   * The institution those rows span, as a reader would say it.
   *
   * BECAUSE THE COUNT IS NOT THE ACCOUNT'S. The sum spans every account of the
   * source, and it is shown on the one cash row — next to a per-account
   * transaction count. Two counts of the same thing on one line, disagreeing, is
   * the shape of contradiction this app refuses elsewhere; naming what the larger
   * one spans is what makes them two different facts instead.
   */
  across: string;
};

/**
 * Whether these daily nets can be a ledger from an empty account.
 *
 * A CASH ACCOUNT CANNOT BE OVERDRAWN, so a history that reaches the opening has a
 * running balance that never goes below zero. A window that starts mid-life is
 * missing the opening balance, so its running sum is `actual − opening` and dips
 * negative the first time the real balance falls below where it started — which
 * over months of a working account is nearly always.
 *
 * MEASURED, AND IT IS WHY THIS REPLACED THE WEAKER TEST. On a real broker
 * cash history, minimum running balance by day:
 *
 *     full history                        exactly 0.00 (the opening)
 *     the same rows from a later start    negative
 *
 * The full history's minimum is EXACTLY zero, which is the account's opening: it
 * was funded before it was used and never overdrawn. Both windows are refused.
 * The previous test — "the earliest day is a net inflow" — passed all three.
 *
 * WHAT IT PROVES AND WHAT IT DOES NOT, stated plainly because the difference is
 * the whole value of the guard. It proves the stored rows are CONSISTENT with a
 * ledger from an empty account. It does not prove no rows are missing in the
 * middle: a gap that removes an equal inflow and outflow leaves the running
 * balance non-negative and the total unchanged, and a gap that removes both legs
 * of a transfer is invisible to any test of this kind. It is evidence, not proof,
 * and `DerivedBalance` carries the row count and the earliest date so a reader can
 * weigh it — the `ui/stamp.tsx` treatment of provenance.
 *
 * IT ASSUMES AN ACCOUNT THAT CANNOT GO NEGATIVE, which is why `credit` is refused
 * one precondition earlier: a card is overdrawn by design, so this test would
 * refuse every card for ever and say nothing about its history.
 */
function reachesTheOpening(days: Array<{ net: number }>): boolean {
  let running = 0;
  for (const d of days) {
    running += d.net;
    /* A CENT OF TOLERANCE, NOT ZERO. The running sum is hundreds of floating-point
       additions, and a true zero balance arrives as −0.000000001 often enough to
       matter — refusing the figure over a rounding artefact would be the guard
       failing in the one direction nobody would think to look. */
    if (running < -0.01) return false;
  }
  return true;
}

/**
 * Every account whose balance Khipu can honestly work out, keyed by account id.
 *
 * A MAP RATHER THAN A LIST, because both callers are answering "what is the
 * newest balance for THIS account" — `db/queries.ts` builds exactly that map from
 * `reports.latestBalances()`, and `lib/accounts.ts` asks the same question per
 * row. Anything else would make the two merge it differently.
 *
 * EMPTY IS THE COMMON CASE AND IS NOT A GAP. Ten of the fourteen accounts on the
 * a real database are on a source that reports its own balance, and reported
 * always wins — see the note on precondition 1.
 *
 * ASYNC, THOUGH THE ARITHMETIC ITSELF IS NOT. khipu-private#147 moves the three reads this
 * function makes — the account list, the currency check and the daily nets —
 * onto the storage port, and ADR-0004 refuses a half-async layer: every method
 * on it is a promise on both adapters, so a function built from three of them
 * is one too. Both callers already awaited a promise here in spirit —
 * `lib/accounts.ts` was already `async`, and `db/queries.ts` is `buildFinanceData`
 * — so this is a signature change with two call sites, both inside this batch.
 */
export async function derivedBalances(scope: Scope): Promise<Map<string, DerivedBalance>> {
  const out = new Map<string, DerivedBalance>();

  const accounts = await scope.store.accounts.list();

  /* BY INSTITUTION, because the sum spans one. A hand-made account has no
     institution and therefore no adapter to say what its rows mean, so it is not
     grouped at all rather than grouped under `null`. */
  const bySource = new Map<string, typeof accounts>();
  for (const a of accounts) {
    if (!a.institution) continue;
    const list = bySource.get(a.institution) ?? [];
    list.push(a);
    bySource.set(a.institution, list);
  }

  for (const [institution, group] of bySource) {
    // 1. Only where the adapter says its export is a complete ledger.
    if (getAdapter(institution)?.capabilities.balances !== "derives") continue;

    /* 2. Exactly one place to put it. None, and there is nowhere honest; two, and
          either would be given the whole institution's cash. The sum spans the
          source because the cash/depot split is Khipu's — `traderepublic.ts`
          routes `category = TRADING` to the depot, so the cash account alone sums
          to +62,456.55, which is not a balance of anything.

          3. is inside this same filter: `LIQUID_KINDS` does not name `credit`. */
    const cash = group.filter((a) => LIQUID_KINDS.has(a.kind as AccountKind));
    if (cash.length !== 1) continue;
    const target = cash[0]!;

    const ids = group.map((a) => a.id);

    /* 4. ONE CURRENCY. `SUM(amount)` is currency-blind, and both readers stamp the
          result with the TARGET account's currency and convert at that rate — so a
          source settling in two would hand them a mixed-unit total presented as a
          balance. Latent today, because Trade Republic settles in EUR and both its
          accounts are EUR; the schema stores a currency per ROW and the adapter
          reads it from the file, so the day a source mixes them this refuses
          rather than adding dollars to euros as though the rate were one. That is
          the bug `sumInBase` in `selectors.ts` exists to have fixed once, and it
          overstated net worth by about 12% while nothing on screen hinted at it.

          khipu-private#147: `reports.transactionCurrencies` is the port's half of this raw
          `SELECT DISTINCT`; `./sql/transaction-currencies.sql` argues the account
          set being bound as JSON on this adapter and a real array on Postgres.

          AWAITED INSIDE THE LOOP, DELIBERATELY. Each source's five preconditions
          are a refusal chain read top to bottom, and the loop body is short —
          a handful of institutions at most, never one per account. Firing every
          source's queries in parallel would buy nothing a reader could feel and
          would make the two awaits below it a `Promise.all` that has to unpick
          which source produced which currency list. */
    const currencies = await scope.store.reports.transactionCurrencies(ids);
    if (currencies.length !== 1 || currencies[0]! !== target.currency) continue;

    /* BY DAY, IN ONE READ. The day is the grain because a transaction carries a
       date and no time, so rows sharing a date have no order to read — anything
       asking "what happened first" has to ask it of a day, or it is asking which
       row the query happened to return and the answer changes with an index.

       khipu-private#147: `reports.dailyNets` replaces the raw `GROUP BY date` statement;
       `./sql/daily-nets.sql` carries the same account-set binding argument as
       `transactionCurrencies` above. */
    const days = await scope.store.reports.dailyNets(ids);

    /* NO ROWS IS NOT A ZERO. A sum over nothing is 0 in arithmetic and a claim on
       screen — "we looked at your money and it came to nothing" — which is the
       confident zero `views/NoData.tsx` argues against at length. The bunq crypto
       account is this case today: a custody account with no rows. */
    if (!days.length) continue;

    // 5. The one precondition that is evidence rather than a category.
    if (!reachesTheOpening(days)) continue;

    out.set(target.id, {
      accountId: target.id,
      /* ROUNDED TO THE CENT. Years of floating-point addition arrive at
         20000.880000000005, and a figure that prints as €20,000.88 but fails an
         equality check against the same sum computed elsewhere is the kind of
         difference that gets chased for an afternoon. */
      balance: Math.round(days.reduce((n, d) => n + d.net, 0) * 100) / 100,
      date: days.at(-1)!.date,
      from: days[0]!.date,
      rows: days.reduce((n, d) => n + d.n, 0),
      /* WHOSE ROWS THEY ARE, because the count spans the whole institution and it
         renders on ONE row — beside a per-account transaction count. Without this
         the same line would show two counts of the same thing disagreeing, which
         is the contradiction the pagers in this app are careful to avoid. */
      across: institutionLabel(institution),
    });
  }

  return out;
}
