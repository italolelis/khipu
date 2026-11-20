/* ---------------------------------------------------------------------------
   WHEN A FIGURE SOMEBODY STATED AND A FIGURE KHIPU WORKED OUT DISAGREE.

   AGENTS.md: "A manual figure outranks a computed one", and "if two sources
   disagree, surface the conflict — do not resolve it silently". For a property
   the manual figure is a Valuation a person stands behind (appraisal, comparable
   sale, agent, the owner's own) and the computed one is a Valuation Khipu
   produced (a model estimate, an index adjustment). The property keeps being
   carried at the manual one; what this adds is the sentence saying the computed
   one does not agree, so a reader or an agent is told rather than left to find a
   10% gap by comparing two rows.

   THE TEN PER CENT IS A DEFAULT, NOT A LAW (AGENTS.md § Code). It is the gap the
   project's own rule names as "something is wrong with the inputs".

   ONLY SAME-CURRENCY PAIRS ARE COMPARED. Setting a dollar estimate beside a euro
   appraisal at par would invent a conflict or hide one, and this file has no
   rates; a pair it cannot compare is not reported either way.

   THE REFERENCE MANUAL FIGURE is the one the property is carried at, else the
   newest manual one. Each computed estimate is compared with it.
--------------------------------------------------------------------------- */
import type { ValuationView } from ".";

export const VALUATION_CONFLICT_PCT = 10;

export type ValuationConflict = {
  manual: ValuationView;
  computed: ValuationView;
  /** Computed relative to manual, signed: -15 means the computed figure is 15% lower. */
  differencePct: number;
};

export function valuationConflicts(
  valuations: readonly ValuationView[], chosen: ValuationView | undefined,
  thresholdPct = VALUATION_CONFLICT_PCT,
): ValuationConflict[] {
  const newestFirst = [...valuations].sort((a, b) => (a.asOf < b.asOf ? 1 : a.asOf > b.asOf ? -1 : b.id - a.id));
  const manual = chosen ?? newestFirst.find((v) => v.admissible);
  if (!manual) return [];
  const out: ValuationConflict[] = [];
  for (const computed of newestFirst) {
    if (computed.admissible || computed.currency !== manual.currency) continue;
    const differencePct = Math.round(((computed.value - manual.value) / manual.value) * 1000) / 10;
    if (Math.abs(differencePct) > thresholdPct) out.push({ manual, computed, differencePct });
  }
  return out;
}
