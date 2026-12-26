import {
  bucketsAgree, canTakeChildren, findByName, isLeaf, slugOf, type Nestable
} from "@/lib/category-tree";
import { plural } from "@/lib/format";
import type { RuleProposal } from "./tasks";
import { checkPattern, patternMatcher } from "@/lib/rules";
import type { Finding } from "./advice";

/* ---------------------------------------------------------------------------
   Deterministic validators — used INSTEAD of an LLM judge.

   The obvious design here is a second model that reviews the first model's
   output. I think that is the wrong call, because almost everything a judge
   would check is decidable in code:

     "does this regex over-match?"      → run it and count. Exact.
     "does this advice cite real data?" → string-match against the snapshot. Exact.
     "is the bucket valid?"             → the JSON schema already guarantees it.

   A code validator is free, instant, and cannot itself hallucinate. An LLM
   judge adds latency, cost, and a second thing that can be confidently wrong
   about a question with a provable answer.

   Reserve model-on-model review for genuinely subjective questions — "is this
   advice actually useful?" — which is what the multi-lens synthesis does.
--------------------------------------------------------------------------- */

export type Verdict = { ok: boolean; severity: "block" | "warn"; reason: string };

/** Fraction of all descriptions a pattern may match before it looks too broad. */
const OVER_MATCH_LIMIT = 0.25;

/**
 * Check a proposed rule against the real corpus before it is offered.
 * `blocked` proposals are not shown; `warn` ones are shown but unchecked.
 */
export function validateProposal(
  p: RuleProposal,
  corpus: string[],
): Verdict {
  if (!p.pattern.trim()) return { ok: false, severity: "block", reason: "Empty pattern." };

  /* THE EDITOR'S OWN CHECK, so a model cannot get past here a pattern the reader
     would be refused (a catastrophic one runs below, over the whole corpus). */
  const safe = checkPattern(p.pattern);
  if (!safe.ok) return { ok: false, severity: "block", reason: safe.reason };

  const match = patternMatcher(p.pattern);
  const hits = corpus.filter(match).length;

  if (hits === 0) {
    return { ok: false, severity: "block", reason: "Matches nothing — the pattern is wrong." };
  }
  const share = hits / Math.max(corpus.length, 1);
  if (share > OVER_MATCH_LIMIT) {
    return {
      ok: false, severity: "warn",
      reason: `Matches ${hits} of ${corpus.length} transactions (${Math.round(share * 100)}%) — ` +
              `too broad, it would swallow unrelated merchants.`,
    };
  }
  // A single stray character is almost always a truncation mistake.
  const bare = p.pattern.replace(/^\/|\/[a-z]*$/g, "");
  if (bare.length < 3) {
    return { ok: false, severity: "warn", reason: `"${bare}" is too short to be specific.` };
  }
  return { ok: true, severity: "warn", reason: `Matches ${plural(hits, "transaction")}.` };
}

/**
 * Portfolio findings: a review is nothing but numbers, and an invented
 * allocation percentage reads exactly like a measured one.
 *
 * THE ADVICE PATH DOES NOT USE THIS, and the reason is that its actions do not
 * cite figures — `AdviceAction.signals` names the deterministic findings it
 * rests on, so the check that matters there is that those ids are real. See
 * `advice.ts` § groundAdvice. There used to be a `validateAction` beside this
 * for the next-best-action surface; that surface was dead code and went with
 * it, so this pair is now one function and one honest caller.
 */
export function validateFinding(f: Finding, snapshot: string): Verdict {
  return citationsTraceTo(f.basedOn, snapshot);
}

function citationsTraceTo(basedOn: string[], snapshot: string): Verdict {
  if (!basedOn.length) {
    return { ok: false, severity: "warn", reason: "Cites no figures." };
  }
  const hay = snapshot.toLowerCase().replace(/[,\s]+/g, " ");
  const unfounded = basedOn.filter((b) => {
    // Compare on digits — wording will differ, the numbers should not.
    const nums = b.match(/\d[\d.]*/g) ?? [];
    if (!nums.length) return false; // qualitative citation, nothing to verify
    return !nums.some((n) => hay.includes(n.replace(/\.$/, "")));
  });
  if (unfounded.length) {
    return {
      ok: false, severity: "warn",
      reason: `Cites figures not present in the data: ${unfounded.join("; ").slice(0, 140)}`,
    };
  }
  return { ok: true, severity: "warn", reason: "All cited figures trace to the snapshot." };
}

