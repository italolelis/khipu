import type { RouteComparison } from "@/domain/aggregator";
import type { ConnectionState } from "@/domain/connections";
import type { ComparisonVerdict } from "./comparison";

/* ---------------------------------------------------------------------------
   THE FIVE CONDITIONS FOR MOVING bunq OFF ITS API (#86, spec #73 § bunq comparison
   and switch, ADR-0016). PURE: the Service reads the stores and hands the facts in,
   so the screen, the refusal and a test all read one answer, and the client is never
   asked whether the switch may happen.

   EACH CONDITION IS A STATE WITH A SENTENCE, because the reader is shown all five
   beside the switch and "why not yet" is the useful half. A condition is `met` or it
   is not; there is no third state, because a switch offered on an unproven condition
   is the failure this whole design exists to prevent.

   WHERE EACH ONE COMES FROM, and why that and not a stored flag:

     1 connect      DERIVED from the bank connection's own row: the Connection is
                    connected, its Consent is active, it has synced, it reported what it
                    sends, and it covers an account. Nothing new is stored: the fact is
                    already the state of the rows that would carry the data.
     2 comparison   DERIVED from the comparison lines (`verdict`, #85).
     3 internal     DERIVED from the comparison lines too (`apiInternal` against
                    `aggregatorInternal`, filled by `compareBank` with the importer's own
                    `classifyRow`), because the question is about the bank connection's
                    rows, which are never filed during the trial, so no stored flag exists
                    to read. Needs one internal transfer to have been compared: a reader
                    with none has shown nothing, and "nothing was lost" over zero
                    examples would be a pass nobody checked.
     4 rate limit   RECORDED, because a refusal leaves no row: the job ends and the next
                    sync overwrites the Connection's detail. One timestamp, the last
                    refusal (`connections.rate_limited_at`). "For the length of the
                    trial" is read literally: any refusal since the first comparison
                    blocks. A refusal before the first comparison is not during the
                    trial. A reader who hit one waits for no one: it is the bank's limit,
                    and ADR-0016 asks that it never be hit.
     5 cost         RECORDED, because it is the reader's act and nothing derives it
                    (`connections.cost_accepted_at`). It holds trivially at nothing on the
                    free tier; it still asks, so a vendor change that adds a price has
                    somewhere to say it before a working Route is retired for it.
--------------------------------------------------------------------------- */

export type ConditionKey = "connect" | "comparison" | "internal" | "rateLimit" | "cost";

export type SwitchCondition = {
  key: ConditionKey;
  /** The condition, as the reader reads it. */
  label: string;
  met: boolean;
  /** Why it is met or what is missing, one sentence. */
  detail: string;
};

export type SwitchFacts = {
  /** The bank connection's own row, as the bank rows show it. */
  connect: {
    state: ConnectionState;
    consentActive: boolean;
    lastSyncedAt: number | null;
    /** Its last fetch reported what the bank sends. */
    reported: boolean;
    accounts: number;
  };
  verdict: ComparisonVerdict;
  /** Every stored comparison line for the Source. */
  lines: RouteComparison[];
  rateLimitedAt: number | null;
  costAcceptedAt: number | null;
};

const isoDay = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

export type InternalCheck = {
  /** Transfers the API Route flagged internal on the days last compared. */
  flagged: number;
  /** Of those, how many the bank connection would not flag. */
  lost: number;
};

/**
 * Condition 3's arithmetic: the LATEST reading of each account and day (an older reading of a day is
 * superseded by a newer one, as the importer's own re-import is), counting only lines where it was measured.
 */
export function internalCheck(lines: RouteComparison[]): InternalCheck {
  const latest = new Map<string, RouteComparison>();
  for (const l of lines) {
    if (l.apiInternal == null || l.aggregatorInternal == null) continue;
    const key = `${l.accountId}\n${l.day}`;
    const prev = latest.get(key);
    if (!prev || l.comparedOn >= prev.comparedOn) latest.set(key, l);
  }
  let flagged = 0;
  let lost = 0;
  for (const l of latest.values()) {
    flagged += l.apiInternal!;
    lost += Math.max(0, l.apiInternal! - l.aggregatorInternal!);
  }
  return { flagged, lost };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function switchConditions(f: SwitchFacts): SwitchCondition[] {
  const c = f.connect;
  const connectMet = c.state === "connected" && c.consentActive && c.lastSyncedAt !== null && c.reported && c.accounts > 0;
  const connectWhy =
    !c.consentActive ? "the permission at the bank has not been given, or has ended"
      : c.accounts === 0 ? "the permission covers no account"
      : c.lastSyncedAt === null || !c.reported ? "it has not fetched from the bank yet"
      : "its last attempt did not work";

  const internal = internalCheck(f.lines);
  const internalMet = internal.flagged > 0 && internal.lost === 0;

  const firstCompared = f.lines.reduce<string | null>((first, l) => (first === null || l.comparedOn < first ? l.comparedOn : first), null);
  const refusedInTrial = f.rateLimitedAt !== null && firstCompared !== null && isoDay(f.rateLimitedAt) >= firstCompared;

  return [
    {
      key: "connect", label: "Connecting works end to end", met: connectMet,
      detail: connectMet
        ? `The bank connection is connected, covers ${plural(c.accounts, "account", "accounts")} and has fetched.`
        : `Not yet: ${connectWhy}.`,
    },
    {
      key: "comparison", label: "The bank connection reproduces the API's rows", met: f.verdict.passed,
      detail: f.verdict.summary,
    },
    {
      key: "internal", label: "Transfers between your own accounts are still recognised", met: internalMet,
      detail: internalMet
        ? `All ${plural(internal.flagged, "transfer", "transfers")} the API flags as internal are flagged through the bank connection too.`
        : internal.lost > 0
          ? `${internal.lost} of ${plural(internal.flagged, "transfer", "transfers")} the API flags as internal would not be flagged through the bank connection, so they would count as spending.`
          : "Not yet shown: no transfer between your own accounts has been in the days compared, so there is nothing to show they are still recognised. Sync again once one has happened.",
    },
    {
      key: "rateLimit", label: "The bank has not refused a fetch for its rate limit", met: !refusedInTrial,
      detail: refusedInTrial
        ? `The bank refused a fetch on ${isoDay(f.rateLimitedAt!)}, during the comparison. Khipu does not retry on its own.`
        : "No refusal since the comparison began.",
    },
    {
      key: "cost", label: "The running cost is accepted", met: f.costAcceptedAt !== null,
      detail: f.costAcceptedAt !== null
        ? `You accepted it on ${isoDay(f.costAcceptedAt)}. It is nothing under the vendor's free restricted tier.`
        : "Reading a bank this way costs nothing under the vendor's free restricted tier. Accept to confirm you know it, and that a price would have to be named before it changed.",
    },
  ];
}

/** The refusal's sentence naming each failing condition, or null when all hold. */
export function refusalSentence(conditions: SwitchCondition[]): string | null {
  const failing = conditions.filter((c) => !c.met);
  if (!failing.length) return null;
  return `bunq stays on its API for now. ${failing.map((c) => `${c.label}: ${c.detail}`).join(" ")}`;
}
