import { GENERIC, JURISDICTIONS } from "./jurisdictions";
import type { Allowance, Jurisdiction } from "./types";

export type { Jurisdiction, Allowance } from "./types";
export { JURISDICTIONS, GENERIC } from "./jurisdictions";

/**
 * The pack for a residence code, or the neutral fallback.
 *
 * Falling back to GENERIC rather than to a default country is the whole point:
 * an unset residence must produce silence about tax, not German advice.
 */
export function getJurisdiction(code?: string | null): Jurisdiction {
  if (!code) return GENERIC;
  const hit = JURISDICTIONS.find((j) => j.code === code.toUpperCase());
  return hit ?? GENERIC;
}

/** A country's English name: its pack's, else the platform's, else the code. */
export function countryName(code: string): string {
  const pack = JURISDICTIONS.find((j) => j.code === code);
  if (pack) return pack.name;
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * The block handed to a model.
 *
 * Includes the review year so the model can hedge on figures that may have
 * moved, rather than stating a stale allowance as current fact.
 */
export function taxBrief(code?: string | null): string {
  const j = getJurisdiction(code);
  const lines = [j.brief];
  if (j.allowances.length) {
    lines.push("", "Allowances to check against the data:");
    for (const a of j.allowances) {
      const amount = a.amount !== undefined
        ? ` ${a.currency ?? j.currency} ${a.amount.toLocaleString("en-US")}` : "";
      lines.push(
        `- ${a.label}${a.localName ? ` (${a.localName})` : ""}${amount}: ${a.note}`,
      );
    }
  }
  if (j.code !== "XX") {
    lines.push(
      "",
      `These figures were last reviewed for ${j.reviewedYear}. If a statutory amount may ` +
      `have changed since, say so rather than stating it as current.`,
    );
  }
  return lines.join("\n");
}

/** Options for the settings dropdown, neutral fallback first. */
export function jurisdictionOptions() {
  return [
    { code: GENERIC.code, name: "Not specified — no tax commentary" },
    ...JURISDICTIONS.map((j) => ({ code: j.code, name: j.name })),
  ];
}

/**
 * The amount of an allowance that applies to this reader. Where a pack names a
 * joint figure, it is the joint one only when the assessment is known to be
 * joint; an unknown assessment gives `undefined`, and the caller says so.
 */
export function allowanceAmount(allowance: Allowance, joint: boolean | undefined): number | undefined {
  if (allowance.jointAmount === undefined) return allowance.amount;
  if (joint === undefined) return undefined;
  return joint ? allowance.jointAmount : allowance.amount;
}
