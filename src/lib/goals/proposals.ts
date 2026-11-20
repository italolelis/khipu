import { createHash } from "node:crypto";
import { exampleFundById, foreignInstrument, fundsForClasses, type ExampleFund } from "./example-funds";
import type { IdlePlan } from "./idle-plan";
import type { Candidate, CandidateKind } from "./ladder";

/* ---------------------------------------------------------------------------
   THE VALIDATOR FOR GOALS A MODEL PROPOSED (khipu-private#288, ADR-0013).

   PURE: no Scope, no model, no clock. It takes the ladder's finished candidates
   and what came back, and returns what may be shown. Written in the style of
   `lib/ai/validate.ts` § "Structure the model proposed": the schema narrows what
   the model can say, and this is the last word on what the reader sees.

   THE MODEL CHOOSES, ORDERS AND EXPLAINS. IT NEVER SIZES. The wire shape carries
   a candidate id and a reason, so no figure can be expressed in it. Every
   figure on a proposal that leaves here is COPIED FROM THE CANDIDATE, never read
   from the model's reply. The one defensive check — an echoed `target` that
   differs from the candidate's drops the proposal — is for the day a schema
   change lets a figure through, and for a model that volunteers one anyway.

   EXAMPLE FUNDS ARE PICKED FROM A LIST, NEVER NAMED (khipu-private#301). The idle-cash proposal may
   carry `exampleFunds`, ids from `example-funds.ts`; an id that is not on the list, or
   whose class is not in the candidate's computed plan, is dropped, and what the reader
   sees is the list's own entry (name, ISIN), never the model's words. A REASON THAT
   NAMES AN INSTRUMENT OFF THE LIST (a ticker-like or ISIN-like token) DROPS ITS
   PROPOSAL, like an invented figure does: the reason is the model's prose and is not
   edited. `foreignInstrument` is conservative on purpose and its limit is stated there.

   THE EMERGENCY FUND IS FIRST OR THE SET IS REJECTED. Capacity is not
   tolerance: a reader with an aggressive appetite and no buffer still builds the
   buffer first. A set that omits it or ranks it second is rejected with a stated
   reason, NOT reordered. Reordering silently would put Khipu's judgement in the
   model's mouth: the reader would see a reason written to justify a different
   order. The rejection is the model's mistake made visible, and the reader can
   ask again.

   THE SAME HOLDS FOR THE REST OF THE ORDER OF OPERATIONS (khipu-private#292, ADR-0013): high-
   interest debt comes before idle cash, tax space and long-horizon saving. Paying
   down a rate above what savings can be expected to earn is the one move that is
   a certain return, and a set that invests first and mentions the debt later
   states the opposite. Same remedy: a stated reason, no reorder.

   AT LEAST THREE, WHERE THREE APPLY. `min(3, candidates)` proposals, or the set is
   refused. The response schema asks for the same count (`minItems`), but a provider
   may ignore a schema keyword, so the validator is the guarantee and the schema the
   nudge. A thinner list is never padded: when fewer than three candidates exist, the
   reader is told why each other kind does not apply (`NotApplicable`).
--------------------------------------------------------------------------- */

/** What the schema lets a model say about one candidate. `target` is never asked for. */
export type WireGoalProposal = {
  id: string;
  reason: string;
  /** Ids from the allowlist, idle-cash only. Anything else is dropped. */
  exampleFunds?: string[];
  /** Not in the schema. If a reply carries one anyway, it must equal the candidate's. */
  target?: number;
};

/** A proposal as the reader sees it: the candidate's own figures plus the model's reason. */
export type GoalProposal = Pick<Candidate, "id" | "kind" | "name" | "target" | "by" | "currency" | "basis"> & {
  reason: string;
  /** The candidate's computed plan, copied (idle cash only). */
  plan?: IdlePlan;
  /** Entries copied from the allowlist, never the model's text. Shown as examples. */
  exampleFunds?: ExampleFund[];
};

/** The most examples one proposal carries; a longer list reads as a recommendation. */
export const MAX_EXAMPLE_FUNDS = 4;

export type CheckedGoalProposals = {
  /** In the order the model gave, every figure the candidate's. Empty when `rejected`. */
  proposals: GoalProposal[];
  /** One sentence per proposal removed, so a thin result can be explained. */
  dropped: string[];
  /** Why the whole set was refused, or null. */
  rejected: string | null;
};

/** Said by `acceptGoalSuggestion` and, beside the disabled buttons, by the screen. */
export const EMERGENCY_FIRST_REASON =
  "Add the emergency fund first: your buffer is not met yet. You can still create any goal by hand.";

/** The fewest proposals a set may hold when that many candidates exist. */
export const MIN_PROPOSALS = 3;

/** Kinds that must not be proposed ahead of a high-interest-debt candidate. */
const AFTER_DEBT = new Set<CandidateKind>(["idle-cash", "tax-advantaged", "long-horizon"]);

const EPS = 0.005;
const norm = (s: string) => s.trim().toLowerCase();
const round = (n: number) => Math.round(n * 100) / 100;

