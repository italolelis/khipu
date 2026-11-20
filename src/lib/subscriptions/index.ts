import type { Scope } from "@/lib/scope";
import { transact } from "@/lib/scope";
import type { StoredSubscription } from "@/domain/store";
import { memo } from "@/lib/cache";
import { CYCLES, today, type Cycle } from "./cadence";
import { detectSubscriptions, priceChange, type Candidate, type ChargeRow } from "./detect";
import { committedUntil, forecast, nextDecision, type Decision } from "./deadlines";
import { reviewSubscriptions, type Insight } from "./insights";
import { isPrimaryKind } from "./kinds";

/* ---------------------------------------------------------------------------
   The read and write model for recurring commitments.

   TWO SOURCES OF TRUTH, KEPT APART ON PURPOSE.

     The CHARGES are facts. They came from a bank, they are the grain, and they
     supply the amount, the rhythm, the price history and how much has been paid
     over the life of the thing.

     The TERMS are what the reader knows — notice period, minimum term, trial
     end, the cancellation link. No import can discover any of them.

   So a stored row never caches what the charges can answer. `amount` is stored
   because a subscription added by hand has no charges at all, but where charges
   exist THEY WIN: the bank knows the price better than the reader's memory of
   it, and a stored figure that has quietly diverged from the statements is the
   sort of wrong number nobody notices for months.

   That is the same rule as everywhere else here — transactions are the grain,
   aggregates are derived on read — applied to a table that also holds things no
   aggregate could ever produce.

   khipu-private#147: MOVED ONTO THE PORT. `store.subscriptions` is the table itself — bounded
   by how many recurring things a person has, so a `list()` is a repository
   method rather than a report, exactly as `RuleWrites.list()` is. Everything
   that reads the TRANSACTION HISTORY on this feature's behalf — which charges
   are eligible for detection, which are already attached, which sit unclaimed
   for the manual picker — is unbounded by the growth test `AGENTS.md` states,
   and reads through `store.reports` instead. `src/domain/subscriptions.ts`
   argues the split in full, including why the attach writes live on
   `TransactionWrites` rather than growing a second write path onto the same
   columns from here.
--------------------------------------------------------------------------- */

export type SubscriptionRow = StoredSubscription;

export type Subscription = SubscriptionRow & {
  cycle: Cycle;
  /** Facts from the attached charges. Null where none are attached. */
  observed: {
    charges: number;
    first: string;
    last: string;
    /** Every charge summed. The figure that changes minds. */
    lifetimePaid: number;
    priceRose: { from: number; to: number; pct: number; on: string } | null;
    /** Days past a charge that was expected and did not arrive. */
    overdueDays: number;
  } | null;
  /** The amount actually being charged — observed where known, stored otherwise. */
  effectiveAmount: number | null;
  decision: Decision | null;
  committedUntil: string | null;
  perYear: number;
  perMonth: number;
};

/* ------------------------------- reading -------------------------------- */

/**
 * The charges eligible for detection.
 *
 * The exclusions are argued in `ELIGIBILITY` in ./detect.ts and, in full SQL
 * terms, in `src/storage/sqlite/sql/eligible-subscription-charges.sql`. The
 * short version: the grain is the transaction and the amount is its unclaimed
 * remainder, summed back from the allocations view so a split payment reads as
 * one charge rather than two price plateaus that never existed.
 */
async function eligibleCharges(scope: Scope): Promise<ChargeRow[]> {
  return scope.store.reports.eligibleSubscriptionCharges();
}

/**
 * Observed facts per subscription, from the charges attached to it.
 *
 * ONE READ FOR EVERY SUBSCRIPTION, folded here rather than queried once per
 * row — `Reporting.subscriptionCharges()` says why, and `proposals()` below
 * reuses the same read to build its "already tracked" set.
 */
async function observedBySubscription(scope: Scope) {
  const rows = await scope.store.reports.subscriptionCharges();
  const grouped = new Map<number, Array<ChargeRow & { subscriptionId: number }>>();
  for (const row of rows) {
    grouped.set(row.subscriptionId, [...(grouped.get(row.subscriptionId) ?? []), row]);
  }
  return grouped;
}

