import type { Holding, NewHolding } from "@/domain/store";
import { applyRules, listRules, readRuleGuard } from "@/lib/rules";
import { transact, type Scope } from "@/lib/scope";
import { carryEnrichment, enrichmentKey, priorEnrichment } from "../enrichment";
import { reconcileCrypto, type CryptoTrade } from "./reconcile";

/* ---------------------------------------------------------------------------
   Turning decisions into writes, and nothing else.

   `reconcile.ts` decides what each row means; this applies it. The split is
   deliberate: every believable wrong number lives in the decision, so the
   decision is a pure function over literal arrays and this half stays thin
   enough to read in one sitting.

   ENRICHING IS AN UPDATE OF SOMEBODY ELSE'S ROW, and that is why this does not
   go through `importer.ts`. Accounts there are namespaced by source — a
   transaction's key is `${sourceId}-${externalId}` — so an adapter can only
   ever write to its own. The debit that bought the coin belongs to the bunq API
   adapter, and the whole point of this feature is to add three columns to it
   rather than write a second one beside it. There is no version of that which
   fits the generic path.

   THE DRY RUN IS THE REAL RUN, ROLLED BACK. Same trick as `planImport`, for the
   same reason: a separate "simulate" path drifts until the preview says one
   thing and the commit does another, and nobody finds out until a position is
   already wrong.
--------------------------------------------------------------------------- */

/** Namespaces the custody account this source owns. */
export const CRYPTO_SOURCE = "bunq-crypto";

export type CryptoImportReport = {
  /** Rows in the file. */
  read: number;
  /** Rows that added detail to a debit already present. */
  enriched: number;
  /** Rows that had no debit to attach to, so became one. */
  created: number;
  /** Rows an earlier import had already turned into a debit. */
  existing: number;
  /** Of the created and existing rows, those a rule marks internal. */
  internal: number;
  /** Of the same rows, those no rule files. */
  uncategorised: number;
  /** Rows refused, each with the reason and the line it came from. */
  refused: Array<{ row: number; reason: string }>;
  /** The positions this leaves behind, at cost. */
  coins: Array<{ coin: string; quantity: number; cost: number }>;
};

/** Thrown to unwind a dry run. Never escapes this module. */
const ROLLBACK = Symbol("crypto dry-run rollback");

/**
 * The custody account, created on first use.
 *
 * `custody` and not `brokerage`: net worth adds a brokerage balance as cash,
 * and a coin's value is already counted as the holding. A custody balance
 * reaches no total at all, which makes the double count structurally impossible
 * rather than a rule somebody has to remember. See `lib/schema.ts`.
 */
async function custodyAccountId(scope: Scope): Promise<string> {
  const sourceKey = `${CRYPTO_SOURCE}-custody`;
  const account = await scope.store.accounts.upsertBySourceKey(sourceKey, {
    name: "bunq crypto", institution: "bunq", kind: "custody", currency: "EUR",
  });
  // The upsert is only here to return the id either way; nothing about a
  // custody account this source owns can change between runs.
  return account.id;
}

/**
 * Every transaction a row could already be represented by.
 *
 * THIS SOURCE'S OWN ACCOUNTS ARE EXCLUDED. You enrich a BANK transaction and
 * you create on your own; feeding its own creations back in would make the
 * second import re-decide the first, and a created debit would then "enrich"
 * itself into a different shape on every run.
 */
function candidates(scope: Scope) {
  /* THE EXCLUSION IS IN THE QUERY AND THE SOURCE ID IS ALL IT TAKES.
     `reports.cryptoCandidates` binds `${CRYPTO_SOURCE}-%` itself — one
     definition of the pattern, in `src/storage/sql.ts`, so the two dialects
     cannot come to match different sets of accounts.

     ITS `.sql` FILES CARRIED A DEFECT UNTIL khipu-private#176, AND THE SHAPE OF IT IS WORTH
     KEEPING: `source_key NOT LIKE ?` is NULL, not true, for an account somebody
     typed in, so such an account's transactions were not candidates and a coin
     bought from one was created as a second debit beside the real one. Both
     dialects were wrong in the same direction and by the same amount, so no
     parity check between them could see it — which is why the fix had to land on
     both files in one change. `or a.source_key is null` is that fix; see
     `src/storage/sqlite/sql/crypto-candidates.sql`. Reconciled against a copy of
     the real database when it landed: no account carried a null `source_key`
     then, so no figure moved and the guard is for the case that has not
     happened yet. */
  return scope.store.reports.cryptoCandidates(CRYPTO_SOURCE);
}