export function checkGoalProposals(
  candidates: readonly Candidate[],
  existing: ReadonlyArray<{ name: string }>,
  wire: readonly WireGoalProposal[],
): CheckedGoalProposals {
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const have = new Set(existing.map((g) => norm(g.name)));
  const seen = new Set<string>();
  const proposals: GoalProposal[] = [];
  const dropped: string[] = [];

  for (const w of wire) {
    const c = byId.get(w.id);
    if (!c) { dropped.push(`"${w.id}" is not a candidate Khipu computed.`); continue; }
    if (seen.has(c.id)) { dropped.push(`${c.name} was proposed twice; the second is left out.`); continue; }
    /* Name-based dedupe is a limitation (see `ladder.ts`) and never applies to the
       emergency fund: only a met buffer removes that candidate. */
    if (c.kind !== "emergency" && have.has(norm(c.name))) { dropped.push(`${c.name} is already one of your Goals.`); continue; }
    if (w.target !== undefined && Math.abs(w.target - c.target) > EPS) {
      dropped.push(`${c.name} was proposed with a figure Khipu did not compute.`);
      continue;
    }
    const stray = foreignInstrument(w.reason);
    if (stray) {
      dropped.push(`${c.name} was left out: its reason named "${stray}", which is not a fund Khipu lists as an example.`);
      continue;
    }
    /* Only for idle cash with a plan, only ids on the list, only classes in the plan. */
    const allowed = c.kind === "idle-cash" && c.plan ? new Set(fundsForClasses(c.plan.classes).map((f) => f.id)) : new Set<string>();
    const funds: ExampleFund[] = [];
    for (const id of new Set(w.exampleFunds ?? [])) {
      const f = allowed.has(id) ? exampleFundById(id) : undefined;
      if (f && funds.length < MAX_EXAMPLE_FUNDS) funds.push(f);
      else if (!f) dropped.push(`An example fund Khipu does not list ("${id}") was left out of ${c.name}.`);
    }
    seen.add(c.id);
    proposals.push({
      id: c.id, kind: c.kind, name: c.name, target: c.target,
      ...(c.by !== undefined ? { by: c.by } : {}), currency: c.currency, basis: c.basis,
      reason: w.reason.trim(),
      ...(c.plan ? { plan: c.plan } : {}),
      ...(funds.length > 0 ? { exampleFunds: funds } : {}),
    });
  }

  /* After the drops, so an emergency proposal removed for a bad figure rejects the
     set too: the buffer is either proposed first and sound, or not at all. */
  const emergency = candidates.find((c) => c.kind === "emergency");
  if (emergency && proposals[0]?.id !== emergency.id) {
    return {
      proposals: [], dropped,
      rejected: `The emergency fund is missing ${round(emergency.target)} ${emergency.currency} and must be proposed ` +
        `first, and this set did not. It was refused rather than reordered; ask again.`,
    };
  }

  /* Debt before cash, tax space and the long horizon. A debt candidate that is
     missing from the set counts as "not before": omitting it is the same mistake
     as ranking it last. */
  const debts = candidates.filter((c) => c.kind === "high-interest-debt");
  if (debts.length > 0) {
    const placed = new Set<string>();
    for (const p of proposals) {
      if (AFTER_DEBT.has(p.kind)) {
        const missing = debts.find((d) => !placed.has(d.id));
        if (missing) {
          return {
            proposals: [], dropped,
            rejected: `${missing.name} costs more in interest than saving is expected to earn and must come before ` +
              `${p.name}, and this set did not. It was refused rather than reordered; ask again.`,
          };
        }
      }
      placed.add(p.id);
    }
  }

  const required = Math.min(MIN_PROPOSALS, candidates.length);
  if (proposals.length < required) {
    return {
      proposals: [], dropped,
      rejected: `${required} suggestion${required === 1 ? " was" : "s were"} expected and ${proposals.length} survived ` +
        `Khipu's checks. The set was refused rather than padded; ask again.`,
    };
  }
  return { proposals, dropped, rejected: null };
}

/**
 * A fingerprint of what the proposals rest on, so unchanged inputs are never
 * re-billed and moved ones mark the stored result stale.
 *
 * THE EXACT TARGET AND THE DATE ARE HASHED, because accepting a proposal creates
 * a Goal with the CURRENT candidate's figure and date (`acceptGoalSuggestion`),
 * so "stale" must mean that what the reader is shown is no longer what a click
 * would create. A candidate's `by` is today plus a fixed span, so a stored set
 * goes stale overnight; that is the honest answer, since the click would date
 * the Goal differently tomorrow. An earlier version rounded to the whole unit
 * and dropped the date, and called a set fresh whose figure had moved.
 */
export function ladderHash(
  candidates: readonly Candidate[],
  profile: { riskTolerance: string; horizonYears: number; dependants: number },
  /** The advice snapshot's own input hash (`adviceInputsHash`): what the model also read. */
  snapshotHash: string,
): string {
  const shape = JSON.stringify({
    s: snapshotHash,
    c: candidates.map((c) => [c.id, c.kind, c.name, round(c.target), c.by ?? null, c.currency, c.plan?.summary ?? null, c.plan?.concentration ?? null]),
    p: [profile.riskTolerance, profile.horizonYears, profile.dependants],
  });
  return createHash("sha256").update(shape).digest("hex").slice(0, 16);
}
