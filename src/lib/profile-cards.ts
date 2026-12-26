import type { Preferences, ProfilePatch } from "@/lib/profile";
import type { TaxAnswers } from "@/lib/tax/types";
import { DEFAULT_PREFERENCES } from "@/lib/preferences"; // khipu-private#437

/* ---------------------------------------------------------------------------
   WHAT EACH FINANCIAL-PROFILE CARD SENDS (khipu-private#436, ADR-0033).

   The tab used to be one form under one Save, so an invalid drift threshold blocked
   saving an income. Each card now saves its own members, as a merge patch through
   `updateProfile`, which already merges key by key. These builders are where "its own
   members" is written down, once, so a component cannot send a neighbour's field by
   spreading its state.

   A PATCH IS BUILT FROM NAMED KEYS, NEVER FROM A STATE OBJECT. The five retirement
   assumptions (khipu-private#434) therefore cannot reach the wire from here: Goals saves them, and
   the copy a card holds is as old as the page, so sending it back would overwrite a
   plan saved since.

   A VALUE IS CHECKED HERE AS WELL AS BY THE OPERATION, because the Operation's refusal
   comes back as a sentence about `idleCashRate`, and the reader is looking at a field
   labelled otherwise. Pure and DB-free, so the cards and the API test both import it.
--------------------------------------------------------------------------- */

/** The longest occupation, in characters after trimming. The Operation enforces it; the box carries it. */
export const OCCUPATION_MAX = 120;

export type CardPatch = { ok: true; patch: ProfilePatch } | { ok: false; message: string };

const refuse = (message: string): CardPatch => ({ ok: false, message });

/**
 * What a number box holds, for card state. A blank box is NaN, not 0: `Number("")` is 0,
 * so a cleared field was saved as a zero and the "must be a number" refusal below never
 * fired. NaN reaches `firstNotNumber`, which names the field.
 */
export const numberFromInput = (raw: string): number => (raw.trim() === "" ? Number.NaN : Number(raw));

/** The first member that is not a finite number, named the way the reader sees it. */
function firstNotNumber(fields: Array<[label: string, v: number]>): string | null {
  const bad = fields.find(([, v]) => !Number.isFinite(v));
  return bad ? bad[0] : null;
}

export type TargetsState = Pick<Preferences, "targetSavingsRate" | "emergencyMonths">;

export function targetsPatch(s: TargetsState): CardPatch {
  const bad = firstNotNumber([
    ["Target savings rate", s.targetSavingsRate], ["Emergency fund target", s.emergencyMonths],
  ]);
  if (bad) return refuse(`${bad} must be a number.`);
  return { ok: true, patch: { preferences: {
    targetSavingsRate: s.targetSavingsRate, emergencyMonths: s.emergencyMonths,
  } } };
}

export type ThresholdsState = Pick<Preferences,
  "highInterestRate" | "idleCashRate" | "cashBenchmarkRate" | "concentrationWarn">;

export function thresholdsPatch(s: ThresholdsState): CardPatch {
  const bad = firstNotNumber([
    ["High-interest debt rate", s.highInterestRate], ["Idle cash rate", s.idleCashRate],
    ["Cash benchmark rate", s.cashBenchmarkRate], ["Concentration limit", s.concentrationWarn],
  ]);
  if (bad) return refuse(`${bad} must be a number.`);
  return { ok: true, patch: { preferences: {
    highInterestRate: Math.max(0, s.highInterestRate), idleCashRate: s.idleCashRate,
    cashBenchmarkRate: s.cashBenchmarkRate, concentrationWarn: s.concentrationWarn,
  } } };
}

export type AboutYouState = {
  /** A country code, or "XX" for none. */
  residence: string;
  answers: TaxAnswers;
  manualRate: boolean;
  /** As typed, so an empty box is distinguishable from a zero. */
  marginalRate: string;
  taxNotes: string;
  /** As typed; blank is none. */
  occupation: string;
  dependants: number;
  netMonthlyIncome: number;
  riskTolerance: Preferences["riskTolerance"];
  horizonYears: number;
  /** The horizon is worked out from a saved retirement date, so it is not this card's to send. */
  horizonDerived: boolean;
  /** `YYYY-MM-DD` as typed; blank is none. About you's since the Retirement reading left core (#173). */
  retirementDate: string;
};

/** A real calendar day as `YYYY-MM-DD`: "2026-02-30" has the shape and is not one. A month
 *  of 13 is an invalid Date, whose `toISOString` throws, so the time is checked first. */
const isDay = (d: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
};

