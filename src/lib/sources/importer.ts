import type { NewHolding } from "@/domain/store";
import type { InternalReason, NewTransaction } from "@/domain/transactions";
import { invalidate } from "@/lib/cache";
import { transact, type Scope } from "@/lib/scope";
import { applyRules, ruleGuard } from "@/lib/rules";
import { netTransfers } from "@/lib/transfers";
import {
  carryEnrichment, enrichmentKey, priorEnrichment, type PriorEnrichment,
} from "./enrichment";
import { brokerSplitLegs, splitCalendar } from "@/lib/splits";
import { accumulate, held, isinChangeLeg, toHolding, type PositionMove } from "./positions";
import { getAdapter } from "./registry";
import type { FetchResult, RawAccount, RawHolding } from "./types";
import type { Account } from "@/domain/accounts";
import type { RowRoute } from "@/domain/transactions";
import { legacyRoute, mayDeliver, ownerOf, routeSpans, type RouteSpan } from "./spans";
import { encodeWarnings, gradeWarnings } from "./warnings";
import type { CryptoImportReport } from "./crypto/import";
import { normaliseSecurityId } from "@/lib/security-id";

/**
 * The generic importer.
 *
 * Knows nothing about any bank — it consumes a `FetchResult` from any adapter
 * and persists it idempotently. All bank-specific behaviour lives in adapters;
 * all persistence and categorisation logic lives here, exactly once.
 *
 * khipu-private#146 MOVED IT ONTO THE PORT, AND THE ONE CHANGE WORTH READING IS THAT THE
 * "WHICH ROWS ARE NEW" SNAPSHOT IS GONE. This module used to open with a read
 * of every `(account_id, external_id)` pair this user owns, because — as the
 * comment there said — "SQLite reports changes>0 for an upsert whether it
 * inserted or updated, so the return value cannot distinguish new rows from
 * repeats". That is one of the two dialect divergences ADR-0004 names, and it
 * is exactly the shape of workaround the ADR says must not be transliterated:
 * Postgres answers the same question in the statement that does the work, with
 * `xmax = 0` in the `RETURNING` clause. So the port promises the ANSWER —
 * `Upserted.inserted` — and each adapter reaches it its own way. The importer
 * now reports "12 new, 340 already present" from what the write itself said,
 * rather than from a snapshot that could already be stale by the time the write
 * landed.
 *
 * AND THE CONFLICT CLAUSE IS THE PORT'S `IMPORTER_OWNS` RATHER THAN A LIST
 * WRITTEN HERE. That list is date, amount, currency, description, counterparty
 * `is_internal` and `movement` — the facts this importer read out of a statement — and it
 * deliberately excludes `security_id`, `quantity` and `price_per_share`. The
 * clause it replaced set all three FROM THE INCOMING ROW, which for a bank
 * adapter means `null`: so every re-import of a bunq statement silently wiped
 * the coin, quantity and price the crypto import had attached to the debit that
 * bought it. That is khipu-private#146's "price enrichment is not overwritten by a
 * re-import", and it was not a hypothetical — the columns are the same three
 * `crypto/import.ts` writes through `transactions.enrich`.
 *
 * IT IS ALSO WHY A RE-IMPORT NO LONGER RE-APPLIES RULES. The old clause carried
 * `CASE WHEN manual_category = 1 THEN category_id ELSE <new> END`, so importing
 * again re-categorised rows a rule had since learned to match. The port never
 * writes `category_id` on conflict, which is the stronger guarantee in the
 * direction that matters — a category is the one field a human sets — and
 * `npm run rules -- apply` is the supported way to re-derive them over history.
 * Recorded because it IS a behaviour change and not a refactor.
 */
export type ImportSummary = {
  inserted: number; existing: number; internal: number; uncategorised: number;
  /**
   * Rows NOT imported because another Route already owns their day of the
   * account (#84, ADR-0015, `./spans.ts`). Neither new nor already present: the
   * bank's day is already in Khipu, delivered another way. A COUNT: the days themselves
   * are `ImportPlan.covered`, so the two names differ and neither reads as the other.
   */
  coveredRows: number;
  accounts: number; warnings: string[];
  unknown: Array<{ label: string; count: number; total: number }>;
  /** Cross-account transfers matched to their other half by this import. */
  transfersNetted?: number;
};

/** What an import would change, computed by performing it and rolling back. */
export type ImportPlan = {
  summary: ImportSummary;
  accounts: Array<{ id: string; name: string; isNew: boolean }>;
  /** Date span the file covers. */
  range?: { from: string; to: string };
  /**
   * The days left out because another Route already delivered them, per account
   * and per Route that owns them (#84). Empty when nothing was left out.
   */
  covered: CoveredDays[];
  /**
   * Positions before and after.
   *
   * The part people actually need to see. Holdings are replaced wholesale per
   * source, so an import can silently halve a position — and a correct price
   * times a wrong quantity looks entirely plausible on screen.
   */
  holdings: Array<{
    name: string; isin?: string;
    before?: number; after?: number;
    status: "new" | "changed" | "unchanged" | "removed";
    deltaPct?: number;
  }>;
  /** Set when the file reaches further back than anything already stored. */
  extendsHistoryTo?: string;
  /**
   * Present only for the crypto export, whose rows do not map onto the counters
   * above at all.
   *
   * Its rows mostly ADD DETAIL TO TRANSACTIONS THAT ALREADY EXIST rather than
   * inserting anything — "1 new, 0 already present" would describe an import
   * that had in fact changed a transaction it did not create, and said nothing
   * about the row it refused. See `crypto/import.ts`.
   */
  crypto?: CryptoImportReport;
};