/**
 * Memoised per request.
 *
 * `review` and `committedForecast` both need the full list, and the page needs it
 * too, so one render called this three times — and each call re-runs detection
 * over every subscription's charges to derive its price history. That took the
 * dashboard to roughly a second, which is the same mistake `lib/cache.ts` exists
 * to document: the analysis is cheap once and expensive three times.
 *
 * Per REQUEST, not across requests. See the note in lib/cache.ts for why a
 * module-level map keyed on a data fingerprint is correct in principle and a trap
 * in `next dev`.
 *
 * THE PROMISE IS MEMOISED, NOT THE FORECAST — the same shape `expectations` in
 * `src/lib/planning/index.ts` uses, for the reason recorded there: several
 * callers on one page join the first walk instead of each starting their own.
 */
export function listSubscriptions(scope: Scope, asOf = today()): Promise<Subscription[]> {
  return memo(`subscriptions:${scope.userId}:${asOf}`, () => computeSubscriptions(scope, asOf));
}

async function computeSubscriptions(scope: Scope, asOf: string): Promise<Subscription[]> {
  const rows = await scope.store.subscriptions.list();
  const charges = await observedBySubscription(scope);

  return rows.map((row) => {
    const own = charges.get(row.id) ?? [];
    const cycle = (row.cycle as Cycle) in CYCLES ? (row.cycle as Cycle) : "monthly";

    /* Re-run detection over just this subscription's own charges. It is the same
       code that found it, so the price history and the rhythm on the detail
       screen cannot disagree with the proposal the reader accepted — which they
       would if this were a second implementation of "group by price". */
    const redetected = own.length >= 2 ? detectSubscriptions(own, asOf)[0] ?? null : null;

    const observed = own.length
      ? {
        charges: own.length,
        first: own[0]!.date,
        last: own.at(-1)!.date,
        lifetimePaid: own.reduce((n, r) => n + Math.abs(r.amount), 0),
        priceRose: redetected ? priceChange(redetected) : null,
        overdueDays: redetected?.overdueDays ?? 0,
      }
      : null;

    // The charges win where they exist. See the note at the top of this file.
    const effectiveAmount = redetected?.amount ?? row.amount ?? null;
    const anchorOn = observed?.last ?? row.anchorOn;

    const terms = {
      amount: effectiveAmount,
      cycle,
      anchorOn,
      startedOn: row.startedOn ?? observed?.first ?? null,
      noticeDays: row.noticeDays,
      minTermMonths: row.minTermMonths,
      cancelAtTermOnly: row.cancelAtTermOnly,
      rollover: row.rollover,
      trialEndsOn: row.trialEndsOn,
      trialAmount: row.trialAmount,
      status: row.status,
    };

    return {
      ...row,
      cycle,
      observed,
      effectiveAmount,
      decision: nextDecision(terms, asOf),
      committedUntil: committedUntil(terms, asOf),
      perYear: (effectiveAmount ?? 0) * CYCLES[cycle].perYear,
      perMonth: ((effectiveAmount ?? 0) * CYCLES[cycle].perYear) / 12,
    };
  }).sort((a, b) => b.perYear - a.perYear);
}

export type Proposal = Candidate & {
  /** Already stored, so the reader is looking at a duplicate. */
  existing: number | null;
};

/**
 * Recurring charges found in the history that are not yet stored.
 *
 * Rows the reader has dismissed keep their `matchKey` with status `ignored`, so
 * they are filtered here rather than re-proposed on every visit. A proposal that
 * comes back after being rejected is the fastest way to make someone stop
 * reading a list.
 */
export async function proposals(
  scope: Scope, asOf = today(),
): Promise<{ active: Proposal[]; ended: Proposal[] }> {
  const known = new Map(
    (await scope.store.subscriptions.list())
      .filter((r) => r.matchKey)
      .map((r) => [r.matchKey!, r.id]),
  );

  /* CHARGES ALREADY CLAIMED ARE THE RELIABLE TEST, not the key.
   *
   * A key contains the current price, so a price rise mints a new one and the
   * same subscription would be proposed a second time — "add Netflix" for a
   * Netflix already in the list. Renames and backfills break key matching too.
   * Whether the charges are already attached to something does not depend on any
   * of that: if this merchant's history is already spoken for, it is not new.
   *
   * A majority rather than all of them, because the month that crossed the price
   * change may not have been attached yet.
   *
   * READ FROM THE SAME PORT METHOD `observedBySubscription` USES, flattened to
   * an id set — a transaction with a `subscriptionId` here is spoken for,
   * whichever subscription it belongs to, which is what "already tracked" means. */
  const attachedGroups = await observedBySubscription(scope);
  const claimed = new Set<number>();
  for (const group of attachedGroups.values()) for (const row of group) claimed.add(row.id);

  const alreadyTracked = (c: { transactionIds: number[] }) => {
    if (!c.transactionIds.length) return false;
    const hits = c.transactionIds.filter((id) => claimed.has(id)).length;
    return hits / c.transactionIds.length > 0.5;
  };

  const found = detectSubscriptions(await eligibleCharges(scope), asOf)
    .filter((c) => !known.has(c.key) && !alreadyTracked(c))
    .map((c) => ({ ...c, existing: known.get(c.key) ?? null }));

  return {
    active: found.filter((c) => c.status === "active"),
    ended: found.filter((c) => c.status === "ended"),
  };
}