/* ---------------------------------------------------------------------------
   Structure the model proposed, checked before the reader is ever shown it.

   WHAT AGENTS.md § Non-negotiables ACTUALLY FORBIDS, since this is the file
   that has to hold the line. Not "categories" — ASSIGNMENT. A Category the
   model puts on a Transaction makes an aggregate nobody can reproduce or audit.
   Structure is a different act: a Subcategory under an existing Parent
   category, or a new Parent category with the existing Categories that would
   move under it, assigns nothing. No Transaction changes Category. The one
   thing a grouping CAN change is a Bucket, because a Subcategory inherits its
   parent's, and that would restate what past Transactions count as: the savings
   rate and the emergency runway moving backwards through every month, silently,
   on a proposal somebody ticked to tidy up a list.

   SO THAT IS THE WHOLE OF WHAT THIS REFUSES. A proposal that cannot change a
   Bucket cannot restate a month, which is what makes accepting one safe. The
   check is `bucketsAgree` over the Buckets the named Categories ALREADY have.

   AND THE MODEL IS NEVER ASKED FOR A BUCKET. There is no bucket field in the
   schema it answers, so there is none to validate here. A new Parent category's
   Bucket is DERIVED from the children it names, which is why a new parent
   naming no existing Category is dropped rather than given a default: a
   model-chosen bucket written against real history is precisely the hole
   `upsertCategoryByName` was built to close.

   DROPPED, NOT REPAIRED — the pattern `validateBudgetPlan` above already sets.
   Trimming the offending child out of a grouping and offering the remainder
   would put a proposal in front of the reader that the model never made, and a
   trimmed grouping can pass a bucket check the original failed.

   WHAT THE READER KEEPS. Re-parenting ACROSS Buckets is still theirs to do, on
   the categories screen, where `reparentImpact` names every Category that moves
   and every Transaction that re-buckets before anything is written. It is the
   model that is constrained here, because the reader can see what they are
   agreeing to and audit it afterwards.
--------------------------------------------------------------------------- */

/**
 * What this needs of a Category: the tree's own shape, plus how much history
 * hangs off it, so the preview can say what a move touches.
 */
export type StructureRow = Nestable & { transactions?: number };

export type CheckedStructure = {
  /** `id: null` means no such Category exists yet and it would be created. */
  parent: { name: string; id: string | null };
  /** The Bucket every Category here ALREADY shares. Derived, never proposed. */
  bucket: string;
  /** Categories that exist and would become Subcategories of the parent. */
  moving: Array<{ id: string; name: string; transactions: number }>;
  /** Names with no Category behind them, which would be created empty. */
  creating: string[];
  confidence: "high" | "medium" | "low";
  reasoning: string;
  /** Non-blocking notes: the proposal is still offered, with these beside it. */
  flags: string[];
};

/**
 * The repository's slug rule again, and it is deliberately a copy.
 *
 * `category-tree.ts` keeps its own private one and is shared read-only across
 * the worktrees building this feature. The rule is one line and identical in
 * `categories.ts` and `app/ai/actions.ts`; what matters is that all four agree,
 * and the test that proves this one does is the pair of spellings of
 * "Eating out" that have to resolve to a single parent.
 */

/** "A", "A and B", "A, B and C" — these sentences are read, not parsed. */
const list = (xs: string[]): string =>
  xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