/** One account's rows left out of an import, and the Route whose days they fall on. */
export type CoveredDays = {
  accountId: string; account: string;
  /** The Route that owns these days. */
  route: RowRoute;
  /** First and last day of the rows left out. */
  from: string; to: string;
  rows: number;
};

/* ---------------------------------------------------------------------------
   HOW THE IMPORTER FILES ONE ROW AS INTERNAL OR NOT, extracted so the bunq switch's
   condition 3 (#86, ADR-0016) asks the SAME question of the bank connection's rows
   that the importer will ask of them once they are filed. A second copy of this
   logic in the comparison would agree with the importer until the day one of them
   changed, and "internal transfers are still flagged" would then be measured by a
   rule the import no longer follows.
--------------------------------------------------------------------------- */
export function classifyRow(
  t: FetchResult["transactions"][number],
  ctx: { accountId: string; own: ReadonlySet<string>; rules: Parameters<typeof applyRules>[0]; guard: Parameters<typeof applyRules>[2] },
): { hit: ReturnType<typeof applyRules>; isInternal: boolean; internalReason: InternalReason | null } {
  const structurallyInternal =
    t.isInternal === true || (!!t.counterpartyIban && ctx.own.has(t.counterpartyIban));
  const hit = applyRules(ctx.rules, {
    description: t.description, counterparty: t.counterparty, accountId: ctx.accountId,
    // The ISIN stands for the security id the row gets below; presence is
    // what the guard reads (`lib/rules.ts` § A SPENDING RULE MUST NOT REACH
    // A BROKER'S OWN ROWS).
    securityId: t.securityIsin, movement: t.movement,
  }, ctx.guard);
  const isInternal = structurallyInternal || (hit?.marksInternal ?? false);
  /* WHO SAYS SO, written with the flag. The adapter's own structure outranks a
     rule (it is a fact about the statement, a rule is a pattern), and a row that
     is NOT internal writes NULL explicitly — not `undefined` — so a re-import
     that no longer flags a row clears the reason with it instead of leaving a
     stale author. A `manual` row is protected from both by the storage
     adapters' conflict clause, not here. */
  const internalReason: InternalReason | null = structurallyInternal ? "adapter"
    : hit?.marksInternal ? "rule" : null;
  return { hit, isInternal, internalReason };
}

/** Thrown to unwind a dry run. Never escapes `planImport`. */
const ROLLBACK = Symbol("dry-run rollback");

/**
 * What would this import do?
 *
 * Implemented by running the REAL import inside a transaction and rolling it
 * back, rather than by a parallel "simulate" path. A second code path drifts:
 * the preview says one thing, the commit does another, and the difference
 * surfaces exactly once, after the data is already wrong. This way the preview
 * cannot disagree with the import, because it is the import.
 *
 * SO IT IS THE CALLER THAT FORCED `Store.transaction` ONTO THE PORT. There is
 * no way to express "perform this and unwind it" as a single repository method
 * without putting the rules, the warnings and the depot rebuild inside an
 * adapter — `src/domain/store.ts` § transaction carries that argument. On
 * SQLite the callback is async on a connection every store shares, which used
 * to leave it open to a concurrent writer; since khipu-private#175 the transaction is
 * exclusive (`src/storage/sqlite/serialise.ts`), so the preview is atomic and
 * invisible to every other call, at the price of making them wait for it.
 *
 * EVERY READ AND WRITE INSIDE GOES THROUGH THE TRANSACTION'S OWN STORE, which
 * is what `transact` hands over. On Postgres the outer store is a different
 * pooled client: a write through it would escape the rollback, and a READ
 * through it could not even see what this dry run had just written — so the
 * plan would be computed from the depot as it stood BEFORE the import, on one
 * adapter and not the other, with both looking like they worked.
 */
export async function planImport(
  scope: Scope,
  sourceId: string,
  result: FetchResult,
  opts: { ownIbans?: Set<string>; fileName?: string; route?: RowRoute } = {},
): Promise<ImportPlan> {
  let plan: ImportPlan | null = null;
  /* WHAT RUNS INSIDE THE TRANSACTION IS THE IMPORT, which is the point of this function,
     so the only work done before it is what reads nothing: the file's date range.
     Parsing happened before this call. Anything else that reads no database belongs
     out here too, because everything inside holds the transaction for its whole run. */
  const dates = result.transactions.map((t) => t.date).filter(Boolean).sort();
  try {
    await transact(scope, async (tx) => {
      /* READ INSIDE THE TRANSACTION, so "before" is the state this dry run is
         about to change rather than whatever was true when `planImport` was
         called. On Postgres it also has to be: a read on the outer store is a
         different backend and sees a different snapshot. */
      const before = await snapshotHoldings(tx, sourceId);
      /* NEW MEANS NO ACCOUNT RESOLVES, by the same rule `persist` uses: an
         account reached by its IBAN under a key from before ADR-0015 is not new. */
      const existing = await tx.store.accounts.list();
      // Scoped explicitly rather than by an account-id prefix. A prefix is not
      // a user boundary, which is the whole lesson of the audit.
      const earliest = await tx.store.reports.earliestTransaction(sourceId);

      /* `persist` AND NOT `ingest`, WHICH IS THE ONE PLACE THE TWO DIFFER.
         `ingest` nets cross-account transfers after the rows land, and that
         WRITES — a preview must not. It used to be held off by an
         `inTransaction` flag threaded down from here; the split into two
         functions makes the control flow the guard instead of a boolean, so
         there is no argument a caller can pass wrongly. */
      const { summary, covered } = await persist(tx, sourceId, result, opts);
      const after = await snapshotHoldings(tx, sourceId);

      const names = new Set([...before.keys(), ...after.keys()]);

      plan = {
        summary,
        accounts: result.accounts.map((a) => {
          const key = accountKey(existing, sourceId, a);
          return { id: key, name: a.name, isNew: !existing.some((e) => e.sourceKey === key) };
        }),
        range: dates.length ? { from: dates[0]!, to: dates.at(-1)! } : undefined,
        covered,
        holdings: [...names].map((key) => {
          const b = before.get(key), a = after.get(key);
          const status: ImportPlan["holdings"][number]["status"] =
            !b ? "new" : !a ? "removed"
            : Math.abs((a.shares ?? 0) - (b.shares ?? 0)) < 1e-6 ? "unchanged" : "changed";
          return {
            name: a?.name ?? b!.name,
            isin: a?.isin ?? b?.isin,
            before: b?.shares, after: a?.shares,
            status,
            deltaPct: b?.shares && a?.shares
              ? ((a.shares - b.shares) / b.shares) * 100 : undefined,
          };
        }).sort((x, y) => (x.status === "unchanged" ? 1 : 0) - (y.status === "unchanged" ? 1 : 0)),
        extendsHistoryTo: dates.length && earliest && dates[0]! < earliest ? dates[0]! : undefined,
      };
      // Unwind. Everything above happened for real and is about to be undone.
      throw ROLLBACK;
    });
  } catch (e) {
    if (e !== ROLLBACK) throw e;
  } finally {
    // The dry run executed real statements before unwinding, so anything
    // memoised mid-transaction saw uncommitted data.
    invalidate();
  }

  if (!plan) throw new Error("Could not compute an import plan.");
  return plan;
}