/** The ranked actions. Composed here so the view does no analysis of its own. */
export async function review(scope: Scope, asOf = today()): Promise<Insight[]> {
  return reviewSubscriptions(
    (await listSubscriptions(scope, asOf)).map((sub) => ({
      id: sub.id,
      name: sub.name,
      kind: sub.kind,
      currency: sub.currency,
      categoryId: sub.categoryId,
      cycle: sub.cycle,
      amount: sub.effectiveAmount,
      anchorOn: sub.observed?.last ?? sub.anchorOn,
      startedOn: sub.startedOn,
      noticeDays: sub.noticeDays,
      minTermMonths: sub.minTermMonths,
      cancelAtTermOnly: sub.cancelAtTermOnly,
      rollover: sub.rollover,
      trialEndsOn: sub.trialEndsOn,
      trialAmount: sub.trialAmount,
      annualPrice: sub.annualPrice,
      cancelUrl: sub.cancelUrl,
      status: sub.status,
      priceRose: sub.observed?.priceRose ?? null,
      overdueDays: sub.observed?.overdueDays ?? 0,
    })),
    asOf,
  );
}

/** The forward calendar of committed charges. */
export async function committedForecast(scope: Scope, months = 12, asOf = today()) {
  return forecast(
    /* The same set the page describes. A forecast that includes rent under a
       chart headed by subscriptions is the section-name mismatch again, in
       chart form — and rent would dominate every bar. */
    (await listSubscriptions(scope, asOf)).filter((sub) => isPrimaryKind(sub.kind)).map((sub) => ({
      id: sub.id,
      name: sub.name,
      amount: sub.effectiveAmount,
      cycle: sub.cycle,
      anchorOn: sub.observed?.last ?? sub.anchorOn,
      startedOn: sub.startedOn,
      noticeDays: sub.noticeDays,
      minTermMonths: sub.minTermMonths,
      cancelAtTermOnly: sub.cancelAtTermOnly,
      rollover: sub.rollover,
      trialEndsOn: sub.trialEndsOn,
      trialAmount: sub.trialAmount,
      status: sub.status,
    })),
    months,
    asOf,
  );
}

/* ------------------------------- writing -------------------------------- */

export type SubscriptionInput = {
  name: string;
  kind?: string;
  status?: string;
  categoryId?: string | null;
  accountId?: string | null;
  amount?: number | null;
  currency?: string;
  cycle?: string;
  anchorOn?: string | null;
  startedOn?: string | null;
  endedOn?: string | null;
  noticeDays?: number;
  minTermMonths?: number | null;
  cancelAtTermOnly?: boolean;
  rollover?: string;
  trialEndsOn?: string | null;
  trialAmount?: number | null;
  annualPrice?: number | null;
  cancelUrl?: string | null;
  reference?: string | null;
  providerContact?: string | null;
  domain?: string | null;
  note?: string | null;
  matchKey?: string | null;
  termsSource?: string;
  termsNote?: string | null;
};

export async function createSubscription(scope: Scope, input: SubscriptionInput): Promise<number> {
  const row = await scope.store.subscriptions.create(input);
  return row.id;
}

export async function updateSubscription(
  scope: Scope, id: number, input: Partial<SubscriptionInput>,
): Promise<void> {
  await scope.store.subscriptions.update(id, input);
}