export function aboutYouPatch(s: AboutYouState): CardPatch {
  const bad = firstNotNumber([
    ["People who depend on your income", s.dependants], ["Take-home pay", s.netMonthlyIncome],
    ...(s.horizonDerived ? [] : [["Investment horizon", s.horizonYears] as [string, number]]),
  ]);
  if (bad) return refuse(`${bad} must be a number.`);
  const retirementDate = s.retirementDate.trim();
  if (retirementDate !== "" && !isDay(retirementDate)) {
    return refuse("The retirement date must be a real day, or blank for none.");
  }
  if (s.occupation.trim().length > OCCUPATION_MAX) {
    return refuse(`Occupation is at most ${OCCUPATION_MAX} characters.`);
  }
  /* EMPTY IS NO RATE, NOT ZERO: a manual rate the reader never typed must not become 0%. */
  const typed = s.marginalRate.trim();
  /* `|| null` here read a typed 0 as empty and saved no rate; only a blank box is no rate. */
  const rate = s.manualRate && typed !== "" ? Number(typed) : null;
  if (rate != null && !Number.isFinite(rate)) return refuse("Marginal rate must be a number.");
  if (rate != null && (rate < 0 || rate > 100)) return refuse("Marginal rate must be between 0 and 100.");
  return { ok: true, patch: {
    residence: s.residence === "XX" ? null : s.residence,
    taxAnswers: s.answers,
    taxNotes: s.taxNotes.trim() || null,
    /* NULL, NOT "": over the wire only null clears, and the Operation reads blank as none too. */
    occupation: s.occupation.trim() || null,
    marginalRateSource: s.manualRate ? "manual" : "derived",
    marginalRate: rate,
    preferences: {
      dependants: Math.max(0, Math.round(s.dependants)),
      netMonthlyIncome: s.netMonthlyIncome,
      riskTolerance: s.riskTolerance,
      ...(s.horizonDerived ? {} : { horizonYears: s.horizonYears }),
      /* "" CLEARS: the Operation reads an empty date as none, so the horizon goes back to typed. */
      retirementDate,
    },
  } };
}

/* ---------------------------------------------------------------------------
   THE ABOUT YOU CARD'S TAX LINE: residence, then the tax status the pack asked about,
   then the rate those answers produce.

   A RESIDENCE WITH NO PACK IS NAMED AND NOTHING MORE. "Tax status" and a derived rate
   are the pack's; without one there is nothing to say that Khipu could defend, and
   the fallback pack exists to be silent (AGENTS.md § The discipline). A rate the
   READER typed is still shown, labelled theirs: it is their claim, not ours.

   ONLY THE PACK'S CHOICE QUESTIONS ARE NAMED. A money answer is the reader's income,
   which has no business in a line that is printed shut, and a yes/no's label is a
   question rather than a status.
--------------------------------------------------------------------------- */

type Option = { value: string; label: string };
type PackField = { key: string; type: string; label: string; options?: Option[] };

export function taxLine(
  p: {
    residence: string | null; taxAnswers: TaxAnswers;
    marginalRate: number | null; marginalRateSource: "derived" | "manual";
  },
  jurisdictions: Array<{ code: string; name: string }>,
  fieldsByCode: Record<string, readonly PackField[]>,
): string {
  if (!p.residence) return "No tax residence set, so the analysis will not reason about tax.";
  const name = jurisdictions.find((j) => j.code === p.residence)?.name ?? p.residence;
  const hasPack = p.residence in fieldsByCode;
  const parts = [name];
  if (hasPack) {
    for (const f of fieldsByCode[p.residence] ?? []) {
      if (f.type !== "choice") continue;
      const answer = p.taxAnswers[f.key];
      const option = f.options?.find((o) => o.value === String(answer ?? ""));
      if (!option) continue;
      parts.push(`${f.label.replace(/\s*\(.*\)\s*$/, "")} ${option.label.split(" — ")[0]}`);
    }
  }
  if (p.marginalRate != null && (hasPack || p.marginalRateSource === "manual")) {
    parts.push(`marginal rate ${p.marginalRate.toFixed(1)}% ` +
      (p.marginalRateSource === "manual" ? "(set by you)" : "(estimated)"));
  }
  return parts.join(" · ");
}

/* ---- khipu-private#437 BEGIN: which Thresholds differ from their defaults --------------------------
   The When to flag card lists only what the reader has moved, each beside its default.
   Pure, so the edge cases (none, all, a value put back) are tested without a render.
   COMPARED WITH `!==` ON PURPOSE: a default is a literal and a saved value is what the
   reader typed, so a tolerance would hide a real one-step change (7 vs 7.1). */

export type ThresholdKey = keyof ThresholdsState;

/** The four Thresholds in the order the card draws them, with the unit each is read in. */
export const THRESHOLD_FIELDS: ReadonlyArray<{ key: ThresholdKey; label: string; unit: string }> = [
  { key: "concentrationWarn", label: "Flag a single position above", unit: "% of the portfolio" },
  { key: "highInterestRate", label: "Debt counts as high-interest from", unit: "% a year" },
  { key: "idleCashRate", label: "Flag cash earning less than", unit: "% a year" },
  { key: "cashBenchmarkRate", label: "Compare idle cash against", unit: "% a year" },
];

export type ChangedThreshold = {
  key: ThresholdKey; label: string; unit: string; value: number; defaultValue: number;
};

export function changedThresholds(prefs: ThresholdsState): ChangedThreshold[] {
  return THRESHOLD_FIELDS
    .filter((f) => prefs[f.key] !== DEFAULT_PREFERENCES[f.key])
    .map((f) => ({ ...f, value: prefs[f.key], defaultValue: DEFAULT_PREFERENCES[f.key] }));
}
/* ---- khipu-private#437 END ---------------------------------------------------------------------- */