/**
 * A source's positions, keyed the way a change to one can be spotted.
 *
 * ISIN WHERE THERE IS ONE AND THE NAME OTHERWISE, UPPER-CASED — the same
 * identity `enrichmentKey` folds on, and for the same reason: a rebuild can
 * rename a position, because the names come from whichever source last
 * mentioned it, and a renamed position must not read as one position removed
 * and another added.
 */
async function snapshotHoldings(scope: Scope, sourceId: string) {
  const rows = await scope.store.reports.sourceHoldings(sourceId);
  return new Map(rows.map((r) => [
    (r.isin ?? r.name).toUpperCase(),
    { name: r.name, isin: r.isin ?? undefined, shares: r.shares ?? undefined },
  ]));
}

/**
 * The depot, rebuilt from every share movement stored for these accounts.
 *
 * WHY FROM HISTORY AND NOT FROM THE FILE — the whole of khipu-private#83. An adapter that
 * derives positions can only speak for the rows it was given, so a partial
 * export reconstructs a smaller depot than the real one and the wholesale
 * replace makes that the new truth. Read back from the database and the
 * question changes from "what does this file say" to "what does everything
 * known say", which a partial export can only add to.
 *
 * Runs INSIDE the import transaction, so the rows this import just inserted
 * are already visible and the rebuild sees the widest history there has ever
 * been. It is also why a re-upload that inserts nothing is harmless: the same
 * history rebuilds the same positions.
 *
 * SINCE khipu-private#146 THAT VISIBILITY IS A PROPERTY OF THE STORE IT IS HANDED, not of
 * the connection. `scope` here is the transaction's scope — on Postgres a read
 * through the outer store is a different pooled client and, under
 * read-committed, would rebuild the depot from the history as it stood BEFORE
 * this import, which is precisely the partial-export failure the rebuild exists
 * to prevent.
 *
 * THE ARITHMETIC IS `positions.ts`, shared with the adapters, because two
 * implementations of the same fold WILL disagree and the disagreement looks
 * like a position list either way. The case that separates them is a partial
 * transfer out: it moves shares with no cash, so summing the amount column
 * leaves the whole cost sitting on the fraction that stayed behind.
 *
 * Returns null when there is no share movement stored at all, which is not the
 * same as a depot of nothing — a source whose file carried no securities must
 * not be read as a source whose securities have all gone.
 */
