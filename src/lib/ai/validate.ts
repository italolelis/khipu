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
