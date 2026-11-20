import type { StoredRule } from "@/domain/store";
import { ruleMatches } from "@/lib/rules";
import type { AutoRuleConfidence } from "@/lib/preferences";
import { plural } from "@/lib/format";
import type { RuleProposal } from "./tasks";

/* ---------------------------------------------------------------------------
   WHICH OF THE MODEL'S PATTERNS MAY BE WRITTEN BY ITSELF (khipu-private#417, ADR-0031).

   Pure, and the whole of the policy, so it is tested without a model or a
   database. A pattern is written as a Rule only when ALL of these hold; any one
   failing makes it a PROPOSAL, with the reason, and writes nothing:

     1. its confidence is at or above the reader's threshold;
     2. it names a Category that already exists. A Rule never creates one, and the
        bucket the model attached is never read, so the model is never the one
        deciding what counts as fixed, variable or invest;
     3. it matches at least one uncategorised Transaction;
     4. EVERY Transaction it matches is uncategorised. This is the gap-only limit:
        one categorised row in the match, by a Rule or by hand, and the pattern
        would restate a month the reader has already seen, so it is the reader's
        to approve. It is checked against the real rows, never trusted from the
        model's own list of what it covers;
     5. the sign agrees with the Category: money arriving only into an income
        Category, money leaving only out of a spending one. The wrong side moves
        a figure across the cashflow entirely and still looks ordinary.

   "Uncategorised" is the id set the caller passes, the same tail the model was
   shown (non-internal, no Category), so a transfer is not a gap to fill.
--------------------------------------------------------------------------- */

export const CONFIDENCE_RANK: Record<AutoRuleConfidence, number> = { low: 0, medium: 1, high: 2 };

export type PlanTx = {
  id: number; description: string; counterparty: string | null; accountId: string;
  categoryId: string | null; amount: number;
};
export type PlanCategory = { id: string; name: string; bucket: string };

export type PlannedRule = { proposal: RuleProposal; categoryId: string; matchedIds: number[] };
export type PlannedProposal = { proposal: RuleProposal; reason: string };

export function planAutoRules(input: {
  proposals: readonly RuleProposal[];
  categories: readonly PlanCategory[];
  transactions: readonly PlanTx[];
  /** The ids that are uncategorised and eligible: the gap. */
  gap: ReadonlySet<number>;
  threshold: AutoRuleConfidence;
  existingPatterns: ReadonlySet<string>;
}): { write: PlannedRule[]; propose: PlannedProposal[] } {
  const write: PlannedRule[] = [];
  const propose: PlannedProposal[] = [];
  const byName = new Map(input.categories.map((c) => [c.name.toLowerCase(), c]));

  for (const proposal of input.proposals) {
    const hold = (reason: string) => { propose.push({ proposal, reason }); };

    if (CONFIDENCE_RANK[proposal.confidence] < CONFIDENCE_RANK[input.threshold]) {
      hold(`Confidence is ${proposal.confidence}, below the ${input.threshold} the reader asked for.`);
      continue;
    }
    const category = byName.get(proposal.category.trim().toLowerCase());
    if (!category) { hold(`"${proposal.category}" is not an existing category.`); continue; }
    if (input.existingPatterns.has(proposal.pattern.trim().toLowerCase())) {
      continue; // already a Rule: nothing to write and nothing for the reader to decide
    }

    /* A stand-in Rule carries the pattern through the one matcher the sweep uses,
       so "matches" here means exactly what it will mean when it is applied. */
    const probe = { pattern: proposal.pattern.trim(), matchField: "description", accountId: null } as StoredRule;
    const matched = input.transactions.filter((t) => ruleMatches(probe, t));
    const gapped = matched.filter((t) => input.gap.has(t.id));
    if (!gapped.length) { hold("Matches no uncategorised transaction."); continue; }
    if (gapped.length < matched.length) {
      const n = matched.length - gapped.length;
      hold(`Would re-file ${plural(n, "transaction")} already categorised, which only the reader may approve.`);
      continue;
    }
    const income = category.bucket === "income";
    if (gapped.some((t) => (t.amount > 0) !== income)) {
      hold(income ? "Matches money going out, which does not belong in an income category."
                  : "Matches money coming in, which does not belong in a spending category.");
      continue;
    }
    write.push({ proposal, categoryId: category.id, matchedIds: gapped.map((t) => t.id) });
  }
  return { write, propose };
}