async function rebuildPositions(
  scope: Scope, accounts: Map<string, string>, result: FetchResult,
): Promise<RawHolding[] | null> {
  const accountIds = [...accounts.values()];
  if (!accountIds.length) return null;

  const rows = await scope.store.reports.securityMoves(accountIds);
  if (!rows.length) return null;

  /* WHAT A POSITION IS CALLED is not in the transaction row, only what it is.
     The names come from whoever knows one: this import first, because it has
     just read them from the source; then the holding already stored, so a
     position no longer mentioned in any recent file keeps the name it had;
     then the label this reader's last price sync filed. An ISIN is the last
     resort and an honest one — it is what the row actually says.

     THIS READER'S LABELS, NEVER THE SHARED ROW (ADR-0041). The shared
     `securities` row is every reader's, and its name and class came from
     whichever reader filed it: a reader whose file carried trades and no
     holdings took another reader's name and class for their own position, and
     the next sync filed that class as their own. The shared list is still read,
     for the split calendar below, which needs symbols and nothing a reader
     said. */
  const named = new Map<string, { name: string; assetClass?: string | null }>();
  const securities = await scope.shared.securities.list();
  for (const label of await scope.store.securityLabels.list()) {
    named.set(label.securityId.toUpperCase(), {
      name: label.name, assetClass: label.assetClass,
    });
  }
  for (const holding of await scope.store.holdings.list({ accountIds })) {
    if (!holding.isin) continue;
    named.set(holding.isin.toUpperCase(), {
      name: holding.name, assetClass: holding.assetClass,
    });
  }
  for (const h of result.holdings) {
    if (h.isin) named.set(h.isin.toUpperCase(), { name: h.name, assetClass: h.assetClass });
  }

  /* RESTATED THE WAY `performance.ts` RESTATES (ADR-0018): a fill is in the share
     count of its own day, and the position is today's. Without this the same
     position read 3 here and 9 there after a 3-for-1. One function, `lib/splits`,
     because two copies would drift. A Statement that carries its own split rows
     must drop them, or this applies the split twice — the Degiro adapter does. */
  const { factorFor, ratiosOn } = await splitCalendar(scope, securities);
  /* A BROKER-BOOKED SPLIT PAIR already stored is the feed's split a second time
     (`lib/splits.ts` § brokerSplitLegs): left out of the fold, or the position
     reads the restated count plus the pair's. */
  const splitLegs = brokerSplitLegs(rows, ratiosOn);

  const byId = new Map([...accounts.entries()].map(([ext, id]) => [id, ext]));
  const moves: PositionMove[] = rows.filter((r) => !splitLegs.has(r)).map((r) => {
    const leg = isinChangeLeg(r.description);
    return {
      securityId: r.securityId.toUpperCase(),
      name: named.get(r.securityId.toUpperCase())?.name,
      assetClass: named.get(r.securityId.toUpperCase())?.assetClass,
      quantity: r.quantity,
      pricePerShare: r.pricePerShare,
      amount: r.amount,
      splitFactor: factorFor(r.securityId.toUpperCase(), r.date),
      /* THE LEGS OF AN ISIN CHANGE PAIR BY ACCOUNT AND DAY, so the old identifier's
         cost follows the shares. Legs in one account on one day, of one size, and no
         others — the fold refuses an ambiguous pair rather than guess. */
      ...(leg ? { isinChange: { leg, where: `${byId.get(r.accountId) ?? r.accountId}|${r.date}` } } : {}),
    };
  });

  /* WHICH ACCOUNT EACH POSITION BELONGS TO, asked of the rows themselves.
     A holding with no account is a position outside the portfolio — it still
     sums into net worth but belongs to no institution, so it reconciles
     against nothing. An earlier version took one account for all of them with
     a `LIMIT 1` and no ORDER BY, which is whichever row SQLite happened to
     hand back: stable in practice, arbitrary by construction, and wrong the
     first time a source files securities against two accounts. */
  const owner = new Map<string, string>();
  for (const r of rows) {
    const ext = byId.get(r.accountId);
    if (ext && !owner.has(r.securityId.toUpperCase())) owner.set(r.securityId.toUpperCase(), ext);
  }

  const rebuilt = held(accumulate(moves))
    .filter((p) => owner.has(p.securityId))
    .map((p) => toHolding(p, owner.get(p.securityId)!));

  /* AND THE POSITIONS THE REBUILD STRUCTURALLY CANNOT SEE, kept rather than
     dropped. A transaction carries `security_id` only where the identifier is
     ISIN-shaped, while the accumulator keys on whatever the source called the
     instrument — so a position with a local symbol has no stored identity to
     rebuild from. Reconstructing without this clause deleted it outright,
     since the derived path discards the file's own reconstruction and still
     replaces wholesale: strictly worse than the bug being fixed, which at
     least emitted the position with no isin.

     These fall back to what the file said, which is the old behaviour for
     exactly these rows and no others. They remain vulnerable to a partial
     export in the way khipu-private#83 describes, and that is not fixable here — a position
     with no stable identifier has no history to be rebuilt from.

     IDENTIFIED BY THE ABSENCE OF AN ISIN, NOT BY THE REBUILD OMITTING IT, and
     the difference is the whole correctness of this clause. "Whatever the
     rebuild did not emit" also catches the positions it CLOSED on purpose, so
     a stale narrow export listing a position that has since been sold would
     bring it back from the dead — the ratchet the rebuild is written to avoid,
     reintroduced in its own safety net. */
  const unrebuildable = result.holdings.filter((h) => !h.isin);

  return [...rebuilt, ...unrebuildable];
}

/**
 * Replace the depot of the accounts given with `incoming`, carrying over what
 * the price feed had written. The one write path for holdings, shared by an
 * import and by `refreshDerivedHoldings`, so the two cannot disagree about
 * what a replace preserves.
 */