export async function importCryptoTrades(
  scope: Scope,
  trades: CryptoTrade[],
  opts: { dryRun?: boolean } = {},
): Promise<CryptoImportReport> {
  const report: CryptoImportReport = {
    read: trades.length, enriched: 0, created: 0, existing: 0,
    internal: 0, uncategorised: 0, refused: [], coins: [],
  };

  const run = async (tx: Scope) => {
    const accountId = await custodyAccountId(tx);
    const decisions = reconcileCrypto(trades, await candidates(tx));
    const rules = await listRules(tx);
    const guard = await readRuleGuard(tx);

    /* A `for…of` RATHER THAN `forEach`, AND THE CHANGE IS NOT COSMETIC. Every
       write below is a promise now; `forEach` would fire them all and return
       before any had landed, so the transaction would commit around nothing and
       `report.created` would be right while the database was empty. A callback
       that cannot be awaited is the one loop shape this migration could not
       keep. */
    for (const [i, d] of decisions.entries()) {
      if (d.action === "refuse") {
        // +1 so it reads as the row of the file, not an index into an array
        // the reader cannot see.
        report.refused.push({ row: i + 1, reason: d.reason });
        continue;
      }

      const { securityId, quantity, pricePerShare } = d.facts;
      if (d.action === "enrich") {
        /* THREE COLUMNS, AND DELIBERATELY NOT THE AMOUNT. The bank is
           authoritative for what left the account; the export is authoritative
           only for what it bought. Rewriting the amount here would let a
           rounding difference in the export silently restate a real debit.

           `transactions.enrich` IS EXACTLY THOSE THREE AND NOTHING WIDER, which
           is the port making the narrow thing the only writable one.
           `src/domain/transactions.ts` argues it, and also that these are
           precisely the three the generic importer's `IMPORTER_OWNS` refuses to
           touch — with the caveat that there are TWO guards there and either
           alone holds, so the list is not the only thing standing between this
           write and the next bank sync undoing it. That file records which
           combination actually turns the test red. */
        await tx.store.transactions.enrich(d.transactionId, {
          securityId, quantity, pricePerShare,
        });
        report.enriched++;
        continue;
      }

      /* UPSERTED THROUGH THE PORT, WHICH REFRESHES ONLY WHAT AN IMPORTER OWNS.
         The conflict clause this replaced also set `security_id`, `quantity`
         and `price_per_share` from the incoming row, and `IMPORTER_OWNS`
         excludes all three — so a re-import of a row THIS source created would
         leave a corrected quantity frozen under the first export's numbers. The
         `enrich` below closes that: the same three columns, going the same way,
         for the same reason, and only when the upsert reports that it updated
         rather than inserted. */
      /* THE RULES ARE APPLIED HERE BECAUSE THIS PATH NEVER REACHES `ingest`.
         Without it a rule that already named these debits left them
         uncategorised until somebody next edited a rule. */
      const hit = applyRules(rules, {
        description: d.facts.description, counterparty: d.facts.coin, accountId, securityId,
      }, guard);
      const isInternal = hit?.marksInternal ?? false;
      const categoryId = isInternal ? null : (hit?.categoryId ?? null);
      if (isInternal) report.internal++;
      else if (!categoryId) report.uncategorised++;
      const upserted = await tx.store.transactions.upsert({
        accountId,
        date: d.facts.date, amount: d.facts.amount, currency: d.facts.currency,
        description: d.facts.description, counterparty: d.facts.coin,
        externalId: d.externalId, securityId, quantity, pricePerShare,
        categoryId,
        ruleId: hit?.ruleId ?? null,
        /* INTERNAL ONLY IF A RULE SAYS SO. Money genuinely left to buy an
           asset — the same shape as any other purchase of a security. */
        isInternal, internalReason: isInternal ? "rule" : null,
      });
      if (upserted.inserted) {
        report.created++;
      } else {
        await tx.store.transactions.enrich(upserted.transaction.id, {
          securityId, quantity, pricePerShare,
        });
        report.existing++;
      }
    }

    /* THE POSITION IS DERIVED, NEVER ACCUMULATED. Summed from every crypto
       transaction there is, so a re-import cannot double it and a refused row
       cannot leave a position claiming coins nobody bought. Holdings are a
       snapshot everywhere else in this app; they are a snapshot here too. */
    /* WHAT WAS PRICED STAYS PRICED. This delete-and-rewrite loses market
       values exactly as the generic importer's did — a re-import of the same
       export wiped any figure the price feed or the user had put on a coin.
       Captured before the replace, re-applied in the rows handed to it. See
       `../enrichment.ts`. */
    const prior = await priorEnrichment(tx, [accountId]);

    const positions = await tx.store.reports.coinPositions();

    const replacement: NewHolding[] = [];
    for (const p of positions) {
      const coin = p.securityId.slice("coin:".length);
      const carried = carryEnrichment(
        p.quantity, prior.get(enrichmentKey(accountId, null, coin)));
      report.coins.push({ coin, quantity: p.quantity, cost: p.cost });
      replacement.push({
        accountId,
        name: coin,
        /* NO ISIN, and that is the point rather than an omission: a coin has
           none, and putting the namespaced key here would collide with the
           column that means "somebody else guarantees this identifier".
           `assetClass` and `symbolHint` are what `syncSecurities` reads to mint
           `coin:BTC`, and what routes it to the crypto price provider by what
           it IS rather than by the shape of its identifier. */
        isin: null,
        assetClass: "crypto",
        symbolHint: coin,
        // Cost, gross of fees — what actually left the account.
        value: p.cost,
        costBasis: p.cost,
        shares: p.quantity,
        /* UNPRICED UNLESS SOMETHING WAS ALREADY KNOWN. A coin has no price in
           its own transactions, so this row cannot compute one — but the feed
           or the user may have put one on the position it replaces, and that
           is carried at the stored price per coin rather than as a total.
           Absent any, unpriced is stated explicitly: exactly how a security
           with no price history appears, and in the same words. */
        marketValue: carried?.marketValue ?? null,
        marketValueAsOf: carried?.marketValueAsOf ?? undefined,
        marketValueSource: carried?.marketValueSource ?? undefined,
      });
    }

    /* THE DELETE AND THE INSERTS ARE ONE METHOD, and it is called
       UNCONDITIONALLY here where `../importer.ts` calls it conditionally. There,
       an empty file is not the statement "everything has been sold" — most
       statements simply carry no positions. Here the positions are DERIVED from
       the transactions rather than read off a file, so an empty answer genuinely
       means every coin has been sold down to zero, and the depot has to go with
       it. `src/domain/holdings.ts` is why appending is unwritable rather than
       merely discouraged. */
    await tx.store.holdings.replace([accountId], replacement);
  };

  /* THE DRY RUN IS THE REAL RUN, ROLLED BACK — and since khipu-private#146 that is the
     port's unit of work rather than the SQLite driver's. `transact` hands over
     a scope whose store is bound to the open transaction, which on Postgres is
     the whole of what makes the rollback real: a write through the OUTER store
     would land on a different pooled client, commit on its own, and survive.
     `src/domain/store.ts` § transaction carries the argument and names the one
     hazard, which is on SQLite and which ADR-0004 bounds by making it the test
     store. */
  if (!opts.dryRun) {
    await transact(scope, run);
    return report;
  }

  try {
    await transact(scope, async (tx) => { await run(tx); throw ROLLBACK; });
  } catch (e) {
    if (e !== ROLLBACK) throw e;
  }
  return report;
}

/** Coins currently held, for the parts of the app that ask. */
export function cryptoPositions(scope: Scope): Promise<Holding[]> {
  return scope.store.holdings.list({ assetClass: "crypto" });
}