/**
 * Delete the row and release its charges.
 *
 * `subscription_id` is `set null` on delete, so the transactions survive — they
 * are bank facts and deleting a tracker row must never remove them. The lock is
 * cleared explicitly, by `TransactionWrites.releaseSubscription`, because a lock
 * with nothing to point at would keep the matcher off those rows for ever,
 * silently — a cascade clears the id but cannot clear the lock alongside it.
 */
export async function deleteSubscription(scope: Scope, id: number): Promise<void> {
  await transact(scope, async (inner) => {
    await inner.store.transactions.releaseSubscription(id);
    await inner.store.subscriptions.remove(id);
  });
}

/**
 * Accept a proposal: store the terms and claim its charges.
 *
 * Upsert on `matchKey`, because the detector's key is stable and confirming the
 * same merchant twice must update one row rather than grow a second — the reader
 * would then see two identical subscriptions and no way to tell which is live.
 */
export async function acceptProposal(
  scope: Scope, candidate: Candidate, overrides: Partial<SubscriptionInput> = {},
): Promise<number> {
  return transact(scope, async (inner) => {
    const existing = await inner.store.subscriptions.findByMatchKey(candidate.key);

    const values: SubscriptionInput = {
      name: candidate.name,
      matchKey: candidate.key,
      status: candidate.status === "ended" ? "ended" : "active",
      categoryId: candidate.categoryId,
      accountId: candidate.accountId,
      amount: candidate.amount,
      currency: candidate.currency,
      cycle: candidate.rhythm.cycle,
      anchorOn: candidate.last,
      startedOn: candidate.first,
      domain: candidate.domain,
      ...overrides,
    };

    const id = existing
      ? (await updateSubscription(inner, existing.id, values), existing.id)
      : await createSubscription(inner, values);

    await attachCharges(inner, id, candidate.transactionIds);
    return id;
  });
}

/** Record a rejection so the same merchant is never proposed again. */
export async function ignoreProposal(scope: Scope, candidate: Candidate): Promise<number> {
  return acceptProposal(scope, candidate, { status: "ignored" });
}

/**
 * Attach charges, without overruling a human.
 *
 * Rows the reader has locked are skipped: locking records a decision about where
 * a charge belongs — including a decision that it belongs nowhere — and a
 * matcher that quietly reverses it makes corrections feel like they did not save.
 */
export async function attachCharges(scope: Scope, id: number, transactionIds: number[]): Promise<void> {
  await scope.store.transactions.attachToSubscription(id, transactionIds);
}

/** Attach one charge by hand. Locked, so re-running detection cannot undo it. */
export async function attachCharge(
  scope: Scope, id: number | null, transactionId: number,
): Promise<void> {
  await scope.store.transactions.pinToSubscription(transactionId, id);
}

/**
 * Re-attach charges to every stored subscription from the current history.
 *
 * Run after an import, so a new month's charge joins the subscription it belongs
 * to without anybody pressing anything. Matching is by the detector's key, which
 * is why the key is stored rather than recomputed from the name — a rename must
 * not orphan a subscription's history.
 */
export async function reattachAll(scope: Scope, asOf = today()): Promise<{ attached: number }> {
  const stored = await scope.store.subscriptions.list();
  const ignored = new Set(stored.filter((r) => r.status === "ignored").map((r) => r.matchKey));

  const byKey = new Map(
    stored
      .filter((r) => r.matchKey && !ignored.has(r.matchKey))
      .map((r) => [r.matchKey!, r.id]),
  );
  if (!byKey.size) return { attached: 0 };

  let attached = 0;
  for (const candidate of detectSubscriptions(await eligibleCharges(scope), asOf)) {
    const id = byKey.get(candidate.key);
    if (!id) continue;
    await attachCharges(scope, id, candidate.transactionIds);
    attached += candidate.transactionIds.length;
  }
  return { attached };
}

/** Charges not yet claimed by any subscription, for the manual attach picker. */
export async function unattachedCharges(
  scope: Scope, limit = 200, after: { date: string; id: number } | null = null,
) {
  /* CLAIMED CHARGES ARE NOT OFFERED HERE EITHER. This is the manual picker, and it
     was still listing payments a Property had taken as its own — so the detector
     refused to propose them while the reader could attach one by hand two clicks
     away, and `attachCharge` would have let them. The rule has to hold on every
     path into a subscription, not only the automatic one.
     `Reporting.unattachedSubscriptionCharges` carries the query. */
  return scope.store.reports.unattachedSubscriptionCharges(limit, after);
}