async function replaceHoldings(
  tx: Scope, accountIds: Map<string, string>, incoming: RawHolding[],
  complete: boolean | undefined, warnings: string[], today: string,
): Promise<void> {
  /* WHAT THE PRICE FEED WROTE HAS TO OUTLIVE THE REPLACE BELOW. A derived
     source rebuilds shares and cost from transaction history, which holds no
     prices, so every re-import used to write `market_value` back to NULL —
     and the portfolio then fell back to `value`, reporting COST BASIS as a
     valuation with nothing marking it. Captured before the replace,
     re-applied in the rows handed to it, as a price rather than a total. See
     `enrichment.ts`. */
  const prior: Map<string, PriorEnrichment> = incoming.length
    ? await priorEnrichment(tx, [...accountIds.values()])
    : new Map<string, PriorEnrichment>();

  const replacement: NewHolding[] = [];
  for (const h of incoming) {
    // One malformed row must not abort an otherwise good import: a NOT NULL
    // failure here rolls back every transaction inserted above it.
    if (!h.name) {
      warnings.push("A holding arrived with no name and was skipped.");
      continue;
    }
    const accountId = h.accountExternalId
      ? accountIds.get(h.accountExternalId) ?? null : null;

    /* The source's own figure wins where it has one — it is fresher than
       anything stored, and only a source that genuinely knows a price ever
       sets this. Otherwise whatever the feed had computed is re-applied. */
    const carried = h.marketValue === undefined
      ? carryEnrichment(h.shares, prior.get(enrichmentKey(accountId, h.isin, h.name)))
      : null;

    replacement.push({
      accountId,
      name: h.name, isin: h.isin, value: h.value, shares: h.shares,
      costBasis: h.costBasis, assetClass: h.assetClass, asOf: today,
      symbolHint: h.symbolHint,
      marketValue: h.marketValue ?? carried?.marketValue,
      marketValueAsOf: h.marketValue !== undefined
        ? (h.marketValueAsOf ?? today)
        : (carried?.marketValueAsOf ?? undefined),
      /* Only ever set alongside a carried value. This is an INSERT after a
         wholesale delete, so where the source supplies its own figure the
         column lands NULL — including over a `manual` marker the user had
         set. That predates this change and is left alone deliberately:
         writing the `"source"` the schema documents would alter which
         figures `valueHoldings` is willing to overwrite. */
      marketValueSource: carried ? (carried.marketValueSource ?? undefined) : undefined,
    });
  }

  /* A SOURCE THAT REPORTED NO POSITIONS LEAVES THE DEPOT ALONE, which is the
     one conditional in this block and the reason `replace` is not called
     unconditionally. An empty file is not the statement "everything has been
     sold" — most statements simply carry no positions at all — and the
     delete-then-insert would read it as one.

     AND THE DELETE IS SCOPED TO THE ACCOUNTS THIS IMPORT RESOLVED. It
     previously matched on an account-id prefix and therefore deleted ANOTHER
     user's positions for the same source, with no error and nothing on screen
     to show it. `src/domain/holdings.ts` is where the delete and the inserts
     became one method, so appending is not merely discouraged but
     unwritable — AGENTS.md: "Appending them triplicates the portfolio, which
     happened." */
  /* …UNLESS THE SOURCE SAYS ITS LIST IS COMPLETE. An API that has just
     answered "what is held" with nothing has sold everything, and without
     this the last coin sold stayed in net worth for ever. A file never sets
     it, so the rule above holds for every statement. */
  if (incoming.length || complete) {
    await tx.store.holdings.replace([...accountIds.values()], replacement);
  }
}

/**
 * Rebuild every derived depot from the transactions already stored.
 *
 * EVERY PRICE SYNC CALLS THIS, because splits live in a table every user
 * shares and any sync, this user's or another's, may have added one. A derived
 * depot is a projection of its transactions AND of the split table
 * (`lib/splits`), and it was refreshed only on import. On a fresh install the Statement is imported
 * before any symbol resolves, so every factor is 1, the depot is stored at the
 * raw count, and the sync that then records the split changed nothing on
 * screen: a position held through a 3-for-1 read 3 until somebody happened to
 * re-import (ADR-0008, ADR-0018).
 *
 * The positions the rebuild cannot see (no ISIN) are kept as stored, exactly as
 * an import keeps the file's own.
 */
export async function refreshDerivedHoldings(scope: Scope): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  await transact(scope, async (tx) => {
    const bySource = new Map<string, Map<string, string>>();
    for (const account of await tx.store.accounts.list()) {
      const sourceId = account.institution;
      if (!sourceId || !account.sourceKey?.startsWith(`${sourceId}-`)) continue;
      if (getAdapter(sourceId)?.capabilities.holdings !== "derives") continue;
      const ids = bySource.get(sourceId) ?? new Map<string, string>();
      ids.set(account.sourceKey.slice(sourceId.length + 1), account.id);
      bySource.set(sourceId, ids);
    }

    for (const accountIds of bySource.values()) {
      const external = new Map([...accountIds].map(([ext, id]) => [id, ext]));
      const stored = await tx.store.holdings.list({ accountIds: [...accountIds.values()] });
      const kept: RawHolding[] = stored
        .filter((h) => !h.isin)
        .map((h) => ({
          accountExternalId: h.accountId ? external.get(h.accountId) : undefined,
          name: h.name, value: h.value, shares: h.shares ?? undefined,
          costBasis: h.costBasis ?? undefined, assetClass: h.assetClass ?? undefined,
          symbolHint: h.symbolHint ?? undefined,
        }));
      const positions = await rebuildPositions(tx, accountIds, {
        accounts: [], transactions: [], holdings: kept, warnings: [],
      });
      if (!positions) continue;
      /* UNCHANGED, SO UNTOUCHED. Every price sync runs this, and a replace is a
         delete and an insert: every holding got a new id every night. A manual
         value typed into a form opened before the sync was then saved against
         an id that no longer existed, and `setManualValue` updated nothing and
         said nothing. Only a rebuild that moves something writes. */
      const asStored = (h: RawHolding) => holdingFingerprint({
        ...h, accountId: h.accountExternalId ? accountIds.get(h.accountExternalId) ?? null : null,
      });
      if (sameMembers(stored.map(holdingFingerprint), positions.map(asStored))) continue;
      await replaceHoldings(tx, accountIds, positions, false, [], today);
    }
  });
  invalidate();
}

/** The fields a rebuild writes, as one comparable string. Missing reads as null,
 *  the way the store hands it back. */
function holdingFingerprint(h: {
  accountId: string | null; name: string; isin?: string | null; value: number;
  shares?: number | null; costBasis?: number | null; assetClass?: string | null;
  symbolHint?: string | null;
}): string {
  return JSON.stringify([
    h.accountId, h.name, h.isin ?? null, h.value, h.shares ?? null,
    h.costBasis ?? null, h.assetClass ?? null, h.symbolHint ?? null,
  ]);
}

/** The same strings, as many times each, in any order. */
function sameMembers(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const [x, y] = [[...a].sort(), [...b].sort()];
  return x.every((v, i) => v === y[i]);
}

/**
 * What either entry point accepts.
 *
 * `route` is the Route this result came by (`./spans.ts`). Left out, it is the
 * Source adapter's own (`legacyRoute`), which is right for every caller that
 * reads a Source through its own adapter; the Aggregator's pull names its route.
 */
