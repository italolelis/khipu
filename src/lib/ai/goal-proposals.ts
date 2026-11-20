import { chatJson, DEFAULT_MODELS } from "./client";
import type { Candidate, NotApplicable } from "@/lib/goals/ladder";
import { fundsForClasses } from "@/lib/goals/example-funds";
import { MAX_EXAMPLE_FUNDS, MIN_PROPOSALS, type WireGoalProposal } from "@/lib/goals/proposals";

/* ---------------------------------------------------------------------------
   The task: choose among computed Goal candidates, in order, and say why.

   THE MODEL IS HANDED A FINISHED TABLE and may not alter it. Its answer names a
   candidate by id, in the order it recommends, with a reason. The schema has no
   field for a figure, a name or a date, and `id` is an enum of the ids it was
   sent, so an invented candidate cannot even be expressed. `lib/goals/proposals`
   is the deterministic check on what comes back; ADR-0013 is the argument.

   PRIVACY (khipu-private#292). What leaves the machine is the candidate table, the kinds ruled
   out and why, three profile fields, and THE ADVICE SNAPSHOT: the very text
   `previewAdvicePrompt` returns and Settings discloses, passed in finished. It is
   not rebuilt or trimmed here, because a second builder is a disclosure that no
   longer says what is sent.

   NO DEBT, BILL OR PROPERTY NAME IS SENT. The snapshot does not carry them (it names
   securities and, in one signal, idle accounts, but not a card, a subscription or a
   property cost), and the screen's own sentences do. So the ladder builds a second
   copy of each sentence that names one (`Candidate.forModel`, `NotApplicable.forModel`)
   under a generic label, a credit card, a loan, a bill, and this is the copy sent.
   Nothing leaves that Insights does not already send.
--------------------------------------------------------------------------- */

export type GoalProfile = { riskTolerance: string; horizonYears: number; dependants: number };

const SYSTEM = `You help someone decide which savings Goals to take up first.

You are given a finished table of candidate Goals, already sized by software from their own
spending, surplus and country's rules, plus a short profile. Choose which candidates are
worth taking up, put them in the order to do them, and give one short reason for each.

Rules:
- Refer to candidates only by their id. Do not change, restate, round or invent any figure,
  name or date. You do no arithmetic.
- If an emergency-fund candidate is in the table it is first, always, whatever their risk
  tolerance: an appetite for risk is not a buffer. Say why in plain words.
- Propose at least three candidates when the table has three or more, and every candidate
  when it has fewer. Rank high-interest debt before idle cash, tax-advantaged space and
  long-horizon saving; software refuses a set that does not.
- You also get a snapshot of their whole financial picture, and the kinds software ruled out
  with the reason. Use the snapshot to judge fit and to write the reason. Never suggest a
  kind that was ruled out. Never take a figure from the snapshot into a reason as a target.
- A reason is one or two plain sentences tied to the candidate's own basis and the profile.
  No lecture, no warnings about the future, no product or provider recommendations (the example
  funds below are the one allowed exception, and only by id).
- Propose nothing the table does not contain.
- The idle-cash candidate may come with a plan (shares, bonds, cash, in percent) and a list of
  example funds. You may attach example funds to that proposal by id, only from that list, as
  "exampleFunds". They are examples for the reader to consider, not instructions or advice.
  Never name any other fund, stock, coin or company anywhere in a reason, and never write a
  ticker or an ISIN: software refuses a reason that does. Do not state or change the split.`;

/** `minItems` is the nudge; `checkGoalProposals` is the guarantee, since providers vary in honouring it. */
export function goalSchema(ids: string[], fundIds: string[] = []) {
  return {
    name: "goal_proposals",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["proposals"],
      properties: {
        proposals: {
          type: "array",
          description: "In the order to take them up",
          ...(ids.length > 0 ? { minItems: Math.min(MIN_PROPOSALS, ids.length) } : {}),
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "reason"],
            properties: {
              id: { type: "string", enum: ids },
              reason: { type: "string", description: "One or two plain sentences" },
              ...(fundIds.length > 0 ? {
                exampleFunds: {
                  type: "array", maxItems: MAX_EXAMPLE_FUNDS,
                  description: "Idle-cash only: example funds from the list, by id",
                  items: { type: "string", enum: fundIds },
                },
              } : {}),
            },
          },
        },
      },
    },
  };
}

/** The user message: the table as finished text, then the profile. */
export function goalPrompt(
  candidates: readonly Candidate[], profile: GoalProfile,
  notApplicable: readonly NotApplicable[] = [], snapshot = "",
): string {
  return [
    "Candidate Goals, in the order software ranked them:",
    ...candidates.map((c) => [
      `- id: ${c.id} | ${c.forModel?.name ?? c.name} | ${c.kind} | target ${c.target} ${c.currency}${c.by ? ` by ${c.by}` : ""}`,
      ...(c.forModel?.basis ?? c.basis).map((b) => `    rests on: ${b}`),
      /* THE PLAN'S CLASSES AND PERCENTAGES, AND THE LIST, NEVER THE READER'S ACCOUNT OR
         HOLDINGS: the destination and the funds they hold are named by them and the
         snapshot does not carry them. Percentages are echoed, never changed. */
      ...(c.plan ? [
        `    plan: ${c.plan.split.map((s) => `${s.percent}% ${s.cls}`).join(", ")} (computed; do not restate)`,
        "    example funds you may attach by id:",
        ...fundsForClasses(c.plan.classes).map((f) => `      ${f.id} | ${f.name} | ${f.assetClass}`),
      ] : []),
    ].join("\n")),
    "",
    "Profile:",
    `- risk tolerance: ${profile.riskTolerance}`,
    `- investment horizon: ${profile.horizonYears} years`,
    `- people depending on their income: ${profile.dependants}`,
    "",
    "Ruled out by software (do not suggest these):",
    ...(notApplicable.length > 0 ? notApplicable.map((n) => `- ${n.kind}: ${n.forModel ?? n.reason}`) : ["- none"]),
    ...(snapshot ? ["", "Their financial snapshot, as Khipu's advice sees it:", snapshot] : []),
  ].join("\n");
}

export async function proposeGoals(opts: {
  apiKey: string;
  models?: string[];
  candidates: readonly Candidate[];
  profile: GoalProfile;
  notApplicable?: readonly NotApplicable[];
  /** `previewAdvicePrompt`'s text, unaltered. */
  snapshot?: string;
}) {
  const models = opts.models?.length ? opts.models : DEFAULT_MODELS.advise;
  const r = await chatJson<{ proposals: WireGoalProposal[] }>({
    apiKey: opts.apiKey, models, system: SYSTEM,
    user: goalPrompt(opts.candidates, opts.profile, opts.notApplicable, opts.snapshot),
    schema: goalSchema(
      opts.candidates.map((c) => c.id),
      [...new Set(opts.candidates.flatMap((c) => (c.plan ? fundsForClasses(c.plan.classes).map((f) => f.id) : [])))],
    ),
    temperature: 0, maxTokens: 3000,
  });
  return {
    data: { proposals: r.data.proposals ?? [] },
    model: r.model, promptTokens: r.promptTokens,
    completionTokens: r.completionTokens, costUsd: r.costUsd,
  };
}
