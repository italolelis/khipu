import { ADAPTERS } from "@/lib/sources/registry";
import { applyRules, readRuleGuard } from "@/lib/rules";
import { refile } from "@/lib/refile";
import { transact, type Scope } from "@/lib/scope";
import { netTransfers } from "@/lib/transfers";
import type { InternalReason } from "@/domain/transactions";

/* ---------------------------------------------------------------------------
   THE ONE-OFF UPGRADE OF EVERY INTERNAL FLAG THAT HAS NO AUTHOR (ADR-0026).

   Migration 000017 added `transactions.internal_reason`, and left every row that
   was already internal with a NULL reason: nobody had recorded who said so. Three
   things go wrong if that is left to the next re-import. A flag a person set by hand
   is cleared by it (the importer cannot tell it from its own). A pair the old rules
   made wrongly stays netted, because netting only ever added. And two people with
   identical data see different income and spending depending on whether they have
   re-imported yet. This runs once, as SYSTEM, and settles all three:

     1. ATTRIBUTE HAND-SET FLAGS. A NULL-reason internal row becomes `manual` when
        `api_audit` shows it as the target of an `updateTransaction`, OR when it carries
        `manual_category` with no Category. The second is the mark the hand flag leaves
        on the row itself: `updateTransaction` sets `manual_category` on every write,
        and every other writer of that column (review, bulk re-file, the model's
        proposals) sets a Category with it. The audit log alone was not enough. It
        began long after people started flagging, so on a real history it proved
        about a fifth of the hand-set transfers, and the upgrade cleared the rest:
        transfers between a reader's own accounts, and the forwarded salary from an
        account not yet imported, came back as income and spending. A hand-filed
        row WITH a Category is left to the steps below, since its flag may be an old
        pair's rather than the person's.
     2. ATTRIBUTE WHAT AN ADAPTER OR A RULE WOULD FLAG TODAY, from the stored row and
        with no re-import. The adapter's own structure outranks a Rule, as at import.
        One structural flag cannot be read off a single row: the importer flags a leg
        whose counterparty IBAN is one of the reader's own, and the IBAN is not
        stored. Its trace is the MIRROR: two legacy-internal legs at one institution,
        on one day, for opposite amounts in two accounts. That is a bank moving money
        between the reader's own accounts (a bunq round-up into savings, a top-up of
        a sub-account), and both legs get `adapter`, which is what the importer wrote
        for them. Without it the upgrade cleared both legs of every such move and each
        one counted as income on one side and spending on the other; the surplus was
        unchanged, so nothing on screen showed it.
     3. CLEAR THE REST. A NULL-reason row with neither is unflagged: it is
        indistinguishable from an old wrong pair, and an old wrong pair is the case that
        matters. If it was really hand-set and step 1 could not tell, it reappears as
        income or spending, visible, and flagging it again records `manual`.
     4. REBUILD NETTING (`netTransfers`, ADR-0029) AND RE-RUN THE RULES ONCE (ADR-0025's
        upgrade consequence: the rules changed what they may file, and a cleared row
        comes back with no category).

   IT IS ONE-OFF SAFE BY CONSTRUCTION, NOT BY A MARKER. After it runs no row is
   internal without a reason (every writer names one now), so a second run finds
   nothing to attribute or clear, the rebuild is idempotent, and the rule sweep moves
   nothing — the second run returns four zeros and writes no audit row. A marker would
   be a second source of truth that a restore from backup could leave saying "done"
   over a database that is not.

   COUNTS ONLY, NEVER AMOUNTS: what this returns is printed by a script and quoted in
   release notes.
--------------------------------------------------------------------------- */

export type InternalFlagUpgrade = {
  /** Rows given an author in steps 1 and 2. */
  attributed: number;
  /** Rows unflagged: step 3, and the `netting`/`own_name` flags the rebuild found stale. */
  cleared: number;
  /** Pairs written and own-name legs flagged by the rebuild. */
  renetted: number;
  /** Rows the rule sweep, and the netting around it, moved. */
  recategorised: number;
};

const ADAPTERS_BY_ID = new Map(ADAPTERS.map((a) => [a.id, a]));

/** `transaction:<id>` is the target `updateTransaction` writes to the audit log. */
function transactionIdOf(target: string): number | null {
  const m = /^transaction:(\d+)$/.exec(target);
  return m ? Number(m[1]) : null;
}

export async function rebuildInternalFlagsOf(scope: Scope): Promise<InternalFlagUpgrade> {
  return transact(scope, async (tx) => {
    const touchedByHand = new Set(
      (await tx.store.audit.targetsOf("updateTransaction"))
        .map(transactionIdOf).filter((id): id is number => id !== null),
    );
    const accounts = new Map((await tx.store.accounts.list()).map((a) => [a.id, a]));
    const rules = await tx.store.rules.list();
    const guard = await readRuleGuard(tx);

    const rows = await tx.store.transactions.list();
    const legacy = rows.filter((t) => t.isInternal && t.internalReason === null);
    const cents = (n: number) => Math.round(n * 100);
    const institutionOf = (t: (typeof rows)[number]) => accounts.get(t.accountId)?.institution ?? "";
    /** institution|date|cents → the accounts holding a legacy-internal leg like that. */
    const legsAt = new Map<string, Set<string>>();
    for (const t of legacy) {
      const k = `${institutionOf(t)}|${t.date}|${cents(t.amount)}`;
      (legsAt.get(k) ?? legsAt.set(k, new Set()).get(k)!).add(t.accountId);
    }
    const mirrored = (t: (typeof rows)[number]) =>
      [...(legsAt.get(`${institutionOf(t)}|${t.date}|${-cents(t.amount)}`) ?? [])]
        .some((a) => a !== t.accountId);

    let attributed = 0, cleared = 0;
    for (const t of legacy) {
      const institution = institutionOf(t);
      let reason: InternalReason | null = null;
      if (touchedByHand.has(t.id) || (t.manualCategory && t.categoryId === null)) {
        reason = "manual";
      } else if (
        /* A SHARE MOVEMENT IS THE BROKER'S OWN BOOKKEEPING: the adapters that read one
           (Degiro, Kraken, Trade Republic) flag it internal, and `movement` is a fact
           they wrote, not one anything else can. Beside it, the adapter's own text test. */
        t.movement !== null
        || (ADAPTERS_BY_ID.get(institution)?.flagsInternal?.({
          description: t.description, counterparty: t.counterparty,
        }) ?? false)
        || (t.amount !== 0 && mirrored(t))
      ) {
        reason = "adapter";
      } else if (
        applyRules(rules, {
          description: t.description, counterparty: t.counterparty, accountId: t.accountId,
          securityId: t.securityId, movement: t.movement,
        }, guard)?.marksInternal
      ) {
        reason = "rule";
      }

      if (reason) {
        await tx.store.transactions.reclassify(t.id, { isInternal: true, internalReason: reason });
        attributed++;
      } else {
        await tx.store.transactions.reclassify(t.id, { isInternal: false });
        cleared++;
      }
    }

    const net = await netTransfers(tx);
    const recategorised = await refile(tx);
    return {
      attributed, cleared: cleared + net.cleared,
      renetted: net.changed + net.ownName, recategorised,
    };
  });
}