type IngestOptions = { ownIbans?: Set<string>; since?: string; fileName?: string; route?: RowRoute };

/* ---------------------------------------------------------------------------
   AN ACCOUNT BELONGS TO ITS SOURCE, KEYED ON ITS IBAN (#84, ADR-0015).

   The key was `${sourceId}-${externalId}`, and the external id is the Route's:
   bunq's own API names an account by its monetary-account id, which no
   Aggregator can supply, so moving bunq would have made every account a second
   row. Now the key is the IBAN wherever the bank states one, normalised (no
   spaces, upper case) so two Routes spelling it differently still meet. An
   account with none (a depot, a card known by its masked number) keeps its
   Route's id and cannot change Route.

   AND AN ACCOUNT KEYED BEFORE THIS RULE IS FOUND BY ITS IBAN. Every stored
   account already holds the IBAN in `external_id` when the bank stated one; only
   its `source_key` is from the old rule. So a row of the same Source with that
   IBAN is the account, whatever its key says, and nothing duplicates whether or
   not the one-off re-key (`scripts/rekey-bunq-accounts.ts`) has run. The re-key
   makes the key agree, so this lookup stops being the one that answers. Only
   within the Source: the institution is what `coversSources` matches on, and
   this never moves an account from one Source to another.
--------------------------------------------------------------------------- */

/** An IBAN as Khipu compares it: no spaces, upper case. Null for none. */
export function normaliseIban(iban: string | null | undefined): string | null {
  const flat = (iban ?? "").replace(/\s+/g, "").toUpperCase();
  return flat || null;
}

/** The `source_key` an incoming account lands on, among the accounts this scope owns. */
function accountKey(owned: readonly Account[], sourceId: string, a: RawAccount): string {
  const iban = normaliseIban(a.iban);
  if (!iban) return `${sourceId}-${a.externalId}`;
  const key = `${sourceId}-${iban}`;
  if (owned.some((o) => o.sourceKey === key)) return key;
  const legacy = owned.find((o) =>
    o.sourceKey && o.institution === sourceId && normaliseIban(o.externalId) === iban);
  return legacy?.sourceKey ?? key;
}

/**
 * The stored account an incoming one is, by the rule `persist` files it under, or
 * `undefined` when none exists yet. For a read that must find the same account the
 * importer would without writing one (the comparison, #85).
 */
export function storedAccountFor(owned: readonly Account[], sourceId: string, a: RawAccount): Account | undefined {
  const key = accountKey(owned, sourceId, a);
  return owned.find((o) => o.sourceKey === key);
}

/**
 * Import a fetch result and net the transfers it created. The commit path.
 *
 * TWO FUNCTIONS RATHER THAN A FLAG, AND THIS IS THE HALF THAT WRITES TWICE.
 * `persist` below is the unit of work; netting runs after it and outside it.
 * `planImport` calls `persist` directly, so a preview cannot reach the netting
 * however the arguments are spelled — which is what the `inTransaction` boolean
 * threaded through here used to be for, and a boolean is a thing a caller gets
 * wrong.
 */
export async function ingest(
  scope: Scope,
  sourceId: string,
  result: FetchResult,
  opts: IngestOptions = {},
): Promise<ImportSummary> {
  const { summary } = await persist(scope, sourceId, result, opts);

  /* AFTER THE ROWS LAND, AND DELIBERATELY NOT INSIDE THE UNIT OF WORK.
   *
   * Here rather than in each caller, because the failure it prevents is created
   * by importing: a second source is what turns one movement into two rows.
   * Doing it anywhere else means the numbers are wrong for however long it
   * takes someone to press another button, and there are three callers to
   * forget in.
   *
   * OUTSIDE THE TRANSACTION because it is a separate decision about rows that
   * are now committed, not part of landing them — netting changes a flag on
   * transactions from OTHER sources' accounts, which this import's rollback has
   * no business undoing. */
  summary.transfersNetted = (await netTransfers(scope)).changed;
  invalidate();
  return summary;
}

/**
 * Persist a fetch result, idempotently. One unit of work, and no netting.
 *
 * NESTED WHEN `planImport` ALREADY HOLDS A TRANSACTION. `transact` opens a
 * savepoint on the open transaction (khipu-private#179), which is why this takes no "am I
 * already inside one" argument: the port answers that itself, on both
 * adapters. The flag existed because `better-sqlite3` does not nest `BEGIN`.
 *
 * NOTHING PARTIAL SURVIVES A FAILURE, and that is the property worth naming
 * rather than the mechanism. A NOT NULL violation on the four-hundredth
 * transaction must not leave three hundred and ninety-nine imported, because a
 * re-import would then report them as "already present" and the reader would
 * have no way to tell a completed import from an abandoned one. On SQLite that
 * guarantee used to hold against everything except a concurrent writer on the
 * same connection; the port transaction is exclusive now (khipu-private#175,
 * `src/storage/sqlite/serialise.ts`), so a concurrent writer waits instead.
 */