export function validateStructure(
  proposals: Array<{
    parent: string;
    children: string[];
    confidence: "high" | "medium" | "low";
    reasoning: string;
  }>,
  rows: StructureRow[],
): { checked: CheckedStructure[]; flags: string[] } {
  const checked: CheckedStructure[] = [];
  const flags: string[] = [];
  const seen = new Set<string>();
  /* WHAT THE PROPOSALS ALREADY OFFERED WOULD DO TO EACH OTHER, which is a check
     that only exists because they are accepted as a BATCH. Each of these is
     legal on its own and a rollback together:

       two parents claiming the same child — the second `setParent` silently
       wins, or, for a name that does not exist yet, the second
       `createCategory` throws on the clash;
       a parent that an earlier proposal is filing under something else — it
       would be a Subcategory with children, which is two levels;
       a child that an earlier proposal is giving children to — the same shape
       from the other end.

     One `db.transaction` covers the whole batch, so any of them loses every
     grouping the reader ticked, not just the bad one. Dropped at the offer
     instead, first claim standing, with a sentence saying so. */
  const asParent = new Set<string>();
  const asChild = new Set<string>();

  for (const p of proposals) {
    const parentName = (p.parent ?? "").trim();
    /* De-duplicated on the SLUG, because separate batches converge on the same
       grouping under two spellings, and the second would then be applied over
       the first — a second `setParent` across rows that already moved. */
    const names = [...new Map(
      (p.children ?? []).map((c) => (c ?? "").trim()).filter(Boolean).map((c) => [slugOf(c), c]),
    ).values()];

    if (!parentName || !names.length) {
      flags.push("A proposal arrived with no parent or no subcategories, and was dropped.");
      continue;
    }
    if (seen.has(slugOf(parentName))) continue;
    seen.add(slugOf(parentName));

    if (names.some((n) => slugOf(n) === slugOf(parentName))) {
      flags.push(`${parentName} was proposed as a subcategory of itself, so it was dropped.`);
      continue;
    }

    if (asChild.has(slugOf(parentName))) {
      flags.push(
        `${parentName} is already being filed under another parent by an earlier proposal, ` +
        `so it cannot take subcategories of its own as well. Dropped.`,
      );
      continue;
    }
    const taken = names.filter((n) => asChild.has(slugOf(n)) || asParent.has(slugOf(n)));
    if (taken.length) {
      flags.push(
        `${list(taken)} ${taken.length === 1 ? "is" : "are"} already spoken for by an earlier ` +
        `proposal, and a category has only one place in the tree. ${parentName} was dropped.`,
      );
      continue;
    }

    /* `findByName` is null for a name that is absent AND for one that is
       ambiguous. Ambiguity cannot arise from these rows — `categories` is
       unique on (user, slug) — so null here means "does not exist yet", which
       is a legitimate answer for a parent and for a child. */
    const parentRow = findByName(rows, parentName);

    if (parentRow && !canTakeChildren(rows, parentRow.id)) {
      flags.push(
        `${parentRow.name} is already a subcategory, and categories nest one level deep, ` +
        `so that grouping was dropped.`,
      );
      continue;
    }

    const resolved = names.map((name) => ({ name, row: findByName(rows, name) }));
    const existing = resolved.filter(
      (r): r is { name: string; row: StructureRow } => r.row !== null,
    );

    const alreadyParent = existing.filter((c) => !isLeaf(rows, c.row.id));
    if (alreadyParent.length) {
      flags.push(
        `${alreadyParent.map((c) => c.row.name).join(", ")} already has subcategories of its own, ` +
        `so ${parentName} was dropped rather than nesting two levels deep.`,
      );
      continue;
    }

    /* THE CONSTRAINT, and it takes BUCKETS rather than ids because some of the
       children may not exist yet — the ones that do not are the ones that
       inherit, so they cannot disagree with anything. */
    const buckets = [
      ...(parentRow ? [parentRow.bucket] : []),
      ...existing.map((c) => c.row.bucket),
    ];
    if (!bucketsAgree(buckets)) {
      flags.push(buckets.length === 0
        ? `${parentName} would be a new parent over categories that do not exist yet, so there ` +
          `is no bucket to inherit — and one the model chose could re-state past months. ` +
          `Create it yourself and the categories screen will show what moves.`
        : `${parentName} would group ${[...new Set(buckets)].join(" and ")} spending under one ` +
          `parent. A subcategory takes its parent's bucket, so that would change what past ` +
          `transactions count as. Dropped.`);
      continue;
    }
    const bucket = buckets[0]!;

    const moving = existing.filter((c) => !parentRow || c.row.parentId !== parentRow.id);
    const creating = resolved.filter((r) => r.row === null).map((r) => r.name);

    if (!moving.length && !creating.length) {
      flags.push(
        `${parentName} is already the shape it was proposed as, so there is nothing to accept.`,
      );
      continue;
    }

    /* A child being taken off ANOTHER parent is legal — its bucket already
       agrees, so no month restates — but it is not what a reader skimming
       "new parent" would take themselves to have agreed to. */
    const notes = moving
      .filter((c) => c.row.parentId !== null)
      .map((c) => {
        const from = rows.find((r) => r.id === c.row.parentId);
        return `${c.row.name} is currently under ${from?.name ?? "another category"} and would move.`;
      });

    checked.push({
      parent: { name: parentRow?.name ?? parentName, id: parentRow?.id ?? null },
      bucket,
      moving: moving.map((c) => ({
        id: c.row.id, name: c.row.name, transactions: c.row.transactions ?? 0,
      })),
      creating,
      confidence: p.confidence,
      reasoning: p.reasoning,
      flags: notes,
    });
    asParent.add(slugOf(parentName));
    for (const n of names) asChild.add(slugOf(n));
  }

  return { checked, flags };
}