async function persist(
  scope: Scope,
  sourceId: string,
  result: FetchResult,
  opts: IngestOptions = {},
): Promise<{ summary: ImportSummary; covered: CoveredDays[] }> {
  const route = opts.route ?? legacyRoute(sourceId);
  const own = opts.ownIbans ?? new Set<string>();
  for (const a of result.accounts) if (a.iban) own.add(a.iban);

  const summary: ImportSummary = {
    inserted: 0, existing: 0, internal: 0, uncategorised: 0, coveredRows: 0,
    accounts: result.accounts.length, warnings: [...result.warnings], unknown: [],
  };
  const covered = new Map<string, CoveredDays>();
  const unknown = new Map<string, { count: number; total: number }>();
  // The source's own key for an account. The row id is a surrogate; this is
  // what a re-import matches on, unique per user via accounts_user_source.
  // The IBAN-first key is `accountKey`; this is the Route's, for rows whose
  // account was not in this result.
  const sourceKey = (ext: string) => `${sourceId}-${ext}`;
  const accountIds = new Map<string, string>();
  const today = new Date().toISOString().slice(0, 10);

  /* THE TRANSACTION IS OPENED BEFORE THE RULES ARE READ, so that the whole
     import — classification included — sees one snapshot. A rule saved between
     the read and the writes would otherwise categorise part of a statement and
     not the rest, and nothing downstream could tell that from a rule that
     simply does not match some rows. */
  await transact(scope, async (tx) => {
    const rules = await tx.store.rules.list();
    const guard = ruleGuard(await tx.store.reports.categoryRows());

    /* EVERY ACCOUNT THIS SCOPE OWNS, KEYED BY SOURCE KEY, READ ONCE. This
       replaces a per-transaction `SELECT id FROM accounts WHERE source_key = ?`
       that ran for any row arriving before its own account had been upserted.
       One read rather than one per orphaned row, and — more to the point — the
       fallback is now a lookup in a map this function owns rather than a query
       whose predicate somebody could forget to scope. */
    const owned = new Map<string, string>();
    const ownedAccounts = await tx.store.accounts.list();
    for (const account of ownedAccounts) {
      if (account.sourceKey) owned.set(account.sourceKey, account.id);
    }

    const balances: Array<{ accountId: string; date: string; balance: number }> = [];
    for (const a of result.accounts) {
      const key = accountKey(ownedAccounts, sourceId, a);
      /* UPSERT ON `(userId, sourceKey)` AND TAKE THE ID BACK, rather than
         computing an id from the source's own identifiers. Two users at the
         same bank have the same source key and must still be separate rows.
         `institution` is refreshed too: the rollup matches it against a
         period's coversSources, and a seeded row that kept "TradeRepublic"
         while the importer writes "traderepublic" silently stops matching. */
      /* THE KIND ONLY WHEN THE ACCOUNT IS NEW. After that it is the reader's:
         an adapter's kind is a classification, and bunq's was a guess from the
         account's NAME — a savings account called "Emergency Funds" arrived as
         `checking`, and fixing it on the Accounts page lasted until the next
         sync wrote the guess back. `undefined` is left out of the upsert's
         update, so an existing row keeps what it has. */
      const row = await tx.store.accounts.upsertBySourceKey(key, {
        name: a.name, institution: sourceId,
        kind: owned.has(key) ? undefined : a.kind,
        currency: a.currency, externalId: normaliseIban(a.iban) ?? a.externalId,
        /* #47: the Source's word, refreshed every import. The reader's own
           Ownership share is a separate column no import writes. */
        joint: a.joint === true,
      });
      accountIds.set(a.externalId, row.id);
      owned.set(key, row.id);

      if (a.balance !== undefined) {
        // `a.balanceAsOf ?? today`, and the fallback is the API case rather than
        // laziness: an adapter that just asked the bank observed the figure now,
        // and one reading a Statement observed it at that file's end date. This
        // was unconditionally `today`, which dated a July export as August.
        balances.push({ accountId: row.id, date: a.balanceAsOf ?? today, balance: a.balance });
      }
    }

    /* EVERY ROW'S ACCOUNT FIRST, THEN THE SPANS OF THOSE ACCOUNTS, read once and
       BEFORE anything below writes: a span is what other Routes had delivered
       when this import began, so this import's own rows cannot move it. */
    const rowAccount = (t: FetchResult["transactions"][number]) => {
      const id = accountIds.get(t.accountExternalId) ?? owned.get(sourceKey(t.accountExternalId));
      if (!id) throw new Error(`No account ${sourceKey(t.accountExternalId)} for this user.`);
      return id;
    };
    const touched = new Set([...accountIds.values(), ...result.transactions.map(rowAccount)]);
    const spans = await routeSpans(tx, [...touched]);
    const spansOf = (accountId: string): RouteSpan[] => spans.get(accountId) ?? [];

    /* A BALANCE IS A FACT ABOUT A DAY TOO. One observed on a day another Route
       owns is that Route's to report, so it is not recorded: the two would be
       the same figure if both Routes are right, and the one already there wins
       if they are not, exactly as the rows do. */
    for (const b of balances) {
      if (mayDeliver(spansOf(b.accountId), route, b.date)) await tx.store.balances.record(b);
    }

    const rows: NewTransaction[] = [];
    for (const t of result.transactions) {
      const accountId = rowAccount(t);
      /* ANOTHER ROUTE'S DAY: left out, counted and named, never compared. */
      const owner = ownerOf(spansOf(accountId), t.date);
      if (owner && owner.route !== route) {
        summary.coveredRows++;
        const k = `${accountId}\n${owner.route}`;
        const c = covered.get(k);
        if (!c) {
          const name = ownedAccounts.find((o) => o.id === accountId)?.name
            ?? result.accounts.find((a) => accountIds.get(a.externalId) === accountId)?.name ?? accountId;
          covered.set(k, { accountId, account: name, route: owner.route, from: t.date, to: t.date, rows: 1 });
        } else {
          c.rows++;
          if (t.date < c.from) c.from = t.date;
          if (t.date > c.to) c.to = t.date;
        }
        continue;
      }
      const { hit, isInternal, internalReason } = classifyRow(t, { accountId, own, rules, guard });
      const categoryId = isInternal ? null : (hit?.categoryId ?? null);

      if (isInternal) summary.internal++;
      else if (!categoryId) {
        summary.uncategorised++;
        const k = t.counterparty ?? t.description.slice(0, 44);
        const prev = unknown.get(k) ?? { count: 0, total: 0 };
        unknown.set(k, { count: prev.count + 1, total: prev.total + Math.abs(t.amount) });
      }

      /* THE WRITE SAYS WHETHER IT WAS NEW, AND THAT IS THE WHOLE POINT OF khipu-private#146.
         This was a lookup in a `seen` set built from a snapshot of every
         `(account_id, external_id)` pair the user owned, because SQLite reports
         a change for an upsert whether it inserted or updated. Postgres answers
         it in the statement that did the work — `xmax = 0` in the `RETURNING`
         clause — so the port promises `inserted` and each adapter reaches it
         its own way. `src/domain/transactions.ts` § Upserted argues why
         returning a driver's `changes` count instead would return a number that
         means something different per adapter while looking identical.

         `securityId`, `quantity` AND `pricePerShare` ARE PASSED AS `undefined`
         RATHER THAN `null` WHEN THE SOURCE HAS NONE, and the difference is not
         cosmetic on the INSERT — both land NULL — but it is what the port's
         conflict clause reads. `IMPORTER_OWNS` excludes all three, so a
         re-import never touches them either way; passing `undefined` says
         honestly that a bank statement has no opinion about them rather than
         that it asserts they are empty. */
      rows.push({
        accountId, date: t.date, amount: t.amount, currency: t.currency,
        description: t.description, counterparty: t.counterparty ?? null,
        externalId: t.externalId, categoryId, isInternal, internalReason,
        ruleId: hit?.ruleId ?? null,
        /* NOT A BARE `toUpperCase`, which filed `coin:BTC` as `COIN:BTC` — a
           second security for the coin its own holding is keyed on. */
        securityId: t.securityIsin ? normaliseSecurityId(t.securityIsin) : undefined,
        quantity: t.quantity, pricePerShare: t.pricePerShare,
        // A fact about the event the adapter read, so a re-import refreshes it.
        movement: t.movement,
        /* --- #47 --- NULL WHEN THE ADAPTER SAYS NOTHING, not `undefined`: these
           are the adapter's own reading of the row, so a re-import by an adapter
           that no longer links a tax row clears the link rather than leaving it. */
        taxOf: t.taxOf ?? null,
        taxCountry: t.taxCountry ?? null,
        paidOn: t.paidOnIsin ? normaliseSecurityId(t.paidOnIsin) : null,
        /* --- end #47 --- */
        /* --- #150 --- NULL when the adapter states none, for the same reason as
           the #47 facts: it is the adapter's reading of this row, so a re-import
           that no longer states a country clears it rather than keeping a stale one. */
        country: t.country ?? null,
        /* --- end #150 --- */
        /* --- #151 --- Both or neither, and NULL when the adapter states none, for
           the reason above. The adapter already refuses a half-stated pair; this
           holds the rule for one that forgets. */
        ...(t.originalAmount !== undefined && t.originalCurrency
          ? { originalAmount: t.originalAmount, originalCurrency: t.originalCurrency }
          : { originalAmount: null, originalCurrency: null }),
        /* --- end #151 --- */
        // #84: which Route delivered it. Insert only; the conflict clause skips it.
        route,
      });
    }
    /* ONE CALL FOR THE WHOLE STATEMENT (#137): a call per row was two round trips
       per row, and a full history is tens of thousands of them. The port promises
       the result is the row-by-row one, repeated keys included. */
    const written = await tx.store.transactions.upsertMany(rows);
    summary.inserted = written.inserted;
    summary.existing = written.updated;

    /* WHOSE SNAPSHOT IS IT, THOUGH. Holdings are replaced per source rather
       than appended to, which is right when the source REPORTS its positions —
       an API returning what is held right now, where anything absent has
       genuinely gone.

       It is wrong when the adapter DERIVES positions from the rows it was
       handed. A CSV covers whatever date range the user chose to export, so
       "the positions in this file" is not "the positions", and replacing
       wholesale redefines the depot as whatever the last upload happened to
       mention. Found in testing: a short export cut a long-standing depot down
       to the few positions it named, and reported success — without needing
       any new rows to do it, since every transaction in the file was already
       known and deduped and the holdings were deleted and rewritten anyway.

       So a derived source is rebuilt from everything stored, below, and the
       file's own reconstruction is discarded. A partial export can then only
       ever add. */
    const derived = getAdapter(sourceId)?.capabilities.holdings === "derives";
    const positions = derived
      ? await rebuildPositions(tx, accountIds, result)
      : null;
    const incoming = positions ?? result.holdings;

    await replaceHoldings(tx, accountIds, incoming, result.holdingsComplete, summary.warnings, today);

    /* THE WARNINGS GO IN THE ROW, and this is the last thing the import does so
       that the ones raised above — a nameless holding, for instance — are in it
       too. Everything else about a run was already durable: how many rows
       landed, how many repeated, what the file was called. The one line capable
       of saying the numbers are wrong was the one line thrown away, and an
       adapter's warning is worth nothing an hour after the toast closes. */
    await tx.store.imports.record({
      source: sourceId, fileName: opts.fileName,
      rowsInserted: summary.inserted, rowsSkipped: summary.existing,
      periodFrom: opts.since, periodTo: today,
      note: `${summary.internal} internal, ${summary.uncategorised} uncategorised`
        + (summary.coveredRows ? `, ${summary.coveredRows} on days another route covers` : ""),
      warnings: encodeWarnings(gradeWarnings(summary.warnings)),
    });
  });

  summary.unknown = [...unknown.entries()]
    .map(([label, v]) => ({ label, ...v }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 15);
  return { summary, covered: [...covered.values()] };
}
